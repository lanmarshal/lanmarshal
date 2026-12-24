const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, db } = require('./helpers');
const paypal = require('../webapp/lib/paypal');
const settings = require('../webapp/lib/settings');
const { votesFor } = require('../webapp/lib/scores');
const { collect } = require('../webapp/lib/my_data');

const HOUR = 3600000;
const from = (hours) => new Date(Date.now() + hours * HOUR);
let app, event, item, shirt, addon, boss, desk, staff, admin;
test.before(async () => {
    app = await startApp();
    event = await db.Gathering.create({ name: 'LAN', visible: true, date_start: from(-1), date_stop: from(24) });
    const sale = { gathering_id: event.id, visible: true, sale_start: from(-9), sale_end: from(9) };
    item = await db.StoreItem.create({ ...sale, name: 'Seat', base_price: 40, is_seat: true, quantity_left: 20 });
    shirt = await db.StoreItem.create({ ...sale, name: 'Shirt', base_price: 15, is_seat: false, quantity_left: 20 });
    addon = await db.StoreItemAddon.create({ item_id: item.id, gathering_id: event.id, name: 'Monitor', price: 5, quantity_limit: 2, quantity_left: 10 });
    boss = await db.User.create({ name: 'Boss', steamID: '1', superAdmin: true });
    desk = await db.User.create({ name: 'Desk', steamID: '2' });
    admin = await app.visitor({ siteUID: boss.id, steamID: '1' });
    staff = await app.visitor({ siteUID: desk.id, steamID: '2', isStaff: true });
    await setUp({ door_mode: 'always' });
});
test.after(() => app.close());

const setUp = (values, who = admin) => who('/api/admin/settings/payments', { json: { paypal_on: 'yes', door_mode: 'off', door_limit: '4', ...values } });
let last = 10;
async function newBuyer(name) {
    const user = await db.User.create({ name, steamID: String(++last) });
    return [user, await app.visitor({ siteUID: user.id, steamID: user.steamID, steamHandle: name })];
}
const add = (visit, quantity, values = {}) => visit('/api/store/cart', { json: { order_action: 'addDetailLine', order_item: item.id, order_quantity: String(quantity), addons: {}, ...values } });
const send = async (visit, url, json = {}) => { const { status, text } = await visit(url, { json }); let body = text; try { body = JSON.parse(text); } catch { /* text */ } return { status, body }; };
const reserve = (visit) => send(visit, '/api/store/door');
const left = async () => [(await item.reload()).quantity_left, (await shirt.reload()).quantity_left, (await addon.reload()).quantity_left];

test('only super admins choose the ways to pay, and one has to stay', async () => {
    await setUp({ door_mode: 'off' }, staff);
    assert.equal(settings.current().door_mode, 'always');
    assert.equal((await setUp({ paypal_on: undefined })).status, 400);
    assert.equal((await setUp({ door_mode: 'never' })).status, 400);
    assert.equal((await setUp({ door_mode: 'always', door_limit: '0' })).status, 400);
});

test('from the start of the event, or not at all', async () => {
    const [, visit] = await newBuyer('Early');
    await add(visit, 1);
    for (const [door_mode, date_start, open] of [['off', from(-1), false], ['start', from(1), false], ['start', null, false], ['start', from(-1), true], ['always', from(1), true]]) {
        await setUp({ door_mode });
        await event.update({ date_start });
        assert.equal(/id="door_button"/.test((await visit('/store/cart')).text), open, `${door_mode} ${date_start}`);
        if (!open) assert.equal((await reserve(visit)).status, 409);
    }
    await event.update({ date_start: from(-3), date_stop: from(-1) }); // over
    assert.equal((await reserve(visit)).status, 409);
    await event.update({ date_start: from(1), date_stop: from(24) });

    await setUp({ paypal_on: undefined, door_mode: 'start' });
    const { text } = await visit('/store/cart');
    assert.match(text, /pay at the door from/);
    assert.doesNotMatch(text, /paypal\.com\/sdk|id="paypal_link"/);
    assert.equal((await visit('/api/store/checkout', { method: 'POST' })).status, 409);
    await event.update({ date_start: from(-1) });
    await setUp({ door_mode: 'always' });
});

