const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startApp, db } = require('./helpers');
const paypal = require('../webapp/lib/paypal');
const { announceSale } = require('../webapp/lib/announce');
const { moveFromEnv } = require('../webapp/lib/sales_webhooks');

let app, buyer, seat, shirt, webhook, status;
const received = [];

test.before(async () => {
    app = await startApp();
    const gathering = await db.Gathering.create({ name: 'LAN', visible: true, date_start: new Date(), date_stop: new Date() });
    buyer = await db.User.create({ name: 'xX_Gamer_Xx', steamID: '76561197960287930', steamAvatar: 'https://avatars.test/a.jpg' });
    const item = (values) => db.StoreItem.create({
        gathering_id: gathering.id, base_price: 50, quantity_start: 10, quantity_left: 10, visible: true,
        sale_start: new Date(0), sale_end: new Date(Date.now() + 60000), ...values,
    });
    seat = await item({ name: 'Seat', is_seat: true });
    shirt = await item({ name: 'T-Shirt', is_seat: false });
    webhook = http.createServer((req, res) => {
        let body = '';
        req.on('data', (chunk) => { body += chunk; });
        req.on('end', () => { received.push(JSON.parse(body)); res.writeHead(status).end(); });
    });
    await new Promise((resolve) => { webhook.listen(0, '127.0.0.1', resolve); });
});
test.beforeEach(async () => {
    received.length = 0;
    status = 204;
    await db.SalesWebhook.destroy({ where: {} });
    await db.SalesWebhook.create({ test: true, name: 'Test', url: `http://127.0.0.1:${webhook.address().port}/secret-token` });
});
test.after(async () => {
    webhook.closeAllConnections();
    webhook.close();
    await app.close();
});

async function buy(t, token) {
    t.mock.method(paypal, 'createOrder', async () => ({ id: token, approvalUrl: 'https://paypal.test/approve' }));
    t.mock.method(paypal, 'captureOrder', async () => ({
        status: 'COMPLETED',
        payer: { name: { givenName: 'Realname', surname: 'Secretson' }, emailAddress: 'payer@example.test' },
        purchaseUnits: [{ payments: { captures: [{ status: 'COMPLETED', amount: { value: '150.00' } }] } }],
    }));
    const visit = await app.visitor({ siteUID: buyer.id, steamID: buyer.steamID, steamHandle: buyer.name });
    for (const [item, quantity] of [[seat, '2'], [shirt, '1']]) {
        await visit('/api/store/cart', { json: { order_action: 'addDetailLine', order_item: item.id, order_quantity: quantity, addons: {} } });
    }
    await visit('/store/checkout');
    return [await visit(`/store/ipn?token=${token}`), await visit(`/store/ipn?token=${token}`)];
}

async function until(check) {
    for (let i = 0; i < 100 && !check(); i++) await new Promise((resolve) => { setTimeout(resolve, 20); });
    await new Promise((resolve) => { setTimeout(resolve, 50); }); // time for an unwanted extra one
}

