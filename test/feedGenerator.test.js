const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { generateFeeds } = require('../src/feedGenerator');

function makeItem(id, genre, date, content = `Title ${id}`) {
    return {
        id,
        title: `Title ${id}`,
        link: `https://www.rockstargames.com/${id}`,
        date: new Date(date),
        content,
        category: [{ name: genre }]
    };
}

test('merged feed lists an article shared by genres once, with every category and its full content', async (t) => {
    const feedsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newswire-feeds-'));
    t.after(() => fs.rmSync(feedsDir, { recursive: true }));

    await generateFeeds({
        latest: [makeItem('old', 'latest', '2026-01-01'), makeItem('shared', 'latest', '2026-01-02')],
        gta_online: [makeItem('shared', 'gta_online', '2026-01-02', '<p>Full article text</p>')]
    }, { feedsDir, mergeFeeds: true });

    const xml = fs.readFileSync(path.join(feedsDir, 'feed.xml'), 'utf8');
    assert.deepStrictEqual([...xml.matchAll(/<guid[^>]*>([^<]+)</g)].map(m => m[1]), ['shared', 'old']);
    assert.deepStrictEqual([...xml.matchAll(/<category>([^<]+)</g)].map(m => m[1]), ['latest', 'gta_online', 'latest']);
    assert.ok(xml.includes('<p>Full article text</p>'));
});