test('a reservation gives tickets right away, and is not paid', async (t) => {
    const capture = t.mock.method(paypal, 'captureOrder', async () => { throw new Error('charged'); });
    const [buyer, visit] = await newBuyer('Rita');
    const before = await left();
    assert.equal((await reserve(visit)).status, 400);
    await add(visit, 2, { addons: { [addon.id]: '1' } });
    await add(visit, 1, { order_item: shirt.id });
    await db.StoreOrder.update({ api_token: 'OPEN' }, { where: { user_id: buyer.id } }); // PayPal was open in another tab
    assert.equal((await visit('/api/store/door', { form: new URLSearchParams() })).status, 400);
    const [first, second] = await Promise.all([reserve(visit), reserve(visit)]); // two clicks
    assert.deepEqual([first.status, second.status].sort(), [200, 400]);
    const { order } = first.status === 200 ? first.body : second.body;
    await visit('/store/ipn?token=OPEN');
    assert.equal(capture.mock.callCount(), 0);

    assert.equal(await db.GatheringTicket.count({ where: { user_id: buyer.id } }), 2);
    assert.deepEqual(await left(), [before[0] - 2, before[1] - 1, before[2] - 2]);
    const receipt = (await visit(`/store/receipt/${order}`)).text;
    assert.match(receipt, /To pay at the door[^]*\$105\.00/);
    assert.match((await visit('/profile')).text, /To pay at the door/);
    const { people } = JSON.parse((await admin('/admin/users')).text.match(/manageUsers\((.*)\)\);<\/script>/)[1]);
    const row = people.find((person) => person.id === buyer.id);
    assert.deepEqual([row.cents, row.orders, row.tickets[0].due], [0, 0, true]);
    assert.equal((await collect(buyer)).sections.find(({ title }) => title === 'Orders').rows[0].Paid, 'No');

    // They cancel it themselves, but nobody else can.
    const [, other] = await newBuyer('Other');
    assert.equal((await send(other, `/api/profile/orders/${order}/cancel`)).status, 404);
    assert.equal((await send(visit, `/api/profile/orders/${order}/cancel`)).status, 200);
    assert.deepEqual(await left(), before);
    for (const model of [db.GatheringTicket, db.StoreOrderTicket, db.StoreOrderDoor]) assert.equal(await model.count(), 0);
});

test('there is a limit to what is not paid yet', async () => {
    const [, visit] = await newBuyer('Hoarder');
    await add(visit, 5);
    assert.match((await reserve(visit)).body.error, /up to 4 tickets/);
    const [buyer, again] = await newBuyer('Collector');
    await add(again, 3);
    const { body: { order } } = await reserve(again);
    await add(again, 2);
    assert.equal((await reserve(again)).status, 409);
    await send(staff, '/api/admin/checkin/paid', { order, method: 'cash' });
    assert.equal((await reserve(again)).status, 200);
    const [, dresser] = await newBuyer('Dresser');
    await add(dresser, 5, { order_item: shirt.id });
    assert.match((await reserve(dresser)).body.error, /other items/);
    assert.equal(await db.GatheringTicket.count({ where: { user_id: buyer.id } }), 5);
});

