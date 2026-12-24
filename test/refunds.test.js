const test = require('node:test');
const assert = require('node:assert/strict');
const { OrdersController, PaymentsController } = require('@paypal/paypal-server-sdk');
const { startApp, db } = require('./helpers');
const paypal = require('../webapp/lib/paypal');

let app, admin, gathering, buyer, friend, item, room, orders = 0;

test.before(async () => {
    app = await startApp();
    const dates = { visible: true, date_start: new Date(), date_stop: new Date() };
    gathering = await db.Gathering.create({ name: 'LAN', ...dates });
    buyer = await db.User.create({ name: 'Buyer', steamID: '1' });
    friend = await db.User.create({ name: 'Friend', steamID: '2' });
    item = await db.StoreItem.create({ gathering_id: gathering.id, name: 'Seat', is_seat: true, quantity_left: 10 });
    room = await db.SeatingRoom.create({ gathering_id: gathering.id, name: 'Main', ticket_item_id: item.id });
    admin = await app.visitor({ siteUID: buyer.id, isAdmin: true, isStaff: true, gatheringID: gathering.id });
});
test.after(() => app.close());

// A paid order with its tickets. Each has a seat.
async function sell({ quantity = 1, linked = true, ...values } = {}) {
    const order = await db.StoreOrder.create({
        gathering_id: gathering.id, user_id: buyer.id, paid: true, payment_type: 'paypal', paid_date: new Date(),
        total: 60 * quantity, fee: 2.59, api_token: `ORDER${++orders}`, ...values,
    });
    await db.StoreOrderDetailLine.create({ order_id: order.id, item_id: item.id, quantity, options: '{}' });
    const tickets = [];
    for (let i = 0; i < quantity; i++) {
        const ticket = await db.GatheringTicket.create({ user_id: order.user_id, gathering_id: gathering.id, item_id: item.id, seats: 1, checked_in: false, ticket_uuid: `t${orders}-${i}` });
        await db.SeatingSeatUsers.create({ gathering_id: gathering.id, room_id: room.id, x: orders, y: i, ticket_id: ticket.id, user_id: buyer.id });
        if (linked) await db.StoreOrderTicket.create({ order_id: order.id, ticket_id: ticket.id });
        tickets.push(ticket);
    }
    return { order, tickets };
}

// Stands in for PayPal's side of one payment. It remembers refunds.
function fakePayPal(t, { cents = 6000, status = 'completed', refunds = [] } = {}) {
    const state = { refunds };
    t.mock.method(paypal, 'getPayment', async () => ({ id: `CAP${orders}`, status, cents, fee: '2.59', refunds: [...state.refunds] }));
    state.refund = t.mock.method(paypal, 'refundPayment', async (orderID, payment, amount) => {
        const refund = { id: `${orderID}-R${state.refunds.length}`, status: 'completed', cents: amount, feeCents: 0, date: new Date().toISOString() };
        state.refunds.push(refund);
        return refund;
    });
    return state;
}

const look = async (order, visit = admin) => {
    const { status, text } = await visit(`/api/admin/sales/${order.id}/refund`);
    return { status, ...JSON.parse(text) };
};
const refund = async (order, json, visit = admin) => {
    const { status, text } = await visit(`/api/admin/sales/${order.id}/refund`, { json: { tickets: [], seen: 0, ...json } });
    return { status, ...JSON.parse(text) };
};
const left = async () => (await item.reload()).quantity_left;
const failure = (statusCode, body) => Object.assign(new Error('failed'), { statusCode, body });

test('refunds are for admins only, and only for this event', async (t) => {
    const { order } = await sell();
    const fake = fakePayPal(t);
    for (const session of [{}, { siteUID: 1 }, { siteUID: 1, isStaff: true }]) {
        const visit = await app.visitor(session);
        assert.equal((await look(order, visit)).status, 403);
        assert.equal((await refund(order, { amount: '60' }, visit)).status, 403);
    }
    const { order: other } = await sell({ gathering_id: gathering.id + 1 });
    assert.equal((await look(other)).status, 404);
    assert.equal((await refund(other, { amount: '60' })).status, 404);
    // What another site's form could send.
    assert.equal((await admin(`/api/admin/sales/${order.id}/refund`, { form: new URLSearchParams({ amount: '60', seen: '0' }) })).status, 400);
    assert.equal(fake.refund.mock.callCount(), 0);
});

