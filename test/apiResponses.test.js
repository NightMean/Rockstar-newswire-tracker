const { test, mock } = require('node:test');
const assert = require('node:assert');
const { Buffer } = require('node:buffer');
const { once } = require('node:events');
const http = require('node:http');
const https = require('node:https');
const { setImmediate } = require('node:timers');

// Route the client's HTTPS calls to a local server. The client destructures
// `request` at load time, so the redirect must be in place before requiring it.
let port;
mock.method(https, 'request', (url, options, cb) => http.request(`http://127.0.0.1:${port}/`, options, cb));
const { NewswireApi } = require('../src/newswireApi');

async function startServer(t, handler) {
    const server = http.createServer(handler).listen(0, '127.0.0.1');
    // Registered as a hook so it also runs when a hung request times the test out
    t.after(() => {
        server.closeAllConnections();
        server.close();
    });
    await once(server, 'listening');
    port = server.address().port;
    return new NewswireApi(null);
}

test('a connection dropped mid-body settles instead of hanging', { timeout: 5000 }, async (t) => {
    const api = await startServer(t, (req, res) => {
        res.writeHead(200);
        res.write('{"data":', () => res.destroy());
    });
    await assert.rejects(api.fetchList('hash'));
    assert.strictEqual(await api.fetchArticle('id'), null);
});

test('fetchArticle keeps multi-byte characters split across chunks intact', { timeout: 5000 }, async (t) => {
    const body = Buffer.from(JSON.stringify({ data: { post: { title: 'GTA’s' } } }));
    const splitAt = body.indexOf(0xe2) + 1; // inside the 3-byte apostrophe
    const api = await startServer(t, (req, res) => {
        res.write(body.subarray(0, splitAt), () => setImmediate(() => res.end(body.subarray(splitAt))));
    });
    assert.strictEqual((await api.fetchArticle('id')).title, 'GTA’s');
});