test('a paid order is announced once, without real names', async (t) => {
    const [receipt] = await buy(t, 'A1');
    assert.match(receipt.text, /Ticket #\d+/);
    await until(() => received.length);
    assert.equal(received.length, 1);
    const [embed] = received[0].embeds;
    assert.deepEqual(embed.author, { name: 'xX_Gamer_Xx', url: 'https://steamcommunity.com/profiles/76561197960287930', icon_url: 'https://avatars.test/a.jpg' });
    assert.deepEqual(embed.fields.map((field) => field.value), ['2', '1', '$150.00']);
    assert.match(embed.footer.text, /Test purchase/);
    assert.deepEqual(received[0].allowed_mentions, { parse: [] });
    assert.doesNotMatch(JSON.stringify(received), /Realname|Secretson|payer@/);
});

test('a Discord problem does not affect the order or reveal the webhook', async (t) => {
    const log = t.mock.method(console, 'error', () => {});
    status = 500;
    assert.match((await buy(t, 'A2'))[0].text, /Ticket #\d+/);
    await until(() => log.mock.callCount() === 1);
    await db.SalesWebhook.update({ url: 'not a url secret-token' }, { where: {} });
    assert.match((await buy(t, 'A3'))[0].text, /Ticket #\d+/);
    await until(() => log.mock.callCount() === 2);
    assert.equal(log.mock.callCount(), 2);
    assert.doesNotMatch(JSON.stringify(log.mock.calls.map((call) => call.arguments)), /secret-token/);
});

test('a sandbox order is never announced to the live webhook', async (t) => {
    await db.SalesWebhook.update({ test: false }, { where: {} });
    assert.match((await buy(t, 'A4'))[0].text, /Ticket #\d+/);
    await until(() => false);
    assert.equal(received.length, 0);
});

test('every webhook gets the sale, and one that fails does not stop the others', async (t) => {
    const log = t.mock.method(console, 'error', () => {});
    const { url } = await db.SalesWebhook.findOne();
    await db.SalesWebhook.create({ test: true, name: 'Broken', url: 'not a url secret-token' });
    await db.SalesWebhook.create({ test: true, name: 'Second', url });
    await buy(t, 'A5');
    await until(() => received.length === 2 && log.mock.callCount());
    assert.equal(received.length, 2);
    const order = await db.StoreOrder.findOne({ where: { api_token: 'A5' } });
    assert.equal(await announceSale(order, 150), 'Discord did not accept the announcement for Broken');
});

test('super admins manage the webhooks, without seeing their address again', async () => {
    await db.SalesWebhook.destroy({ where: {} });
    const [boss, helper] = await Promise.all([{ isSuperAdmin: true }, { isAdmin: true }].map((roles) => app.visitor({ siteUID: 5, steamID: '5', ...roles })));
    const url = `https://discord.com/api/webhooks/123456789012345678/${'aB3_-'.repeat(12)}wxyz`;
    const add = (values, who = boss) => who('/api/admin/settings/webhooks', { json: { name: '#sales', url, ...values } });
    assert.equal((await add({}, helper)).status, 403);
    for (const bad of [{ url: 'https://evil.test/api/webhooks/123456789012345678/x' }, { url: 'http://127.0.0.1/' }, { name: '' }]) assert.equal((await add(bad)).status, 400);
    assert.equal((await add()).status, 200);
    assert.equal((await add()).status, 409);
    const real = await db.SalesWebhook.create({ test: false, name: '#real-sales', url: `http://127.0.0.1:${webhook.address().port}/` });
    const page = (await boss('/admin/settings')).text;
    assert.match(page, /#sales <span class="text-body-secondary">…wxyz/);
    assert.ok(!page.includes('aB3_-'));
    assert.ok(!page.includes('#real-sales')); // payments are for testing here
    assert.equal((await boss(`/api/admin/settings/webhooks/${real.id}/test`, { json: {} })).status, 404);
    await boss(`/api/admin/settings/webhooks/${real.id}/remove`, { json: {} });
    assert.equal(received.length, 0);

    const test = await db.SalesWebhook.findOne({ where: { test: true } });
    await test.update({ url: `http://127.0.0.1:${webhook.address().port}/` });
    assert.equal((await boss(`/api/admin/settings/webhooks/${test.id}/test`, { json: {} })).status, 200);
    assert.match(received[0].content, /This is a test/);
    await boss(`/api/admin/settings/webhooks/${test.id}/remove`, { json: {} });
    assert.deepEqual((await db.SalesWebhook.findAll()).map((row) => row.test), [false]);
});

test('those in .env are copied once', async (t) => {
    await db.SalesWebhook.destroy({ where: {} });
    process.env.LIVE_SALES_ANNOUNCEMENT_WEBHOOK_URL = 'https://discord.test/old';
    t.after(() => { delete process.env.LIVE_SALES_ANNOUNCEMENT_WEBHOOK_URL; });
    await moveFromEnv();
    assert.deepEqual((await db.SalesWebhook.findAll()).map((row) => [row.test, row.url]), [[false, 'https://discord.test/old']]);
    await db.SalesWebhook.destroy({ where: {} });
    await moveFromEnv(); // removed on the page, so it stays gone
    assert.equal(await db.SalesWebhook.count(), 0);
});
