// Per-genre polling orchestrator. Owns the refresh loop: fetch the article
// list, update RSS via callback, deliver unseen articles to Discord, and
// persist them as seen only after successful delivery.
const log = require('./logger');
const {
    PERSISTED_QUERY_NOT_FOUND,
    mapArticleSummary,
    acquireHashWithRetries,
    NewswireApi
} = require('./newswireApi');
const { parseContent, parsePublishDate } = require('./utils');

const DEFAULT_REFRESH_INTERVAL_MS = 7.2e+6; // 2 hours in milliseconds
const RATE_LIMIT_DELAY_MS = 1000;
const DEFAULT_CHECK_LIMIT = 5;

class NewswirePoller {
    constructor({ genre, tagId, store, notifier, onRSSUpdate, options = {} }) {
        if (typeof tagId === 'undefined') {
            throw new Error('Unknown tagId for genre "' + genre + '"');
        }
        this.genre = genre;
        this.store = store;
        this.notifier = notifier;
        this.onRSSUpdate = onRSSUpdate;
        this.enableRSS = Boolean(options.enableRSS);
        this.refreshInterval = options.refreshInterval || DEFAULT_REFRESH_INTERVAL_MS;
        this.checkLimit = options.checkLimit || DEFAULT_CHECK_LIMIT;
        // Injection seams (defaults are the real implementations; tests substitute fakes)
        this.api = options.api || new NewswireApi(tagId);
        this.acquireHash = options.acquireHash || acquireHashWithRetries;
        this.rateLimitDelayMs = options.rateLimitDelayMs ?? RATE_LIMIT_DELAY_MS;
        // Rotating persisted-query hash; fetched on the first cycle, refreshed on expiry.
        this.hash = null;
        // Article ID -> content of the last published feed
        this.lastContent = new Map();

        if (options.autoStart !== false) this.start();
    }

    async start() {
        await this.store.whenLoaded();

        log.info('[READY] Started news feed for ' + this.genre + '.');
        // Scheduled before the first cycle so a failed start (e.g. no network
        // at boot) is retried on the next refresh instead of ending the genre.
        setInterval(() => this.tick(), this.refreshInterval);
        await this.tick();
    }

    async tick() {
        // Skip a tick if the previous refresh is still running (e.g. slow
        // article fetches) so ticks never overlap and double-send.
        if (this.isRefreshing) {
            log.info(`[REFRESH] Previous refresh for ${this.genre} still in progress, skipping tick.`);
            return;
        }
        this.isRefreshing = true;
        try {
            log.info('[REFRESH] Refreshing news feed for ' + this.genre);

            if (!this.hash) this.hash = await this.acquireHash();

            if (this.enableRSS) {
                await this.updateRSS();
            }

            await this.processNewArticles(await this.getNewArticles());
        } catch (e) {
            // Error boundary for the poll cycle: without this, a rejection
            // escapes the async interval callback as an unhandled rejection
            // and terminates the whole process.
            log.error(`[ERROR] Poll cycle failed for ${this.genre}:`, e);
        } finally {
            this.isRefreshing = false;
        }
    }

    // Resolves to the current article list, or null when the request failed.
    async fetchPosts() {
        const res = await this.requestListWithTokenRefresh();
        const posts = res?.data?.posts?.results;
        if (Array.isArray(posts)) return posts;
        // res is null when the request itself failed, which is already logged
        if (res) {
            log.error(`[ERROR] Newswire list response for ${this.genre} contained no articles list: ${res.errors?.[0]?.message || 'unexpected response'}`);
        }
        return null;
    }

    // Performs the list request, refreshing the rotating hash once if Rockstar
    // reports the persisted query as unknown. Resolves to the response object,
    // or null if the request ultimately failed.
    async requestListWithTokenRefresh() {
        const res = await this.api.fetchList(this.hash).catch(e => {
            log.error(`[ERROR] Newswire list request failed for ${this.genre}:`, e.message);
            return null;
        });

        const hashExpired = res && res.errors != null && res.data == null
            && res.errors[0]?.message === PERSISTED_QUERY_NOT_FOUND;
        if (!hashExpired) return res;

        log.info('[HASH] Token has expired, generating new one.');
        try {
            this.hash = await this.acquireHash(this.hash);
        } catch (e) {
            log.error('[ERROR] Token refresh failed:', e.message);
            return null;
        }
        return this.api.fetchList(this.hash).catch(e => {
            log.error(`[ERROR] Newswire list request failed after token refresh for ${this.genre}:`, e.message);
            return null;
        });
    }

