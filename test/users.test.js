const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, db } = require('./helpers');
const { answer } = require('../webapp/lib/discord_signup');

const STEAM = (n) => `7656119800000000${n}`;
let app, live, boss, player, helper, visit;
test.before(async () => {
    app = await startApp();
    const dates = { date_start: new Date(), date_stop: new Date(Date.now() + 86400000) };
    live = await db.Gathering.create({ name: 'LAN', visible: true, ...dates });
    const old = await db.Gathering.create({ name: 'Old LAN', visible: false, ...dates });
    boss = await db.User.create({ name: 'Boss', steamID: STEAM(1), superAdmin: true });
    player = await db.User.create({ name: 'Player </script>', steamID: STEAM(2) });
    helper = await db.User.create({ name: 'Helper', steamID: STEAM(3) });
    await db.GatheringAdmin.create({ user_id: helper.id, gathering_id: live.id });
    await db.DiscordLink.create({ user_id: player.id, discord_id: '100000000000000001', name: 'gamer', may_move: true });
    const ticket = await db.GatheringTicket.create({ user_id: player.id, gathering_id: live.id, checked_in: true });
    await db.GatheringTicket.create({ user_id: player.id, gathering_id: old.id });
    const room = await db.SeatingRoom.create({ gathering_id: live.id, name: 'Main Hall' });
    await db.SeatingSeatUsers.create({ gathering_id: live.id, room_id: room.id, x: 3, y: 4, ticket_id: ticket.id, user_id: player.id });
    const order = await db.StoreOrder.create({ user_id: player.id, gathering_id: live.id, paid: true, total: 60.1, payer_email: 'private@example.test' });
    await db.StoreOrder.create({ user_id: player.id, gathering_id: live.id, paid: false, total: 999 });
    await db.StoreRefund.create({ order_id: order.id, paypal_id: 'R', status: 'completed', cents: 1000 });
    visit = await app.visitor({ siteUID: boss.id, steamID: boss.steamID });
});
test.after(() => app.close());
const post = async (path, json, who = visit) => { const { status, text } = await who(`/api/admin/users${path}`, { json }); return { status, ...JSON.parse(text) }; };

test('admins see everyone with their Discord, tickets and orders', async () => {
    const { text } = await visit('/admin/users');
    const { people, bans } = JSON.parse(text.match(/manageUsers\((.*)\)\);<\/script>/)[1]);
    const { since, ...about } = people.find((person) => person.id === player.id);
    assert.deepEqual(about, {
        id: player.id, name: 'Player </script>', avatar: null, steam_id: STEAM(2), role: null, discord: { name: 'gamer', may_move: true },
        tickets: [{ id: about.tickets[0].id, given: false, by: null, due: false, checked_in: true, seat: 'Main Hall, 3 x 4' }], events: 2, orders: 1, cents: 5010, tournaments: [],
    });
    assert.deepEqual([people.length, people[0].role, people[2].role, people[2].discord, bans], [3, 'Super Admin', 'Admin', null, []]);
    assert.doesNotMatch(text, /private@example/);

    for (const who of [await app.visitor(), await app.visitor({ siteUID: player.id, isStaff: true })]) {
        assert.equal((await who('/admin/users')).location, '/');
        for (const path of ['/ban', '/unban']) assert.equal((await post(path, { steam_id: STEAM(2) }, who)).status, 403);
    }
    assert.equal(await db.SteamBan.count(), 0);
});

test('a ban logs someone out right away, until it is lifted', async () => {
    const session = { siteUID: player.id, steamID: player.steamID };
    const theirs = await app.visitor(session);
    const other = await app.visitor(session);
    assert.equal((await theirs('/profile')).status, 200);
    const { status, bans } = await post('/ban', { user_id: player.id, reason: 'Cheating <b>' });
    assert.deepEqual([status, bans[0].steam_id, bans[0].by], [200, STEAM(2), 'Boss']);

    const page = await theirs('/profile');
    assert.equal(page.status, 403);
    assert.match(page.text, /banned[^]*Cheating &lt;b&gt;/);
    assert.equal((await theirs('/profile')).location, '/'); // a visitor from now on
    assert.equal((await theirs('/')).status, 200);
    const refused = await other('/api/tournaments', { json: {} });
    assert.deepEqual([refused.status, JSON.parse(refused.text).error], [403, 'Your account is banned from this site']);
    assert.equal((await (await app.visitor(session))('/')).status, 403); // logging in again

    const click = { type: 3, member: { user: { id: '100000000000000001' } }, data: { custom_id: 'create' } };
    assert.match((await answer(click, { visible: true })).data.content, /banned/);

    assert.deepEqual((await post('/unban', { steam_id: STEAM(2) })).bans, []);
    assert.equal((await (await app.visitor(session))('/profile')).status, 200);
});

test('admins of the event can use it, but not against each other', async () => {
    const other = await db.User.create({ name: 'Other', steamID: STEAM(4) });
    await db.GatheringAdmin.create({ user_id: other.id, gathering_id: live.id });
    const admin = await app.visitor({ siteUID: helper.id, steamID: helper.steamID, steamHandle: 'Helper' });
    assert.match((await admin('/admin/users')).text, /href="\/admin\/users"/);
    assert.match((await post('/ban', { user_id: other.id }, admin)).error, /Only a super admin/);
    assert.match((await post('/ban', { user_id: helper.id }, admin)).error, /yourself/);
    assert.match((await post('/ban', { user_id: boss.id }, admin)).error, /Super admins/);
    assert.equal((await post('/ban', { user_id: player.id }, admin)).bans[0].by, 'Helper');
    assert.deepEqual((await post('/unban', { steam_id: STEAM(2) }, admin)).bans, []);
    assert.equal((await post('/ban', { user_id: other.id })).status, 200);
    await post('/unban', { steam_id: STEAM(4) });
});

test('any Steam ID can be banned, but no super admin', async () => {
    for (const steam_id of ['', '123', 'https://steamcommunity.com/id/someone', { a: 1 }, `${STEAM(9)}9`]) assert.equal((await post('/ban', { steam_id })).status, 400, String(steam_id));
    assert.equal((await post('/ban', { user_id: 9999 })).status, 400);
    assert.equal((await post('/ban', { steam_id: STEAM(9), reason: 'x'.repeat(201) })).status, 400);
    for (const values of [{ user_id: boss.id }, { steam_id: STEAM(1) }]) assert.match((await post('/ban', values)).error, /yourself/);
    await post('/ban', { steam_id: `https://steamcommunity.com/profiles/${STEAM(9)}/` });
    const { bans } = await post('/ban', { steam_id: STEAM(9), reason: 'Again' });
    assert.deepEqual(bans.map(({ steam_id, reason }) => [steam_id, reason]), [[STEAM(9), 'Again']]); // once
    const user = await db.User.create({ name: 'New', steamID: STEAM(9) });
    assert.equal((await (await app.visitor({ siteUID: user.id }))('/')).status, 403);
});
