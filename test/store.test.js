const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, db } = require('./helpers');
const paypal = require('../webapp/lib/paypal');

let app, gathering, buyer, item, addon;
const day = 24 * 60 * 60 * 1000;

test.before(async () => {
    app = await startApp();
    gathering = await db.Gathering.create({ name: 'LAN', visible: true, date_start: new Date(), date_stop: new Date() });
    buyer = await db.User.create({ name: 'Buyer', steamID: '1' });
    item = await db.StoreItem.create({
        gathering_id: gathering.id, name: 'Seat', description: 'A seat', base_price: 50, quantity_start: 10, quantity_left: 10,
        is_seat: true, visible: true, sale_start: new Date(Date.now() - day), sale_end: new Date(Date.now() + day),
    });
    addon = await db.StoreItemAddon.create({ item_id: item.id, gathering_id: gathering.id, name: 'Monitor', price: 5, quantity_limit: 2, quantity_left: 10 });
});
test.after(() => app.close());

const login = () => app.visitor({ siteUID: buyer.id, steamID: '1', steamHandle: 'Buyer' });
const add = (values = {}) => ({ json: { order_action: 'addDetailLine', order_item: item.id, order_quantity: '2', addons: { [addon.id]: '1' }, ...values } });
const completed = (value) => ({
    status: 'COMPLETED',
    payer: { name: { givenName: 'Test', surname: 'Buyer' }, emailAddress: 'payer@example.test' },
    purchaseUnits: [{ payments: { captures: [{ status: 'COMPLETED', amount: { value }, createTime: new Date().toISOString() }] } }],
});

