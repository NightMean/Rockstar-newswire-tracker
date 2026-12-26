// Delivers article notifications to a Discord webhook, with bounded retries.
const {
    request
} = require('https');
const { formatDate, DEFAULT_DISCORD_AVATAR_URL } = require('./utils');
const log = require('./logger');

const REQUEST_TIMEOUT_MS = 30000;
const SEND_RETRIES = 3;
const RETRY_DELAY_MS = 2000;
// A longer rate limit is left to the next refresh instead of blocking this one
const MAX_RATE_LIMIT_WAIT_MS = 60000;
const MAX_LOGGED_BODY_CHARS = 300;

const requestOptions = {
    method: 'POST',
    headers: {
        'Content-Type': 'application/json',
    },
    timeout: REQUEST_TIMEOUT_MS,
};

// All genres post to the same webhook, so articles are delivered one at a time.
// In parallel they would use up each other's rate limit and retries.
let deliveryQueue = Promise.resolve();

class DiscordNotifier {
    constructor({ webhookUrl, profileName, avatarUrl, dateFormat }) {
        this.webhookUrl = webhookUrl;
        this.profileName = profileName;
        this.avatarUrl = avatarUrl;
        this.dateFormat = dateFormat;
    }

    // Resolves true when the webhook accepted the payload (2xx), false after
    // all retries failed. The caller decides what a false means (the poller
    // leaves the article unseen so delivery is retried next refresh).
    async send(article) {
        if (!this.webhookUrl) return true;
        const delivery = deliveryQueue.then(() => this.deliverWithRetries(article));
        deliveryQueue = delivery.catch(() => { }); // The caller handles the error
        return delivery;
    }

    async deliverWithRetries(article) {
        log.info(`[NEW] ${article.title} (${article.link})`);

        const payload = this.buildPayload(article);
        for (let attempt = 1; attempt <= SEND_RETRIES; attempt++) {
            const { delivered, retryAfterMs } = await this.deliverWebhook(payload);
            if (delivered) return true;
            const delay = Math.max(retryAfterMs, RETRY_DELAY_MS);
            if (delay > MAX_RATE_LIMIT_WAIT_MS) {
                log.error(`[ERROR] Discord rate limit lasts ${Math.ceil(delay / 1000)}s; "${article.title}" will be sent on a later refresh`);
                return false;
            }
            if (attempt < SEND_RETRIES) {
                log.error(`[ERROR] Discord delivery failed (attempt ${attempt}/${SEND_RETRIES}) for "${article.title}", retrying in ${delay}ms`);
                await new Promise(r => setTimeout(r, delay));
            }
        }
        return false;
    }

    buildPayload(article) {
        const dateStr = formatDate(article.date, this.dateFormat);
        const tagsJoined = Array.isArray(article.tags) ? article.tags.join(', ') : '';

        return {
            username: this.profileName,
            avatar_url: this.avatarUrl,
            embeds: [{
                'author': {
                    'name': 'Rockstar Newswire',
                    'url': 'https://www.rockstargames.com/newswire',
                    'icon_url': DEFAULT_DISCORD_AVATAR_URL
                },
                'title': article.title,
                'url': article.link,
                'description': article.subtitle || "",
                'color': 16756992,
                'fields': [],
                'image': {
                    'url': article.img
                },
                'footer': {
                    "text": tagsJoined + ' • ' + dateStr
                }
            }]
        };
    }

    // Resolves (never rejects) with the outcome of one attempt. retryAfterMs is
    // how long Discord asked to wait, or 0 when it did not ask.
    deliverWebhook(payload) {
        return new Promise((resolve) => {
            const req = request(this.webhookUrl, requestOptions, (res) => {
                if (res.statusCode >= 200 && res.statusCode <= 299) {
                    log.info('[DISCORD] Notification sent successfully.');
                    // Vital: Consume response data to free up memory and prevent timeout
                    res.resume();
                    resolve({ delivered: true, retryAfterMs: 0 });
                    return;
                }

                // Discord names the rejected field in the body
                let body = '';
                res.setEncoding('utf8');
                res.on('data', (chunk) => {
                    if (body.length < MAX_LOGGED_BODY_CHARS) body += chunk;
                });
                // 'close' also follows a dropped connection, which emits 'error' first
                res.on('error', () => { });
                res.on('close', () => {
                    log.error(`[ERROR] Discord rejected the request: ${res.statusCode} ${res.statusMessage} ${body.slice(0, MAX_LOGGED_BODY_CHARS)}`);
                    const retryAfterSeconds = res.statusCode === 429 ? Number(res.headers['retry-after']) : 0;
                    resolve({ delivered: false, retryAfterMs: (retryAfterSeconds || 0) * 1000 });
                });
            });
            req.on('timeout', () => {
                // Destroying the socket emits 'error' below, which resolves as not delivered
                req.destroy(new Error('Request timedout'));
            });
            req.on('error', (err) => {
                log.error('[ERROR] Discord webhook request failed:', err.message);
                resolve({ delivered: false, retryAfterMs: 0 });
            });

            req.write(JSON.stringify(payload));
            req.end();
        });
    }
}

module.exports = { DiscordNotifier };
