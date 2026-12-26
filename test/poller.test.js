const { test } = require('node:test');
const assert = require('node:assert');
const { NewswirePoller } = require('../src/poller');

// ---- fakes ----------------------------------------------------------------

function makeStore(seen = {}) {
    const claimed = new Set();
    return {
        seen,
        whenLoaded: async () => { },
        has: (id) => Boolean(seen[id]),
        claim: (id) => !seen[id] && !claimed.has(id) && Boolean(claimed.add(id)),
        release: (id) => claimed.delete(id),
        markSeen(id, url) { this.seen[id] = url; }
    };
}

function makeNotifier(delivered) {
    const calls = [];
    return {
        calls,
        send: async (article) => { calls.push(article.id); return delivered; }
    };
}

function makeApi({ listResponses, article } = {}) {
    const responses = [...(listResponses || [])];
    const state = { fetchListCalls: 0 };
    return {
        state,
        fetchList: async () => {
            state.fetchListCalls += 1;
            const next = responses.shift();
            if (next instanceof Error) throw next;
            return next ?? {};
        },
        fetchArticle: async () => article ?? null
    };
}

const PERSISTED_QUERY_NOT_FOUND_RESPONSE = {
    data: null,
    errors: [{ message: 'PersistedQueryNotFound' }]
};

function makePost(id, url = `/article-${id}`) {
    return {
        id,
        title: `Title ${id}`,
        url,
        created: '2026-08-06T08:00:00Z',
        primary_tags: [{ name: 'tag' }],
        preview_images_parsed: { newswire_block: { d16x9: `https://img/${id}.png` } }
    };
}

function makePoller({ store = makeStore(), notifier = makeNotifier(true), api, rssItems = [], ...options } = {}) {
    let hashRefreshes = 0;
    const poller = new NewswirePoller({
        genre: 'latest',
        tagId: null,
        store,
        notifier,
        onRSSUpdate: (items) => rssItems.push(items),
        options: {
            autoStart: false,
            rateLimitDelayMs: 0,
            api: api || makeApi(),
            acquireHash: async () => `hash-${++hashRefreshes}`,
            ...options
        }
    });
    return poller;
}

// ---- tests ----------------------------------------------------------------

test('getNewArticles maps unseen posts and enriches the subtitle', async () => {
    const api = makeApi({
        listResponses: [{ data: { posts: { results: [makePost('a'), makePost('b')] } } }],
        article: { tina: { payload: { meta: { subtitle: 'The subtitle' } } } }
    });
    const poller = makePoller({ api });

    const articles = await poller.getNewArticles();
    assert.strictEqual(articles.length, 2);
    assert.deepStrictEqual(articles[0], {
        id: 'a',
        title: 'Title a',
        link: 'https://www.rockstargames.com/article-a',
        img: 'https://img/a.png',
        date: '2026-08-06T08:00:00Z',
        tags: ['tag'],
        subtitle: 'The subtitle'
    });
});

test('getNewArticles skips articles already marked seen', async () => {
    const api = makeApi({
        listResponses: [{ data: { posts: { results: [makePost('seen'), makePost('fresh')] } } }]
    });
    const poller = makePoller({ api, store: makeStore({ seen: true }) });

    const articles = await poller.getNewArticles();
    assert.strictEqual(articles.length, 1);
    assert.strictEqual(articles[0].id, 'fresh');
});

test('getNewArticles checks at most checkLimit posts', async () => {
    const api = makeApi({
        listResponses: [{ data: { posts: { results: [makePost('1'), makePost('2'), makePost('3')] } } }]
    });
    const poller = makePoller({ api, checkLimit: 2 });

    const articles = await poller.getNewArticles();
    assert.strictEqual(articles.length, 2);
});

test('processNewArticles marks seen only after successful delivery', async () => {
    const store = makeStore();
    const notifier = makeNotifier(true);
    const poller = makePoller({ store, notifier });

    await poller.processNewArticles([
        { id: 'new1', title: 't', link: 'l', tags: [] },
        { id: 'new2', title: 't', link: 'l', tags: [] }
    ]);

    assert.deepStrictEqual(notifier.calls, ['new2', 'new1']); // oldest first
    assert.ok(store.seen.new1 && store.seen.new2);
});