test('a full refund cancels the chosen tickets, frees their seats and puts them back on sale', async (t) => {
    const { order, tickets } = await sell({ quantity: 2 });
    fakePayPal(t, { cents: 12000 });
    const before = await left();
    const details = await look(order);
    assert.deepEqual([details.left, details.exact, details.bought], [12000, true, 2]);
    assert.deepEqual(details.tickets.map((ticket) => ticket.id), tickets.map((ticket) => ticket.id));
    assert.match(details.tickets[0].seat, /^Main /);

    const result = await refund(order, { amount: '120.00', tickets: [tickets[0].id] });
    assert.deepEqual([result.status, result.refunded, result.cancelled], [200, '$120.00', 1]);
    assert.equal(await db.GatheringTicket.findByPk(tickets[0].id), null);
    assert.equal(await db.SeatingSeatUsers.findOne({ where: { ticket_id: tickets[0].id } }), null);
    assert.ok(await db.GatheringTicket.findByPk(tickets[1].id));
    assert.equal(await left(), before + 1);
    assert.equal((await db.StoreRefund.findOne({ where: { order_id: order.id } })).refunded_by, buyer.id);

    assert.equal((await refund(order, { amount: '1', seen: 1 })).status, 400); // nothing left
    // The other ticket can still be cancelled without more money.
    assert.equal((await refund(order, { amount: '0.00', tickets: [tickets[1].id], seen: 1 })).cancelled, 1);
});

test('partial refunds add up and never go over what was paid', async (t) => {
    const { order } = await sell();
    const fake = fakePayPal(t);
    for (const amount of ['', '-5', '1.234', 'abc', '60.01', 60, undefined]) assert.equal((await refund(order, { amount })).status, 400, String(amount));
    assert.equal((await refund(order, { amount: '0' })).status, 400);
    assert.equal((await refund(order, { amount: '20.50' })).status, 200);
    // A window that was opened before that refund has to look again.
    assert.equal((await refund(order, { amount: '20.50' })).status, 409);
    assert.equal((await refund(order, { amount: '39.51', seen: 1 })).status, 400);
    // Still counted when PayPal's list is behind.
    fake.refunds.length = 0;
    assert.equal((await look(order)).left, 3950);
    assert.equal((await refund(order, { amount: '39.50', seen: 1 })).status, 200);
    assert.equal(fake.refund.mock.callCount(), 2);
});

test('two refunds at the same time only send one', async (t) => {
    const { order } = await sell();
    const fake = fakePayPal(t);
    const results = await Promise.all([refund(order, { amount: '10' }), refund(order, { amount: '10' })]);
    assert.deepEqual(results.map((result) => result.status).sort(), [200, 409]);
    assert.equal(fake.refund.mock.callCount(), 1);
});

test('when PayPal refuses or does not answer, tickets are kept', async (t) => {
    const { order, tickets } = await sell();
    const fake = fakePayPal(t);
    const send = () => refund(order, { amount: '60', tickets: [tickets[0].id] });
    fake.refund.mock.mockImplementationOnce(async () => { throw failure(422, '{"details":[{"description":"Not enough money."}]}'); });
    let result = await send();
    assert.equal(result.status, 502);
    assert.match(result.error, /refused.*Not enough money/);
    fake.refund.mock.mockImplementationOnce(async () => { throw new Error('timeout'); });
    result = await send();
    assert.equal(result.status, 502);
    assert.match(result.error, /may or may not/);
    fake.refund.mock.mockImplementationOnce(async () => ({ id: 'F1', status: 'failed', cents: 6000, feeCents: 0 }));
    assert.equal((await send()).status, 502);
    assert.ok(await db.GatheringTicket.findByPk(tickets[0].id));
    assert.equal((await look(order)).left, 6000);
});

test('payments that PayPal does not know, or that are not finished, cannot be refunded', async (t) => {
    const { order } = await sell();
    const fake = fakePayPal(t, { status: 'pending' });
    assert.equal((await look(order)).left, 0);
    assert.equal((await refund(order, { amount: '60' })).status, 400);
    paypal.getPayment.mock.mockImplementation(async () => { throw failure(404); });
    assert.match((await look(order)).error, /different PayPal account/);
    assert.equal((await refund(order, { amount: '60' })).status, 502);
    assert.equal(fake.refund.mock.callCount(), 0);
});

