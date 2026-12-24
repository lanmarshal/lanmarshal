const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers');
const { siteURL, previousPage } = require('../webapp/lib/util');

const request = (referer, host = 'site.test:8085') => ({ protocol: 'http', host, get: () => referer });

test('login returns to the page it started from', () => {
    assert.equal(previousPage(request('http://site.test:8085/store/item?id=3')), '/store/item?id=3');
});

test('login never returns to another site or a login page', () => {
    for (const referer of [undefined, 'nonsense', 'http://evil.test/store', 'http://site.test:8085//evil.test',
        'http://site.test:8085/\\evil.test', 'http://site.test:8085/auth/steam/logout']) {
        assert.equal(previousPage(request(referer)), '/', referer);
    }
});

test('only development uses the address from the request', () => {
    assert.equal(siteURL(request()), 'https://example.test');
    process.env.SITE_URL_FROM_REQUEST = '1';
    try {
        assert.equal(siteURL(request()), 'http://site.test:8085');
    } finally {
        delete process.env.SITE_URL_FROM_REQUEST;
    }
});

test('a finished or cancelled login goes back to the saved page once', async () => {
    const app = await startApp();
    try {
        const visit = await app.visitor({ returnTo: '/seating' });
        assert.equal((await visit('/auth/steam/authenticate')).location, '/seating');
        assert.equal((await visit('/auth/steam/authenticate')).location, '/');
    } finally {
        await app.close();
    }
});
