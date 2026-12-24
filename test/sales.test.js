const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startApp, db } = require('./helpers');
const paypal = require('../webapp/lib/paypal');

let app, admin, sale, other, webhook;
const received = [];

test.before(async () => {
    app = await startApp();
    const dates = { visible: true, date_start: new Date(), date_stop: new Date() };
    const gathering = await db.Gathering.create({ name: 'LAN', ...dates });
    const buyer = await db.User.create({ name: 'Buyer <b>', steamID: '1' });
    const item = await db.StoreItem.create({ gathering_id: gathering.id, name: 'Seat', is_seat: true });
    const order = (values) => db.StoreOrder.create({
        gathering_id: gathering.id, user_id: buyer.id, paid: true, payment_type: 'paypal', paid_date: new Date(), payer_first_name: 'Realname', payer_last_name: 'Secretson', payer_email: 'payer@example.test', ...values,
    });
    sale = await order({ total: 60, fee: 2.59, api_token: 'NEW1' });
    await order({ total: 100.1, api_token: 'PAYID-1' });
    other = await order({ total: 999, gathering_id: gathering.id + 1 }); // another gathering
    await order({ total: 999, paid: false }); // never finished
    await order({ payment_type: null }); // free admin checkout
    await db.StoreOrderDetailLine.create({ order_id: sale.id, item_id: item.id, quantity: 2, options: '{}' });
    admin = await app.visitor({ siteUID: buyer.id, isAdmin: true, isStaff: true, gatheringID: gathering.id });
    webhook = http.createServer((req, res) => {
        let body = '';
        req.on('data', (chunk) => { body += chunk; });
        req.on('end', () => { received.push(JSON.parse(body)); res.writeHead(204).end(); });
    });
    await new Promise((resolve) => { webhook.listen(0, '127.0.0.1', resolve); });
});
test.after(async () => {
    webhook.closeAllConnections();
    webhook.close();
    await app.close();
});

const figure = (text, name) => text.match(new RegExp(`sales-${name}">([^<]*)<`))[1];
const post = (visit, path) => visit(`/api/admin/sales/${path}`, { method: 'POST' });

test('sales are for admins only', async () => {
    for (const session of [{}, { siteUID: 1 }, { siteUID: 1, isStaff: true }]) {
        const visit = await app.visitor(session);
        assert.equal((await visit('/admin/sales')).location, '/');
        assert.equal((await post(visit, 'fees')).status, 403);
        assert.equal((await post(visit, `${sale.id}/announce`)).status, 403);
    }
});

test("adds up this gathering's PayPal orders, and fills in missing fees", async (t) => {
    const getFee = t.mock.method(paypal, 'getFee', async () => '3.98');
    const before = (await admin('/admin/sales')).text;
    assert.deepEqual(['gross', 'fees', 'net'].map((name) => figure(before, name)), ['$160.10', '$2.59', '$157.51']);
    assert.match(before, /missing for 1 of 2 orders/);
    assert.match(before, /2 × Seat/);
    assert.match(before, /Realname[^]*Secretson[^]*mailto:payer@example\.test/);
    assert.doesNotMatch(before, /Buyer <b>/);

    assert.deepEqual(JSON.parse((await post(admin, 'fees')).text), { found: 1, missing: 0 });
    assert.deepEqual(getFee.mock.calls.map((call) => call.arguments), [['PAYID-1']]);
    const after = (await admin('/admin/sales')).text;
    assert.deepEqual(['gross', 'fees', 'net'].map((name) => figure(after, name)), ['$160.10', '$6.57', '$153.53']);
    assert.doesNotMatch(after, /missing for/);
});

test('an order can be announced again', async () => {
    assert.equal((await post(admin, `${sale.id}/announce`)).status, 502); // no webhook yet
    await db.SalesWebhook.create({ test: true, name: '#sales', url: `http://127.0.0.1:${webhook.address().port}/` });
    assert.equal((await post(admin, `${sale.id}/announce`)).status, 200);
    assert.deepEqual(received[0].embeds[0].fields.map((field) => field.value), ['2', '$60.00']);
    assert.doesNotMatch(JSON.stringify(received), /Realname|Secretson|payer@/);
    assert.equal((await post(admin, `${other.id}/announce`)).status, 404);
    assert.equal(received.length, 1);
});
