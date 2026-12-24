const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, db } = require('./helpers');
const settings = require('../webapp/lib/settings');
const { FEATURES } = require('../webapp/lib/features');
const { findIdeas } = require('../webapp/lib/announcement_ideas');

const HOUR = 3600000;
const ON = Object.fromEntries(Object.keys(FEATURES).map((name) => [name, 'yes']));
let app, event, boss, fan, admin, visitor, guest, cup, item;
test.before(async () => {
    app = await startApp();
    event = await db.Gathering.create({ name: 'LAN', visible: true, date_start: new Date(Date.now() - HOUR), date_stop: new Date(Date.now() + 24 * HOUR) });
    boss = await db.User.create({ name: 'Boss', steamID: '1', superAdmin: true });
    fan = await db.User.create({ name: 'Fan', steamID: '2' });
    cup = await db.Tournament.create({ gathering_id: event.id, name: 'Quake Cup', kind: 'single', team_size: 1, visible: true, signups_open: true, started: false, date_start: new Date(Date.now() + HOUR) });
    admin = await app.visitor({ siteUID: boss.id, steamID: '1', steamHandle: 'Boss' });
    visitor = await app.visitor({ siteUID: fan.id, steamID: '2', steamHandle: 'Fan' });
    guest = await app.visitor();
});
test.after(() => app.close());

const switchTo = (values, who = admin) => who('/api/admin/settings/features', { json: values });
const post = async (path, json, who = admin) => { const { status, text } = await who(`/api/admin/users/ticket${path}`, { json }); return { status, ...JSON.parse(text) }; };
const PAGES = {
    store: ['/store', '/STORE/', '/admin/store'],
    tournaments: ['/tournaments', '/tournaments/past', '/admin/tournaments'],
    caffeine: ['/caffeine', '/admin/caffeine'],
    sponsors: ['/sponsors', '/admin/sponsors'],
};

test('everything is on at first', async () => {
    for (const page of Object.values(PAGES).flat()) assert.equal((await admin(page)).status, 200, page);
    const { text } = await visitor('/');
    for (const link of ['/store', '/tournaments', '/caffeine', '/sponsors']) assert.ok(text.includes(`href="${link}"`), link);
});

test('only super admins switch parts off, and only as JSON', async () => {
    for (const who of [guest, visitor, await app.visitor({ siteUID: fan.id, steamID: '2', isAdmin: true })]) {
        await switchTo({}, who);
        assert.deepEqual(settings.current().features_off, []);
    }
    await admin('/api/admin/settings/features', { form: new URLSearchParams({}) });
    assert.deepEqual(settings.current().features_off, []);
});

test('each one closes its own pages and links, and comes back as it was', async () => {
    for (const [name, pages] of Object.entries(PAGES)) {
        assert.equal((await switchTo({ ...ON, [name]: undefined })).status, 200);
        assert.deepEqual(settings.current().features_off, [name]);
        for (const page of pages) assert.equal((await admin(page)).location, '/', page);
        for (const page of Object.entries(PAGES).filter(([other]) => other !== name).flatMap(([, others]) => others)) assert.equal((await admin(page)).status, 200, page);
        for (const page of ['/', '/profile', '/schedule', '/seating', '/admin/users', '/admin/settings', '/screen']) {
            const { status, text } = await admin(page);
            assert.equal(status, 200, page);
            assert.ok(!text.includes(`href="/${name}`) && !text.includes(`href="/admin/${name}`), `${page} without ${name}`);
        }
    }
    await switchTo(ON);
    assert.equal((await visitor(`/tournaments/${cup.id}`)).status, 200);
});

test('requests get an error, and nothing about it shows elsewhere', async () => {
    const has = async () => [/Quake Cup/.test((await guest('/schedule')).text), /Quake Cup/.test((await guest('/screen')).text)];
    assert.deepEqual(await has(), [true, true]);
    const ideas = async () => JSON.stringify(await findIdeas(event.id));
    assert.match(await ideas(), /Meet Our Sponsors/);
    assert.match(await ideas(), /Quake Cup/);
    await switchTo({});
    for (const path of ['/api/sponsorsdata', '/api/caffeine', `/api/tournaments/${cup.id}`]) {
        const { status, text } = await visitor(path);
        assert.deepEqual([status, JSON.parse(text)], [404, { error: 'This part of the site is switched off' }]);
    }
    assert.deepEqual(await has(), [false, false]);
    assert.doesNotMatch(await ideas(), /\/store|\/sponsors|\/tournaments|Quake Cup/);
    await switchTo(ON);
});

test('receipts and refunds stay when the store is off', async () => {
    await switchTo({ ...ON, store: undefined });
    const order = await db.StoreOrder.create({ user_id: fan.id, gathering_id: event.id, paid: false, payment_type: 'paypal', total: 5 });
    assert.doesNotMatch((await admin('/')).text, /\/admin\/sales/);
    await order.update({ paid: true });
    assert.match((await admin('/')).text, /\/admin\/sales/);
    assert.equal((await admin('/admin/sales')).status, 200);
    assert.equal((await visitor(`/store/receipt/${order.id}`)).status, 200);
    assert.match((await visitor('/profile')).text, new RegExp(`/store/receipt/${order.id}`));
    await order.destroy();
    await switchTo(ON);
});

