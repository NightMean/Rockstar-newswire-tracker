const { test } = require('node:test');
const assert = require('node:assert');
const { createTokenCache } = require('../src/newswireApi');

function makeCache() {
    let fetches = 0;
    return { getToken: createTokenCache(async () => `hash-${++fetches}`), fetches: () => fetches };
}

test('an expired hash is replaced once, even when several genres report it together', async () => {
    const { getToken, fetches } = makeCache();
    await Promise.all([getToken(), getToken()]);
    assert.strictEqual(fetches(), 1);

    const renewed = await Promise.all([getToken('hash-1'), getToken('hash-1'), getToken('hash-1')]);
    assert.deepStrictEqual(renewed, ['hash-2', 'hash-2', 'hash-2']);

    // A genre that notices late gets the current hash without another fetch
    assert.strictEqual(await getToken('hash-1'), 'hash-2');
    assert.strictEqual(fetches(), 2);
});

test('a failed fetch is not cached', async () => {
    let attempts = 0;
    const getToken = createTokenCache(async () => {
        if (++attempts === 1) throw new Error('browser crashed');
        return 'hash';
    });
    await assert.rejects(getToken());
    assert.strictEqual(await getToken(), 'hash');
});
