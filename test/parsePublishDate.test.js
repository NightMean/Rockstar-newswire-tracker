const { test } = require('node:test');
const assert = require('node:assert');
const { parsePublishDate } = require('../src/utils');

test('parsePublishDate reads the API time as UTC whatever the server timezone is', (t) => {
    const timezone = process.env.TZ;
    t.after(() => {
        if (timezone === undefined) delete process.env.TZ;
        else process.env.TZ = timezone;
    });
    process.env.TZ = 'America/Los_Angeles';
    assert.strictEqual(parsePublishDate('12/10/26, 3:00 PM').toISOString(), '2026-12-10T15:00:00.000Z');
    assert.strictEqual(parsePublishDate('2026-08-06T08:00:00Z').toISOString(), '2026-08-06T08:00:00.000Z');
});