test('staff note the payment once, and only then can the ticket vote', async () => {
    const [buyer, visit] = await newBuyer('Vera');
    await add(visit, 1);
    const { body: { order } } = await reserve(visit);
    assert.match((await visit(`/store/receipt/${order}`)).text, /Ticket #/);
    const votes = () => votesFor({ gathering_id: event.id }, { voters: 'ticket' }, buyer.id);
    assert.deepEqual(await votes(), []);
    const mine = async () => JSON.parse((await staff('/admin/checkindata')).text).tickets.find((ticket) => ticket.user.id === buyer.id);
    assert.deepEqual((await mine()).due, { order, cents: 4000, tickets: 1, buyer: { id: buyer.id, name: 'Vera' } });

    assert.equal((await send(visit, '/api/admin/checkin/paid', { order, method: 'cash' })).status, 403);
    assert.equal((await send(staff, '/api/admin/checkin/paid', { order, method: 'magic' })).status, 400);
    assert.equal((await staff('/api/admin/checkin/paid', { form: new URLSearchParams({ order, method: 'cash' }) })).status, 400);
    const both = await Promise.all(['cash', 'other'].map((method) => send(staff, '/api/admin/checkin/paid', { order, method })));
    assert.deepEqual(both.map(({ status }) => status).sort(), [200, 400]);
    assert.equal((await mine()).due, null);
    assert.equal((await votes()).length, 1);
    assert.equal((await db.StoreOrderDoor.findOne({ where: { order_id: order } })).received_by, desk.id);
    assert.equal((await send(visit, `/api/profile/orders/${order}/cancel`)).status, 409); // paid now

    // Only admins undo it.
    assert.equal((await send(staff, `/api/admin/sales/${order}/door/unpaid`)).status, 403);
    assert.equal((await send(admin, `/api/admin/sales/${order}/door/unpaid`)).status, 200);
    assert.deepEqual(await votes(), []);
    assert.equal((await send(admin, `/api/admin/sales/${order}/door/unpaid`)).status, 409);

    await db.GatheringTicket.update({ checked_in: true }, { where: { user_id: buyer.id } });
    assert.equal((await send(admin, `/api/admin/sales/${order}/door/cancel`)).status, 409); // already inside
    assert.equal((await db.StoreOrderDoor.count({ where: { order_id: order } })), 1);
    await db.GatheringTicket.update({ checked_in: false }, { where: { user_id: buyer.id } });
    assert.equal((await send(admin, `/api/admin/sales/${order}/door/cancel`)).status, 200);
    assert.equal(await db.StoreOrder.count({ where: { id: order } }), 0);
});

test('sales only count money that is in, and can be given back', async (t) => {
    const refund = t.mock.method(paypal, 'refundPayment', async () => { throw new Error('PayPal'); });
    await db.StoreOrderDoor.destroy({ where: {} });
    await db.StoreOrder.destroy({ where: {} });
    const [, first] = await newBuyer('First');
    const [, second] = await newBuyer('Second');
    await add(first, 1);
    await add(second, 2);
    const { body: { order } } = await reserve(first);
    await reserve(second);
    await send(admin, `/api/admin/sales/${order}/door/paid`, { method: 'cash' });
    await db.StoreOrder.create({ user_id: boss.id, gathering_id: event.id, paid: true, payment_type: 'paypal', total: 10, fee: 1, paid_date: new Date() });
    const { text } = await admin('/admin/sales');
    assert.match(text, /sales-gross">\$50\.00</);
    assert.match(text, /\$80\.00 to pay at the door/);
    assert.match(text, /Cash <strong>\$40\.00</);

    const { body } = await send(admin, `/api/admin/sales/${order}/refund`).then(() => admin(`/api/admin/sales/${order}/refund`)).then((reply) => ({ body: JSON.parse(reply.text) }));
    assert.deepEqual([body.door, body.paid, body.left, body.tickets.length], [true, 4000, 4000, 1]);
    const given = await send(admin, `/api/admin/sales/${order}/refund`, { amount: '40', tickets: [body.tickets[0].id], seen: 0 });
    assert.deepEqual(given, { status: 200, body: { refunded: '$40.00', pending: false, cancelled: 1 } });
    assert.equal(refund.mock.callCount(), 0);
    assert.match((await admin('/admin/sales')).text, /Cash <strong>\$0\.00</);
    assert.equal((await send(admin, `/api/admin/sales/${order}/door/unpaid`)).status, 409);
    const waiting = await db.StoreOrderDoor.findOne({ where: { paid_at: null } });
    assert.match(JSON.parse((await admin(`/api/admin/sales/${waiting.order_id}/refund`)).text).error, /not paid yet/);
});

test('settings warn when nothing is on sale during the event', async () => {
    assert.doesNotMatch((await admin('/admin/settings')).text, /nobody can buy one at the door/);
    await item.update({ sale_end: from(-2) });
    assert.match((await admin('/admin/settings')).text, /nobody can buy one at the door/);
    await item.update({ sale_end: from(9) });
});
