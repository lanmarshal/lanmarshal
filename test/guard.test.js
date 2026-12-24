const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, db } = require('./helpers');
const express = require('express');
const { createGuard, addressKey } = require('../webapp/lib/guard');

// A small site with low limits. The "user" header stands in for being logged in.
async function site(t, limits) {
    t.mock.method(console, 'warn', () => {});
    const app = express();
    app.set('trust proxy', 1);
    app.use((req, res, next) => { req.session = { siteUID: req.get('user') }; next(); });
    app.use(createGuard(limits));
    app.get(['/', '/auth/steam', '/gallery/photo/:name'], (req, res) => res.send('ok'));
    app.get('/broken/:id', (req, res) => res.status(502).send('broken'));
    const listener = await new Promise((resolve) => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
    t.after(() => { listener.closeAllConnections(); listener.close(); });
    return async (path, ip = '203.0.113.1', user = '') => {
        const response = await fetch(`http://127.0.0.1:${listener.address().port}${path}`, { headers: { 'x-forwarded-for': ip, user } });
        await response.text();
        return response;
    };
}

test('addresses are grouped, and local ones are left alone', () => {
    assert.equal(addressKey('203.0.113.1'), '203.0.113.1');
    assert.equal(addressKey('::ffff:203.0.113.1'), '203.0.113.1');
    assert.equal(addressKey('2001:db8::1'), '2001:db8:0:0::/64');
    assert.equal(addressKey('2001:0db8:0:0:1:2:3:4'), '2001:db8:0:0::/64');
    assert.notEqual(addressKey('2001:db8:0:1::1'), addressKey('2001:db8::1'));
    for (const ip of ['127.0.0.1', '::1', '::ffff:172.17.0.1', '192.168.1.5', '10.0.0.8', 'fd00::1', 'fe80::1%eth0', 'nonsense', undefined]) {
        assert.equal(addressKey(ip), null, ip);
    }
});

test('too many requests are refused for a minute, by account or address', async (t) => {
    const get = await site(t, { requests: 3, photos: 5, minute: 1000 });
    for (let i = 0; i < 3; i++) assert.equal((await get('/')).status, 200);
    const refused = await get('/');
    assert.deepEqual([refused.status, refused.headers.get('retry-after')], [429, '1']);
    assert.equal((await get('/', '203.0.113.2')).status, 200);
    assert.equal((await get('/', undefined, '7')).status, 200); // same address, but logged in
    for (let i = 0; i < 5; i++) assert.equal((await get('/gallery/photo/a')).status, 200);
    assert.equal((await get('/gallery/photo/a')).status, 429);
    for (let i = 0; i < 9; i++) assert.equal((await get('/', '192.168.1.5')).status, 200);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    assert.equal((await get('/')).status, 200);
});

test('an address with errors on many pages is blocked for a while', async (t) => {
    const get = await site(t, { errors: 3, blockTime: 500 });
    for (let i = 0; i < 9; i++) assert.equal((await get('/missing.png')).status, 404); // one broken picture
    for (let i = 0; i < 9; i++) assert.equal((await get(`/broken/${i}`)).status, 502); // the site's fault
    for (let i = 0; i < 9; i++) assert.equal((await get(`/wp-${i}`, undefined, '7')).status, 404); // logged in
    assert.equal((await get('/')).status, 200);

    for (const page of ['/.env', '/wp-login.php']) await get(page);
    assert.equal((await get('/')).status, 429);
    assert.equal((await get('/', '203.0.113.2')).status, 200);
    assert.equal((await get('/', undefined, '7')).status, 200);
    assert.equal((await get('/auth/steam')).status, 200);
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.equal((await get('/')).status, 200);
});

test('the real site blocks scanners, but people can still log in', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const app = await startApp();
    t.after(() => app.close());
    await db.Gathering.create({ name: 'LAN', visible: true, date_start: new Date(), date_stop: new Date() });
    const visit = async (url) => (await app.visitor({}, '203.0.113.9'))(url);
    for (let i = 0; i < 30; i++) assert.equal((await visit(`/scan-${i}.php`)).status, 404);
    const refused = await visit('/');
    assert.equal(refused.status, 429);
    assert.match(refused.text, /Log in with Steam/);
    assert.equal((await visit('/images/logo.png')).status, 200);
    const member = await app.visitor({ siteUID: 1 }, '203.0.113.9');
    assert.equal((await member('/')).status, 200);
});