test('buys tickets through PayPal, and only once', async (t) => {
    const create = t.mock.method(paypal, 'createOrder', async () => ({ id: 'PP1', approvalUrl: 'https://paypal.test/approve' }));
    const capture = t.mock.method(paypal, 'captureOrder', async () => completed('110.00'));
    const visit = await login();

    assert.equal((await visit('/api/store/cart', add())).status, 200);
    assert.equal((await visit('/store/cart')).status, 200);
    assert.equal((await visit('/store/checkout')).location, 'https://paypal.test/approve');
    assert.equal(create.mock.calls[0].arguments[0].totalCents, 11000);

    const receipt = (await visit('/store/ipn?token=PP1&PayerID=X')).text;
    assert.equal(receipt.match(/Ticket #\d+/g).length, 2);
    assert.match(receipt, /class="receipt-total">\$110\.00</);
    assert.doesNotMatch(receipt, /payer@example\.test/);
    // Refreshing shows the same tickets to the buyer, and nothing to anyone else.
    assert.deepEqual((await visit('/store/ipn?token=PP1')).text.match(/Ticket #\d+/g), receipt.match(/Ticket #\d+/g));
    const stranger = (await (await app.visitor())('/store/ipn?token=PP1')).text;
    assert.match(stranger, /already been paid/);
    assert.doesNotMatch(stranger, /Ticket #|Order #/);
    assert.equal(capture.mock.callCount(), 1);
    assert.equal(await db.GatheringTicket.count({ where: { user_id: buyer.id } }), 2);
    assert.equal(await db.StoreOrderTicket.count(), 2); // so a refund knows which tickets to cancel
    assert.equal((await item.reload()).quantity_left, 8);
});

test('the cart shows what PayPal will charge, and the PayPal button can start a payment', async (t) => {
    const create = t.mock.method(paypal, 'createOrder', async () => ({ id: 'PP9', approvalUrl: 'https://paypal.test/approve' }));
    const visit = await login();
    assert.equal((await visit('/api/store/checkout', { method: 'POST' })).status, 400);
    await visit('/api/store/cart', add());
    assert.match((await visit('/store/cart')).text, /class="cart-total">\$110\.00</);

    const guest = await app.visitor();
    await guest('/api/store/cart', add());
    assert.equal((await guest('/api/store/checkout', { method: 'POST' })).status, 401);
    assert.doesNotMatch((await guest('/store/cart')).text, /paypal\.com\/sdk/);

    assert.deepEqual(JSON.parse((await visit('/api/store/checkout', { method: 'POST' })).text), { id: 'PP9' });
    assert.equal(create.mock.calls[0].arguments[0].totalCents, 11000);
    assert.ok(await db.StoreOrder.findOne({ where: { api_token: 'PP9', user_id: buyer.id } }));
});

test('a cart with something no longer for sale can be fixed but not paid for', async (t) => {
    t.mock.method(console, 'error', () => {});
    const gone = await db.StoreItem.create({ ...item.toJSON(), id: undefined, name: 'Old Shirt' });
    const visit = await login();
    await visit('/api/store/cart', add());
    await visit('/api/store/cart', add({ order_item: gone.id, addons: {} }));
    await gone.update({ visible: false });
    const { status, text } = await visit('/store/cart');
    assert.equal(status, 200);
    assert.match(text, /No longer for sale/);
    assert.doesNotMatch(text, /paypal\.com\/sdk/);
    assert.equal((await visit('/api/store/checkout', { method: 'POST' })).status, 502);
});

test('the item page only offers what can be bought', async () => {
    const visit = await app.visitor();
    const page = async (values) => {
        const made = await db.StoreItem.create({ ...item.toJSON(), id: undefined, name: 'Thing </script>', quantity_left: 5, ...values });
        await db.StoreItemPricing.create({ item_id: made.id, gathering_id: gathering.id, item_count: 3, price: 40 });
        await db.StoreItemPricing.create({ item_id: made.id, gathering_id: gathering.id, item_count: 1, price: 1, price_until: new Date(0) });
        return (await visit(`/store/item/${made.id}`)).text;
    };
    const open = await page({});
    assert.match(open, /3 or more[^]*\$40\.00 each/);
    assert.doesNotMatch(open, /\$1\.00/);
    assert.match(open, /id="item_form"/);
    for (const [values, message] of [[{ quantity_left: 0 }, /Sold out/], [{ sale_end: new Date(0) }, /Sales have ended/], [{ sale_start: new Date(Date.now() + day) }, /On sale from/]]) {
        const closed = await page(values);
        assert.match(closed, message);
        assert.doesNotMatch(closed, /id="item_form"/);
    }
});

test('shirts and extras run out', async (t) => {
    const values = { gathering_id: gathering.id, base_price: 10, visible: true, sale_start: new Date(Date.now() - day), sale_end: new Date(Date.now() + day) };
    const shirt = await db.StoreItem.create({ ...values, name: 'Tee', is_seat: false, quantity_start: 5, quantity_left: 5 });
    const extra = (name, is_seat, quantity_left) => db.StoreItemAddon.create({ item_id: shirt.id, name, is_seat, quantity_left, price: 0, quantity_limit: 3 });
    const [wrap, seat] = [await extra('Wrap', false, 3), await extra('Desk', true, 9)];
    const want = (quantity, addons = {}) => add({ order_item: shirt.id, order_quantity: String(quantity), addons });
    const left = async () => Promise.all([shirt, wrap, seat].map(async (row) => (await row.reload()).quantity_left));

    let started = 0;
    t.mock.method(paypal, 'createOrder', async () => ({ id: `STOCK${++started}`, approvalUrl: 'https://paypal.test/approve' }));
    const capture = t.mock.method(paypal, 'captureOrder', async () => completed('10.00'));
    const visit = await login();
    assert.match((await visit('/api/store/cart', want(2, { [wrap.id]: '2' }))).text, /Only 3 left of Wrap/);
    assert.match((await visit('/api/store/cart', want(2, { [seat.id]: '2' }))).text, /Only 5 left of Tee/);
    assert.equal((await visit('/api/store/cart', want(1, { [wrap.id]: '2', [seat.id]: '1' }))).status, 200);
    assert.match((await visit('/api/store/cart', want(4))).text, /counting what is in your cart/);

    // Two other people fill their carts, and one gets as far as approving the payment.
    const [late, later] = [await login(), await login()];
    await late('/api/store/cart', want(4));
    await later('/api/store/cart', want(4));
    await late('/store/checkout'); // STOCK1
    await visit('/store/checkout'); // STOCK2
    assert.equal((await visit('/store/ipn?token=STOCK2')).status, 200);
    assert.deepEqual(await left(), [3, 1, 8]);

    assert.match((await late('/store/ipn?token=STOCK1')).text, /have not been charged/);
    assert.equal(capture.mock.callCount(), 1);
    assert.deepEqual(await left(), [3, 1, 8]);
    assert.equal((await later('/api/store/checkout', { method: 'POST' })).status, 409);
    assert.equal((await later('/store/checkout')).location, '/store/cart');
    const cart = (await later('/store/cart')).text;
    assert.match(cart, /Only 3 left of Tee/);
    assert.doesNotMatch(cart, /paypal\.com\/sdk/);
    await shirt.destroy();
});

test('changing the cart cancels a checkout already started', async (t) => {
    t.mock.method(paypal, 'createOrder', async () => ({ id: 'PP2', approvalUrl: 'https://paypal.test/approve' }));
    const capture = t.mock.method(paypal, 'captureOrder', async () => completed('50.00'));
    const visit = await login();
    await visit('/api/store/cart', add({ order_quantity: '1' }));
    await visit('/store/checkout');
    await visit('/api/store/cart', add());
    assert.equal((await visit('/store/ipn?token=PP2')).status, 502);
    assert.equal(capture.mock.callCount(), 0);
});

test('creates no tickets when payment fails', async (t) => {
    t.mock.method(paypal, 'createOrder', async () => ({ id: 'PP3', approvalUrl: 'https://paypal.test/approve' }));
    t.mock.method(paypal, 'captureOrder', async () => { throw new Error('declined'); });
    t.mock.method(console, 'error', () => {});
    const visit = await login();
    await visit('/api/store/cart', add());
    await visit('/store/checkout');
    const before = await db.GatheringTicket.count();
    assert.equal((await visit('/store/ipn?token=PP3')).status, 502);
    assert.equal(await db.GatheringTicket.count(), before);
});

test('rejects bad cart lines', async () => {
    const visit = await login();
    const bad = [{ order_quantity: 'process.exit()' }, { order_quantity: '999' }, { order_item: 999 },
        { addons: { [addon.id]: 'process.exit()' } }, { addons: { [addon.id]: '3' } }];
    for (const values of bad) assert.equal((await visit('/api/store/cart', add(values))).status, 400);
});

test("cannot change someone else's cart", async () => {
    const owner = await login();
    await owner('/api/store/cart', add());
    const line = await db.StoreOrderDetailLine.findOne({ order: [['id', 'DESC']] });
    const other = await app.visitor();
    await other('/api/store/cart', { json: { order_action: 'removeLine', cartLineID: line.id } });
    assert.ok(await db.StoreOrderDetailLine.findByPk(line.id));
});

const press = (values = {}) => ({ form: new URLSearchParams(values) });
const details = (values = {}) => press({
    name: 'Shirt', description: 'Soft', image: '', gathering_id: gathering.id, base_price: '20.50', quantity_start: '30',
    sale_start: new Date(Date.now() - day).toISOString(), sale_end: new Date(Date.now() + day).toISOString(), visible: '1', is_seat: '0', ...values,
});

test('store management is for admins', async () => {
    const visit = await login();
    const before = await db.StoreItem.count();
    await visit('/admin/store/new', details());
    await visit(`/admin/store/${item.id}`, details({ quantity_left: '1' }));
    await visit(`/admin/store/${item.id}/extras/${addon.id}/delete`, press());
    await visit(`/admin/store/${item.id}/prices`, press({ item_count: '1', price: '0' }));
    assert.ok(await db.StoreItemAddon.findByPk(addon.id));
    assert.deepEqual([await db.StoreItem.count(), (await item.reload()).name, await db.StoreItemPricing.count({ where: { item_id: item.id } })], [before, 'Seat', 0]);
    assert.equal((await visit('/store/admincheckout')).location, '/store');

    const admin = await app.visitor({ siteUID: buyer.id, isAdmin: true });
    await admin('/api/store/cart', add());
    assert.match((await admin('/store/admincheckout')).text, /No payment taken[^]*Ticket #/);
});

test('admins can add and change items', async () => {
    const admin = await app.visitor({ siteUID: buyer.id, isAdmin: true });
    const { location } = await admin('/admin/store/new', details());
    const made = await db.StoreItem.findOne({ where: { name: 'Shirt' } });
    assert.equal(location, `/admin/store/${made.id}?saved`);
    assert.deepEqual([made.base_price, made.quantity_left, made.visible, made.is_seat], [20.5, 30, true, false]);
    assert.match((await (await app.visitor())('/store')).text, /Shirt/);

    // Problems are explained, nothing is saved, and what was typed is kept.
    for (const bad of [{ name: ' ' }, { base_price: '' }, { base_price: '-1' }, { quantity_start: '1.5' }, { sale_end: '' }, { sale_end: new Date(0).toISOString() }, { sale_start: '2026-01-01T10:00' }]) {
        const reply = await admin(`/admin/store/${made.id}`, details({ description: 'Typed text', quantity_left: '30', quantity_left_was: '30', ...bad }));
        assert.equal(reply.status, 400);
        assert.match(reply.text, /Not saved\.[^]*Typed text/);
    }
    assert.equal((await made.reload()).description, 'Soft');

    // Three are sold while the form is open. The old copy of the regular price goes away.
    await db.StoreItemPricing.create({ item_id: made.id, gathering_id: gathering.id, item_count: 0, price: 1 });
    await made.decrement('quantity_left', { by: 3 });
    await admin(`/admin/store/${made.id}`, details({ name: 'Shirt 2', quantity_left: '30', quantity_left_was: '30' }));
    assert.deepEqual([(await made.reload()).name, made.quantity_left], ['Shirt 2', 27]);
    await admin(`/admin/store/${made.id}`, details({ quantity_left: '40', quantity_left_was: '27' }));
    assert.equal((await made.reload()).quantity_left, 40);
    assert.equal(await db.StoreItemPricing.count({ where: { item_id: made.id } }), 0);
    await made.destroy();
});

test('admins can add, change and delete special prices and extras', async () => {
    const admin = await app.visitor({ siteUID: buyer.id, isAdmin: true });
    const other = await db.StoreItem.create({ ...item.toJSON(), id: undefined, name: 'Other' });
    for (const [kind, model, values, change, bad] of [
        ['prices', db.StoreItemPricing, { item_count: '5', price: '45', price_until: '' }, { price: '42' }, { item_count: '0' }],
        ['extras', db.StoreItemAddon, { name: 'Lamp', description: '', price: '3', quantity_start: '9', quantity_limit: '2', is_seat: '0' }, { price: '4' }, { quantity_limit: '' }],
    ]) {
        const page = `/admin/store/${other.id}/${kind}`;
        assert.equal((await admin(page, press({ ...values, ...bad }))).status, 400);
        await admin(page, press(values));
        const [entry, ...rest] = await model.findAll({ where: { item_id: other.id } });
        assert.equal(rest.length, 0);
        if (kind === 'extras') assert.equal(entry.quantity_left, 9);
        if (kind === 'extras') await entry.decrement('quantity_left', { by: 2 }); // sold while the form is open
        await admin(`${page}/${entry.id}`, press({ ...values, ...change, quantity_left: '9', quantity_left_was: '9' }));
        assert.equal((await entry.reload()).price, Number(change.price));
        if (kind === 'extras') assert.equal(entry.quantity_left, 7);
        // Only from the item it belongs to, and never by following a link.
        await admin(`/admin/store/${item.id}/${kind}/${entry.id}/delete`, press());
        await admin(`${page}/${entry.id}/delete`);
        assert.ok(await model.findByPk(entry.id));
        await admin(`${page}/${entry.id}/delete`, press());
        assert.equal(await model.findByPk(entry.id), null);
    }
    await other.destroy();
});

test('buying a ticket takes agreeing to the policy', async (t) => {
    t.mock.method(paypal, 'createOrder', async () => ({ id: 'POLICY', approvalUrl: 'https://paypal.test/approve' }));
    await gathering.update({ date_stop: new Date(Date.now() + day) });
    const admin = await app.visitor({ siteUID: 77, isSuperAdmin: true });
    const save = (json) => admin('/api/admin/policy', { json });
    const visit = await login();
    const friend = await db.User.create({ name: 'Friend', steamID: '2' });
    const friendly = await app.visitor({ siteUID: friend.id, steamID: '2' });
    assert.equal((await visit('/policy')).location, '/');
    assert.equal((await visit('/api/admin/policy', { json: { text: 'x' } })).status, 403);
    assert.equal((await visit('/admin/policy')).location, '/');
    const eventAdmin = await app.visitor({ siteUID: 79, isAdmin: true, isStaff: true });
    assert.equal((await eventAdmin('/api/admin/policy', { json: { text: 'x' } })).status, 403);
    assert.equal((await eventAdmin('/admin/policy')).location, '/');
    assert.match((await admin('/admin/policy')).text, /only a draft/);
    assert.match((await save({ text: 'By [NAME]' })).text, /Fill in or remove \[NAME\]/);

    await save({ text: '# Be nice\nNo <b>running</b>.' });
    assert.match((await (await app.visitor())('/policy')).text, /<h4[^>]*>Be nice<\/h4>[^]*No &lt;b&gt;running/);
    const id = async () => (await db.Policy.findOne({ order: [['id', 'DESC']] })).id;
    const first = await id();
    const cannotPay = async (who) => {
        assert.match((await who('/store/cart')).text, /id="cart_policy"/);
        assert.equal((await who('/api/store/checkout', { method: 'POST' })).status, 409);
        assert.equal((await who('/store/checkout')).location, '/store/cart');
    };
    await visit('/api/store/cart', add());
    await cannotPay(visit);
    await admin('/api/store/cart', add());
    assert.equal((await admin('/store/admincheckout')).location, '/store/cart');
    assert.equal((await visit('/api/policy/agree', { json: { id: first + 1, under_18: false } })).status, 409);
    assert.equal((await (await app.visitor())('/api/policy/agree', { json: { id: first, under_18: false } })).status, 401);
    assert.equal((await visit('/api/policy/agree', { json: { id: first, under_18: false } })).status, 200);
    assert.equal((await visit('/api/store/checkout', { method: 'POST' })).status, 200);
    assert.doesNotMatch((await visit('/store/cart')).text, /id="cart_policy"/);

    // Other things don't need it.
    const shirt = await db.StoreItem.create({ ...item.toJSON(), id: undefined, name: 'Plain Tee', is_seat: false });
    await friendly('/api/store/cart', add({ order_item: shirt.id, addons: {} }));
    assert.equal((await friendly('/api/store/checkout', { method: 'POST' })).status, 200);

    // Someone who was given a ticket is asked on the site, and staff can see it.
    assert.doesNotMatch((await friendly('/')).text, /id="policy_reminder"/);
    await db.GatheringTicket.create({ user_id: friend.id, gathering_id: gathering.id, item_id: item.id });
    assert.match((await friendly('/')).text, /id="policy_reminder"/);
    assert.match((await friendly('/policy')).text, /id="policy_agree"/);
    const staff = await app.visitor({ siteUID: 78, isStaff: true });
    const missing = async () => JSON.parse((await staff('/admin/checkindata')).text).tickets.find((ticket) => ticket.user.id === friend.id).user.noPolicy;
    assert.equal(await missing(), true);
    await friendly('/api/policy/agree', { json: { id: first, under_18: false } });
    assert.equal(await missing(), false);
    assert.doesNotMatch((await friendly('/')).text, /id="policy_reminder"/);

    // A typo keeps what people agreed to. A real change asks again.
    await save({ text: '# Be nice\nNo running!' });
    assert.ok(await id() > first);
    assert.equal(await missing(), false);
    await save({ text: '# Be nice\nNo running or jumping.', ask_again: true });
    assert.equal(await missing(), true);
    await cannotPay(visit);
    const page = (await admin('/admin/policy')).text;
    assert.match(page, /0 of \d+ people with a ticket agreed/);
    assert.equal(page.match(/>Replaced</g).length, 2);

    await save({ text: '' });
    assert.equal(await missing(), false);
    assert.equal((await visit('/api/store/checkout', { method: 'POST' })).status, 200);
});

test('anyone under 18 needs a signed waiver to check in', async () => {
    const admin = await app.visitor({ siteUID: 77, isSuperAdmin: true });
    await admin('/api/admin/policy', { json: { text: 'Be nice', ask_again: true } });
    const { id } = await db.Policy.findOne({ order: [['id', 'DESC']] });
    const child = await db.User.create({ name: 'Child', steamID: '3' });
    const visit = await app.visitor({ siteUID: child.id, steamID: '3' });
    const ticket = await db.GatheringTicket.create({ user_id: child.id, gathering_id: gathering.id, item_id: item.id, checked_in: false });
    const staff = await app.visitor({ siteUID: 78, isStaff: true });
    const state = async () => { const { noPolicy, minor } = JSON.parse((await staff('/admin/checkindata')).text).tickets.find((entry) => entry.id === ticket.id).user; return [noPolicy, minor]; };
    const waiver = (action, who = staff, user_id = child.id) => who('/api/admin/checkin/waiver', { json: { user_id, action } });
    const checkIn = (checked_in = true) => staff('/api/admin/checkin', { json: { tickets: [ticket.id], checked_in } });

    assert.equal((await visit('/api/policy/agree', { json: { id } })).status, 400); // has to say how old
    assert.equal((await visit('/api/policy/agree', { json: { id, under_18: true } })).status, 200);
    assert.deepEqual(await state(), [false, 'waiting']);
    assert.match((await visit('/policy')).text, /Don't forget to bring the signed waiver/);
    assert.match((await visit('/profile')).text, /You are under 18, so bring our waiver,/);
    const { id: file } = await db.WaiverFile.create({ file: 'x', name: 'x.pdf', used_at: new Date() });
    assert.match((await visit('/profile')).text, /You are under 18, so bring our <a href="\/waiver\.pdf" target="_blank">waiver<\/a>,/);
    await db.WaiverFile.destroy({ where: { id: file } });
    assert.match((await checkIn()).text, /needs a signed waiver/);
    assert.equal((await ticket.reload()).checked_in, false);

    assert.equal((await waiver('received', visit)).status, 403);
    assert.equal((await waiver('constructor')).status, 400);
    assert.equal((await waiver('received', staff, 9999)).status, 400);
    await waiver('received');
    assert.deepEqual(await state(), [false, 'received']);
    assert.equal((await db.Waiver.findOne({ where: { user_id: child.id } })).received_by, 78);
    assert.equal((await checkIn()).status, 200);
    await checkIn(false);
    await waiver('undo');
    assert.equal((await checkIn()).status, 400);
    await waiver('adult'); // chose the wrong one
    assert.deepEqual(await state(), [false, null]);
    assert.equal((await checkIn()).status, 200);

    // A signed waiver also counts for someone who never agreed on the site.
    await admin('/api/admin/policy', { json: { text: 'Be nicer', ask_again: true } });
    assert.deepEqual(await state(), [true, null]);
    await waiver('received');
    assert.deepEqual(await state(), [false, null]);
    await admin('/api/admin/policy', { json: { text: '' } });
});

test('staff write down who agreed out loud, and only super admins see who asked', async () => {
    const boss = await app.visitor({ siteUID: 77, isSuperAdmin: true });
    const [asker, other] = [await db.User.create({ name: 'Asker', steamID: '40' }), await db.User.create({ name: 'Other', steamID: '41' })];
    const person = await db.User.create({ name: 'Quiet', steamID: '42' });
    const ticket = await db.GatheringTicket.create({ user_id: person.id, gathering_id: gathering.id, item_id: item.id, checked_in: false });
    const [staff, colleague] = [await app.visitor({ siteUID: asker.id, isStaff: true }), await app.visitor({ siteUID: other.id, isStaff: true, isAdmin: true })];
    const agree = (visit, agreed = true, user_id = person.id) => visit('/api/admin/checkin/agreed', { json: { user_id, agreed } });
    const waiver = (action) => staff('/api/admin/checkin/waiver', { json: { user_id: person.id, action } });
    const state = async () => { const { noPolicy, minor } = JSON.parse((await staff('/admin/checkindata')).text).tickets.find((entry) => entry.id === ticket.id).user; return [noPolicy, minor]; };

    await agree(staff); // there is no policy to agree to
    assert.equal(await db.PolicyWitness.count(), 0);
    await boss('/api/admin/policy', { json: { text: 'Be nice, out loud', ask_again: true } });
    assert.equal((await agree(await app.visitor({ siteUID: person.id }))).status, 403);
    assert.equal((await agree(staff, 'yes')).status, 400);
    assert.equal((await agree(staff, true, 9999)).status, 400);

    // Someone under 18 needs the waiver instead.
    await waiver('minor');
    assert.deepEqual(await state(), [true, 'waiting']);
    assert.match((await agree(staff)).text, /signed waiver/);
    await waiver('adult');

    assert.equal((await agree(staff)).status, 200);
    assert.deepEqual(await state(), [false, null]);
    await agree(colleague); // too late, the first one counts
    await agree(colleague, false); // and only the one who asked can take it back
    assert.deepEqual((await db.PolicyWitness.findAll()).map((row) => row.staff_id), [asker.id]);
    assert.match((await boss('/admin/policy')).text, /Quiet<[^]*?Out loud at check-in, to Asker</);
    for (const page of ['/admin/checkin', '/admin/checkindata']) assert.doesNotMatch((await colleague(page)).text, /Asker|PolicyWitness|out loud at check-in/i);
    assert.equal((await colleague('/admin/policy')).location, '/');

    await agree(staff, false);
    assert.deepEqual([await state(), await db.PolicyWitness.count()], [[true, null], 0]);
    // What they agreed to on the site can't be taken back here.
    const { id } = await db.Policy.findOne({ order: [['id', 'DESC']] });
    await (await app.visitor({ siteUID: person.id }))('/api/policy/agree', { json: { id, under_18: false } });
    await agree(staff);
    await agree(staff, false);
    assert.deepEqual(await state(), [false, null]);
    assert.match((await boss('/admin/policy')).text, /Quiet<[^]*?On the site</);
    await boss('/api/admin/policy', { json: { text: '' } });
});