test('failed delivery leaves the article unseen so it is retried', async () => {
    const store = makeStore();
    const article = { id: 'fail1', title: 't', link: 'l', tags: [] };

    await makePoller({ store, notifier: makeNotifier(false) }).processNewArticles([article]);
    assert.deepStrictEqual(Object.keys(store.seen), []);

    const retry = makeNotifier(true);
    await makePoller({ store, notifier: retry }).processNewArticles([article]);
    assert.deepStrictEqual(retry.calls, ['fail1']);
});

test('an article listed in two genres is delivered once', async () => {
    const store = makeStore();
    const notifier = makeNotifier(true);
    const article = { id: 'shared', title: 't', link: 'l', tags: [] };

    await Promise.all([
        makePoller({ store, notifier }).processNewArticles([article]),
        makePoller({ store, notifier }).processNewArticles([article])
    ]);

    assert.deepStrictEqual(notifier.calls, ['shared']);
});

test('requestListWithTokenRefresh refreshes the hash and retries once on expiry', async () => {
    const api = makeApi({
        listResponses: [
            PERSISTED_QUERY_NOT_FOUND_RESPONSE,
            { data: { posts: { results: [makePost('ok')] } } }
        ]
    });
    const poller = makePoller({ api, store: makeStore({ ok: true }) });

    const res = await poller.requestListWithTokenRefresh();

    assert.strictEqual(api.state.fetchListCalls, 2);
    assert.strictEqual(poller.hash, 'hash-1');
    assert.strictEqual(res.data.posts.results[0].id, 'ok');
});

test('updateRSS publishes nothing when the API fails, keeping the last good feed', async () => {
    const api = makeApi({
        listResponses: [
            new Error('network down'),
            { data: null, errors: [{ message: 'Internal server error' }] },
            { data: { posts: { results: [makePost('a')] } } }
        ]
    });
    const rssItems = [];
    const poller = makePoller({ api, rssItems });

    await poller.updateRSS();
    await poller.updateRSS();
    assert.deepStrictEqual(rssItems, []);

    await poller.updateRSS();
    assert.deepStrictEqual(rssItems.map(items => items.map(i => i.id)), [['a']]);
});

test('updateRSS keeps the full content of an article whose request fails', async () => {
    const list = { data: { posts: { results: [makePost('a')] } } };
    const api = makeApi({ listResponses: [list, list], article: { title: 'Title a', content: '<p>Full text</p>' } });
    const rssItems = [];
    const poller = makePoller({ api, rssItems });

    await poller.updateRSS();
    api.fetchArticle = async () => null;
    await poller.updateRSS();

    assert.deepStrictEqual(rssItems.map(items => items[0].content), ['<p>Full text</p>', '<p>Full text</p>']);
});

test('tick skips while a previous refresh is still running', async () => {
    let fetchCalls = 0;
    const api = makeApi();
    api.fetchList = async () => { fetchCalls += 1; return { data: { posts: { results: [] } } }; };
    const poller = makePoller({ api });

    poller.isRefreshing = true; // simulate an in-flight refresh
    await poller.tick();

    assert.strictEqual(fetchCalls, 0); // tick bailed out before fetching
    assert.strictEqual(poller.isRefreshing, true); // flag untouched by the skipped tick
});

test('a failed token fetch is retried on the next tick', async () => {
    let attempts = 0;
    const notifier = makeNotifier(true);
    const poller = makePoller({
        notifier,
        api: makeApi({ listResponses: [{ data: { posts: { results: [makePost('a')] } } }] }),
        acquireHash: async () => {
            if (++attempts === 1) throw new Error('no network');
            return 'hash';
        }
    });

    await poller.tick();
    assert.deepStrictEqual(notifier.calls, []);

    await poller.tick();
    assert.deepStrictEqual(notifier.calls, ['a']);
});