test('saving the other settings leaves this alone', async () => {
    await switchTo({ ...ON, caffeine: undefined });
    const { features_off, ...others } = settings.current();
    await settings.save({ ...others, contact_email: 'help@example.test' });
    assert.deepEqual(settings.current().features_off, ['caffeine']);
    await switchTo(ON);
});

test('with the store on, a given ticket is one less to sell', async () => {
    item = await db.StoreItem.create({ gathering_id: event.id, name: 'Seat', is_seat: true, visible: true, base_price: 10, quantity_start: 1, quantity_left: 1, sale_start: new Date(0), sale_end: new Date(Date.now() + HOUR) });
    const other = await db.StoreItem.create({ gathering_id: event.id, name: 'Shirt', is_seat: false, quantity_left: 5 });
    for (const who of [visitor, await app.visitor({ siteUID: fan.id, steamID: '2', isStaff: true })]) assert.equal((await post('', { user_id: fan.id, item_id: item.id }, who)).status, 403);
    assert.equal((await post('', { user_id: fan.id, item_id: other.id })).status, 400);
    assert.equal((await post('', { user_id: 999, item_id: item.id })).status, 404);
    assert.equal((await admin('/api/admin/users/ticket', { form: new URLSearchParams({ user_id: fan.id, item_id: item.id }) })).status, 400);

    const { status, people } = await post('', { user_id: fan.id, item_id: item.id });
    const [ticket] = people.find((person) => person.id === fan.id).tickets;
    assert.deepEqual([status, ticket.given, ticket.by, (await item.reload()).quantity_left], [200, true, 'Boss', 0]);
    const { error, ...full } = await post('', { user_id: fan.id, item_id: item.id });
    assert.equal(full.status, 409);
    assert.match(error, /None of these are left/);

    const room = await db.SeatingRoom.create({ gathering_id: event.id, name: 'Hall', ticket_item_id: item.id });
    await db.SeatingSeatUsers.create({ gathering_id: event.id, room_id: room.id, x: 1, y: 1, ticket_id: ticket.id, user_id: fan.id });
    assert.equal((await post('/back', { ticket_id: ticket.id })).status, 200);
    assert.deepEqual([await db.GatheringTicket.count(), await db.SeatingSeatUsers.count(), await db.GivenTicket.count(), (await item.reload()).quantity_left], [0, 0, 0, 1]);
    assert.equal((await post('/back', { ticket_id: ticket.id })).status, 404);
});

test('a bought ticket can only go with a refund', async () => {
    const bought = await db.GatheringTicket.create({ user_id: fan.id, gathering_id: event.id, item_id: item.id });
    const { status, error } = await post('/back', { ticket_id: bought.id });
    assert.equal(status, 400);
    assert.match(error, /refund/);
    assert.equal(await db.GatheringTicket.count(), 1);
    await bought.destroy();
});

test('with the store off there is always one kind of ticket, without a limit', async () => {
    await item.destroy();
    await switchTo({ ...ON, store: undefined });
    await Promise.all([admin('/admin/users'), admin('/admin/users'), admin('/admin/users')]);
    const types = await db.StoreItem.findAll({ where: { is_seat: true } });
    assert.deepEqual(types.map(({ name, visible, gathering_id }) => [name, visible, gathering_id]), [['Ticket', false, event.id]]);
    for (const user of [fan, boss]) assert.equal((await post('', { user_id: user.id, item_id: types[0].id })).status, 200);
    const { id } = await db.GatheringTicket.findOne({ where: { user_id: fan.id } });
    await switchTo(ON); // taking it back doesn't add one to sell that never was there
    assert.equal((await post('/back', { ticket_id: id })).status, 200);
    assert.equal((await types[0].reload()).quantity_left, 0);
});

test('a tournament keeps its sponsor while sponsors are off', async () => {
    const sponsor = await db.Sponsors.create({ company: 'Kind Company' });
    await db.TournamentSponsor.create({ tournament_id: cup.id, sponsor_id: sponsor.id });
    await switchTo({ ...ON, sponsors: undefined });
    assert.doesNotMatch((await visitor(`/tournaments/${cup.id}`)).text, /Kind Company/);
    const { status } = await admin('/api/admin/tournaments', { json: { id: cup.id, name: 'Quake Cup', kind: 'single', team_size: 1, visible: true, signups_open: true, date_start: new Date(Date.now() + HOUR).toISOString() } });
    assert.equal(status, 200);
    assert.equal(await db.TournamentSponsor.count({ where: { sponsor_id: sponsor.id } }), 1);
    await switchTo(ON);
});