    async getNewArticles() {
        log.info(`[CHECK] Checking for new articles in ${this.genre} (Limit: ${this.checkLimit})`);
        try {
            const results = await this.fetchPosts();
            if (!results) return [];

            const foundNewArticles = [];
            // Check up to checkLimit articles
            const limit = Math.min(results.length, this.checkLimit);

            for (let i = 0; i < limit; i++) {
                const post = results[i];
                if (this.store.has(post.id)) continue;

                const summary = mapArticleSummary(post);

                // Enrich with the subtitle from the full article payload
                try {
                    const fullDetails = await this.api.fetchArticle(post.id);
                    if (fullDetails?.tina?.payload?.meta) {
                        summary.subtitle = fullDetails.tina.payload.meta.subtitle || "";
                    }
                } catch (err) {
                    log.error('[ERROR] Failed to fetch article details for subtitle:', err);
                }

                foundNewArticles.push(summary);
            }

            return foundNewArticles;

        } catch (e) {
            log.error(`[ERROR] Failed to check for new articles in ${this.genre}:`, e);
            return [];
        }
    }

    async processNewArticles(newArticles) {
        if (!newArticles || newArticles.length === 0) {
            log.info(`[CHECK] No new articles found for ${this.genre}`);
            return;
        }

        newArticles.reverse(); // Send oldest first
        for (const article of newArticles) {
            const articleId = article.id.toString();
            if (!this.store.claim(articleId)) continue;

            try {
                if (await this.notifier.send(article)) {
                    // Persist as seen only after a successful delivery so a failed
                    // send is retried on the next refresh instead of being lost.
                    this.store.markSeen(articleId, article.link);
                } else {
                    log.error(`[ERROR] Failed to deliver article ${articleId}; will retry next refresh.`);
                }
            } finally {
                this.store.release(articleId);
            }
            await new Promise(r => setTimeout(r, this.rateLimitDelayMs)); // Rate limit between sends
        }
    }

    // Publishes the current articles through onRSSUpdate. On failure nothing is
    // published, so the last good feed stays available to readers.
    async updateRSS() {
        try {
            const posts = await this.fetchPosts();
            if (!posts) {
                log.warn(`[RSS] Keeping the previous feed for ${this.genre}.`);
                return;
            }

            // Single pass over the article list: fetch full content and map to feed items.
            const feedItems = [];
            for (const post of posts) {
                // Some 2013 posts have no English title or body; RSS needs one of them
                if (!post.title) continue;
                feedItems.push(await this.toFeedItem(post));
            }

            this.lastContent = new Map(feedItems.map(item => [item.id, item.content]));
            if (this.onRSSUpdate) this.onRSSUpdate(feedItems);
        } catch (e) {
            log.error('[RSS] Failed to fetch/parse feed data:', e);
        }
    }

    async toFeedItem(post) {
        let imageUrl = "";
        try {
            imageUrl = post.preview_images_parsed.newswire_block.d16x9;
        } catch (e) { /* preview image shape differs; fall back to empty */ }

        // Used when the article request fails
        let content = this.lastContent.get(post.id.toString()) ?? post.title;

        try {
            const fullArticle = await this.api.fetchArticle(post.id);
            if (fullArticle) {
                content = parseContent(fullArticle);
            }
        } catch (e) {
            log.error(`[RSS] Failed to fetch content for ${post.id}:`, e.message);
        }

        return {
            title: post.title,
            id: post.id.toString(),
            link: 'https://www.rockstargames.com' + post.url,
            description: post.title,
            content: content,
            author: [
                {
                    name: "Rockstar Games",
                    link: "https://www.rockstargames.com"
                }
            ],
            date: parsePublishDate(post.created),
            image: imageUrl,
            category: [{ name: this.genre }]
        };
    }
}

module.exports = { NewswirePoller };