test('older orders offer likely tickets, but not ones from another order', async (t) => {
    fakePayPal(t);
    const { tickets: [known] } = await sell();
    const { order, tickets: [mine] } = await sell({ linked: false });
    const { tickets: [older] } = await sell({ linked: false, user_id: friend.id });
    await db.sequelize.query('UPDATE gatheringTickets SET createdAt = ? WHERE id = ?', { replacements: ['2020-01-01 00:00:00.000 +00:00', older.id] });
    const details = await look(order);
    assert.equal(details.exact, false);
    const ids = details.tickets.map((ticket) => ticket.id);
    assert.ok(ids.includes(mine.id));
    assert.equal(details.tickets.find((ticket) => ticket.id === mine.id).likely, true);
    assert.ok(!ids.includes(known.id) && !ids.includes(older.id));
    assert.equal((await refund(order, { amount: '60', tickets: [older.id] })).status, 409);
    assert.ok(await db.GatheringTicket.findByPk(older.id));
});

test("refunds made on PayPal's site show up, and the totals include every refund", async (t) => {
    await db.StoreOrder.destroy({ where: {} });
    await db.StoreRefund.destroy({ where: {} });
    const { order } = await sell();
    fakePayPal(t, { refunds: [
        { id: 'EXT1', status: 'completed', cents: 2000, feeCents: 50, date: new Date().toISOString() },
        { id: 'EXT2', status: 'failed', cents: 1000, feeCents: 0, date: new Date().toISOString() },
    ] });
    const details = await look(order);
    assert.equal(details.left, 4000);
    assert.equal(details.refunds[0].by, null);
    const page = (await admin('/admin/sales')).text;
    const figure = (name) => page.match(new RegExp(`sales-${name}">([^<]*)<`))[1];
    assert.deepEqual(['gross', 'fees', 'refunded', 'net'].map(figure), ['$60.00', '$2.09', '$20.00', '$37.91']);
});

test('reads and refunds a payment with the current API', async (t) => {
    const money = (value) => ({ currencyCode: 'USD', value });
    t.mock.method(OrdersController.prototype, 'getOrder', async () => ({ result: { purchaseUnits: [{ payments: {
        captures: [{ id: 'CAP', status: 'PARTIALLY_REFUNDED', amount: money('60.00'), sellerReceivableBreakdown: { paypalFee: money('2.59') } }],
        refunds: [{ id: 'R1', status: 'COMPLETED', amount: money('19.99'), createTime: 'then' }],
    } }] } }));
    const send = t.mock.method(PaymentsController.prototype, 'refundCapturedPayment', async () => ({ result: { id: 'R2', status: 'PENDING', amount: money('40.01') } }));
    const payment = await paypal.getPayment('NEW');
    assert.deepEqual(payment, { id: 'CAP', status: 'partially_refunded', cents: 6000, fee: '2.59', refunds: [{ id: 'R1', status: 'completed', cents: 1999, feeCents: 0, date: 'then' }] });
    assert.equal(await paypal.getFee('NEW'), '2.59');
    const made = await paypal.refundPayment('NEW', payment, 4001);
    assert.deepEqual([made.id, made.status, made.cents], ['R2', 'pending', 4001]);
    await paypal.refundPayment('NEW', payment, 4001);
    const [first, again] = send.mock.calls.map((call) => call.arguments[0]);
    assert.equal(first.captureId, 'CAP');
    assert.deepEqual(first.body, { amount: money('40.01') });
    assert.equal(first.paypalRequestId, again.paypalRequestId); // so PayPal can tell it is the same refund
});

test('reads and refunds a payment with the older API', async (t) => {
    t.mock.method(paypal.client.clientCredentialsAuthManager, 'fetchToken', async () => ({ accessToken: 'token' }));
    const sent = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        sent.push({ url, ...options });
        return new Response(JSON.stringify(options.method === 'POST'
            ? { id: 'R2', state: 'completed', amount: { total: '40.00' }, refund_from_transaction_fee: { value: '1.10' } }
            : { transactions: [{ related_resources: [
                { sale: { id: 'SALE', state: 'partially_refunded', amount: { total: '50.00' }, transaction_fee: { value: '2.00' } } },
                { refund: { id: 'R1', state: 'completed', amount: { total: '-10.00' } } },
            ] }] }));
    });
    const payment = await paypal.getPayment('PAYID-1');
    assert.deepEqual([payment.id, payment.cents, payment.fee, payment.refunds[0].cents], ['SALE', 5000, '2.00', 1000]);
    const made = await paypal.refundPayment('PAYID-1', payment, 4000);
    assert.deepEqual([made.id, made.cents, made.feeCents], ['R2', 4000, 110]);
    assert.match(sent[1].url, /sandbox\.paypal\.com\/v1\/payments\/sale\/SALE\/refund$/);
    assert.deepEqual(JSON.parse(sent[1].body), { amount: { total: '40.00', currency: 'USD' } });
    assert.ok(sent[1].headers['PayPal-Request-Id']);
});
