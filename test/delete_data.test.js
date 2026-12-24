const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, db } = require('./helpers');
const { TABLES, LIST, deletePerson, redoDeletions, blockers, daysLeft } = require('../webapp/lib/delete_data');
const { outdated } = require('../webapp/lib/steam_games');

const HOUR = 3600000;
let app, nora, mate, boss, admin, visitor, past, coming;
const write = (file) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'picture'); };
const errorOf = ({ text }) => JSON.parse(text).error;

// Someone with something in every part of the site.
async function makePerson(name, steamID) {
    const user = await db.User.create({ name, steamID, steamAvatar: `https://example.test/${steamID}.jpg` });
    const own = { user_id: user.id, gathering_id: past.id };
    const key = `${steamID}-pic`;
    for (const file of [key, `computers/${key}`, `screenshots/${key}`]) for (const end of ['.jpg', '_small.jpg']) write(`gallery/${file}${end}`);
    write(`waivers/signed/${key}.jpg`);
    await db.StoreOrder.create({ ...own, paid: true, payment_type: 'paypal', total: 40, api_token: `PAY${steamID}`, payer_first_name: 'Real', payer_last_name: `Name${steamID}`, payer_email: `${steamID}@example.test`, payer_address: '1 Street', payer_ip: '203.0.113.9' });
    const ticket = await db.GatheringTicket.create(own);
    await db.SeatingSeatUsers.create({ ...own, room_id: 1, x: 1, y: 1, ticket_id: ticket.id, user_steamid: steamID, user_handle: name, user_avatar: user.steamAvatar });
    for (const [kind, team_size, team] of [['contest', 1, name], ['single', 2, `Team ${name}`]]) {
        const tournament = await db.Tournament.create({ gathering_id: past.id, name: kind, kind, team_size, visible: true, started: true, date_start: new Date() });
        const { id: team_id } = await db.TournamentTeam.create({ tournament_id: tournament.id, name: team, captain_id: user.id });
        await db.TournamentPlayer.create({ tournament_id: tournament.id, team_id, user_id: user.id });
        if (team_size === 1) await db.TournamentTry.create({ tournament_id: tournament.id, team_id, value: 0, title: `By ${name}`, status: 'counted', file: key, entered_by: user.id });
    }
    await db.Waiver.create({ ...own, under_18: true, received_at: new Date() });
    await db.WaiverPhoto.create({ ...own, file: key });
    await db.GalleryPhoto.create({ ...own, file: key, approved: true });
    const photos = JSON.stringify([{ file: key, hidden: false }]);
    await db.Computer.create({ user_id: user.id, specs: JSON.stringify({ name: 'Rig' }), photos, shared: true, retired: false, hidden: false });
    await db.ComputerBrought.create({ ...own, computer_id: 1, specs: JSON.stringify({ name: 'Rig' }), photos });
    await db.DiscordLink.create({ user_id: user.id, discord_id: `d${steamID}`, name });
    await db.DiscordRoleMember.create({ role_id: '1', discord_id: `d${steamID}` });
    await db.CaffeineEntry.create({ ...own, name: 'Cola', oz: 12, quantity: 1, mg: 34 });
    await db.OwnedGame.create({ user_id: user.id, game_id: 1 });
    await db.GatheringStaff.create(own);
    await db.ScheduleItem.create({ gathering_id: past.id, title: `Idea of ${name}`, approved: false, created_by: user.id });
    await db.Sponsors.create({ company: 'X', assigned_to: user.id, assigned_handle: name });
    return user;
}
// Everything in the database as text, without the names that are kept on purpose.
async function everything() {
    const all = [];
    for (const [name, model] of Object.entries(db)) if (typeof model?.getAttributes === 'function' && name !== 'DeletedUser') all.push(...(await model.findAll()).map((row) => JSON.stringify(row)));
    return all.join('\n');
}

test.before(async () => {
    app = await startApp();
    past = await db.Gathering.create({ name: 'Old LAN', visible: true, date_start: new Date(Date.now() - 2 * HOUR), date_stop: new Date(Date.now() - HOUR) });
    coming = await db.Gathering.create({ name: 'Next LAN', visible: true, date_start: new Date(Date.now() + HOUR), date_stop: new Date(Date.now() + 2 * HOUR) });
    nora = await makePerson('Nora Nighthawk', '111222333');
    mate = await makePerson('Other Person', '444555666');
    boss = await db.User.create({ name: 'Boss', steamID: '777', superAdmin: true });
    visitor = await app.visitor({ siteUID: nora.id, steamID: nora.steamID, steamHandle: nora.name });
    admin = await app.visitor({ siteUID: boss.id, steamID: boss.steamID });
});
test.after(() => app.close());

test('every table about people is listed, and only once', () => {
    const listed = Object.values(TABLES).flat();
    assert.equal(new Set(listed).size, listed.length);
    const personal = /^(user_id|user_steamid|steam_?id|discord_id|captain_id|staff_id|added_by_user|assigned_to|assigned_handle|payer_.*|.*_by)$/i;
    for (const [name, model] of Object.entries(db)) {
        if (typeof model?.getAttributes !== 'function') continue;
        const column = Object.keys(model.getAttributes()).find((key) => personal.test(key));
        assert.ok(!column || listed.includes(name), `${name} has ${column}. Decide in lib/delete_data.js what happens with it when someone is deleted`);
    }
    for (const name of listed) assert.ok(db[name], name);
});

test('what is coming up has to be settled first', async () => {
    const ticket = await db.GatheringTicket.create({ user_id: nora.id, gathering_id: coming.id });
    assert.match((await visitor('/profile')).text, /There is a ticket for Next LAN/);
    let answer = await visitor('/api/profile/delete', { json: { sure: 'yes' } });
    assert.equal(answer.status, 409);
    assert.match(errorOf(answer), /ticket for Next LAN/);
    await ticket.destroy();

    const order = await db.StoreOrder.findOne({ where: { user_id: nora.id } });
    const refund = await db.StoreRefund.create({ order_id: order.id, paypal_id: 'R1', status: 'pending', cents: 100 });
    assert.match((await blockers(nora))[0], /refund/);
    await refund.update({ status: 'completed' });

    const cup = await db.Tournament.create({ gathering_id: coming.id, name: 'Cup', kind: 'single', team_size: 1, visible: true, started: false, date_start: new Date() });
    const player = await db.TournamentPlayer.create({ tournament_id: cup.id, team_id: 99, user_id: nora.id });
    assert.match((await blockers(nora))[0], /sign-up for Cup/);
    await cup.update({ visible: false });
    assert.match((await blockers(nora))[0], /sign-up for a hidden tournament/);
    await player.destroy();

    assert.match((await blockers(boss))[0], /only super admin/);
    assert.deepEqual(await blockers(nora), []);
    assert.equal(await db.DeletionRequest.count(), 0);
});

test('someone can ask, change their mind, and be refused with a reason', async () => {
    const guest = await app.visitor();
    assert.equal((await guest('/api/profile/delete', { json: { sure: 'yes' } })).status, 401);
    assert.equal((await visitor('/api/profile/delete', { form: new URLSearchParams({ sure: 'yes' }) })).status, 400); // a form on another site
    await visitor('/api/profile/delete', { json: {} });
    assert.equal(await db.DeletionRequest.count(), 0);
    for (let i = 0; i < 2; i++) assert.equal((await visitor('/api/profile/delete', { json: { sure: 'yes' } })).status, 200);
    assert.equal(await db.DeletionRequest.count(), 1);
    assert.match((await visitor('/profile')).text, /You asked us to delete/);
    await visitor('/api/profile/delete/cancel', { json: {} });
    assert.equal((await db.DeletionRequest.findOne()).state, 'cancelled');

    await visitor('/api/profile/delete', { json: { sure: 'yes' } });
    const { id } = await db.DeletionRequest.findOne({ where: { state: 'waiting' } });
    assert.equal((await visitor(`/admin/data/${id}`)).status, 302);
    assert.equal((await visitor(`/api/admin/data/${id}/approve`, { json: { sure: 'yes' } })).status, 403);
    assert.equal((await admin(`/api/admin/data/${id}/refuse`, { json: { reason: ' ' } })).status, 400);
    assert.equal((await admin(`/api/admin/data/${id}/refuse`, { json: { reason: 'Return the trophy first' } })).status, 200);
    assert.match((await visitor('/profile')).text, /Return the trophy first/);
    assert.equal((await admin(`/api/admin/data/${id}/approve`, { json: { sure: 'yes' } })).status, 409);
});

test('nobody decides about their own request', async () => {
    const second = await db.User.create({ name: 'Second boss', steamID: '778', superAdmin: true });
    await admin('/api/profile/delete', { json: { sure: 'yes' } });
    const { id } = await db.DeletionRequest.findOne({ where: { user_id: boss.id } });
    assert.equal((await admin(`/api/admin/data/${id}/approve`, { json: { sure: 'yes' } })).status, 403);
    assert.match((await admin(`/admin/data/${id}`)).text, /another super admin has to decide/);
    await admin('/api/profile/delete/cancel', { json: {} });
    await second.destroy();
});

test('the days count down', () => {
    const now = Date.now();
    const asked = (days) => ({ createdAt: new Date(now - days * 24 * HOUR) });
    assert.deepEqual([0, 29, 30, 31].map((days) => daysLeft(asked(days), now) + 0), [30, 1, 0, -1]);
});

test('approving deletes everything that says who it was, and nothing of anyone else', async () => {
    await visitor('/api/profile/delete', { json: { sure: 'yes' } });
    const { id } = await db.DeletionRequest.findOne({ where: { state: 'waiting' } });
    const list = (await admin('/admin/data')).text;
    assert.match(list, /30 days left/);
    assert.match(list, /title="Waiting for a decision">1</);
    const page = (await admin(`/admin/data/${id}`)).text;
    for (const part of ['1 game on Steam', '1 computer, with pictures', '1 gallery picture', '1 screenshot of scores', '1 waiver and 1 photo of a signed waiver, with the name', 'Nora Nighthawk, paid as Real Name111222333']) assert.ok(page.includes(part), part);
    await admin(`/api/admin/data/${id}/approve`, { json: {} }); // without the box
    assert.equal(await db.DeletedUser.count(), 0);
    assert.equal((await admin(`/api/admin/data/${id}/approve`, { json: { sure: 'yes' } })).status, 200);

    const left = await everything();
    // "-pic" is the photo of the signed waiver, which stays.
    assert.doesNotMatch(left.replaceAll('111222333-pic', '').replaceAll('PAY111222333', ''), /Nora|Nighthawk|111222333/);
    for (const part of ['Other Person', '444555666@example.test', 'By Other Person', 'd444555666', 'Idea of Other Person']) assert.ok(left.includes(part), part);
    const files = fs.readdirSync('gallery', { recursive: true }).map(String);
    assert.equal(files.filter((file) => file.includes('111222333')).length, 0);
    assert.equal(files.filter((file) => file.includes('444555666')).length, 6);
    assert.ok(fs.existsSync('waivers/signed/111222333-pic.jpg'));
    const order = await db.StoreOrder.findOne({ where: { user_id: nora.id } });
    assert.deepEqual([order.total, order.api_token, order.paid, order.payer_address], [40, 'PAY111222333', true, null]);
    assert.equal(await db.TournamentPlayer.count({ where: { user_id: nora.id } }), 2);
    assert.equal(await db.Waiver.count({ where: { user_id: nora.id } }), 1);
    assert.equal((await db.DeletionRequest.findByPk(id)).state, 'done');
});

test('after that they are logged out, and only super admins still see the name on the waiver', async () => {
    assert.equal((await visitor('/profile')).status, 302);
    assert.match((await visitor('/')).text, /Login via Steam/);
    await db.sequelize.query('UPDATE gatherings SET createdAt = ? WHERE id = ?', { replacements: [new Date(Date.now() + HOUR).toISOString(), past.id] });
    assert.match((await admin('/admin/waiver')).text, /Nora Nighthawk, paid as Real Name111222333 \(deleted\)/);
    const checkin = (await admin('/admin/checkin')).text;
    assert.ok(checkin.includes('Deleted user') && !checkin.includes('Nora'));
    assert.doesNotMatch((await admin('/admin/users')).text, /Deleted user/);
    const { people } = JSON.parse((await admin('/api/seating/people?search=deleted')).text);
    assert.deepEqual(people, []);
    assert.deepEqual((await outdated([nora.id, mate.id])).map((user) => user.id), [mate.id]); // Steam isn't asked for their games
});

test('a restored backup does not bring them back', async () => {
    const saved = fs.readFileSync(LIST, 'utf8');
    assert.doesNotMatch(saved, /Nora|111222333/);
    assert.equal(await redoDeletions(), 0);
    // As it would be in a backup from before.
    const restore = async () => {
        await db.DeletedUser.destroy({ where: {} });
        await db.User.update({ name: 'Nora Nighthawk', steamID: '111222333' }, { where: { id: nora.id } });
        await db.CaffeineEntry.create({ user_id: nora.id, gathering_id: past.id, name: 'Cola', oz: 12, quantity: 1, mg: 34 });
    };
    await restore();
    assert.equal(await redoDeletions(), 1);
    const again = await db.User.findByPk(nora.id);
    assert.deepEqual([again.name, again.steamID], ['Deleted user', null]);
    assert.equal(await db.CaffeineEntry.count({ where: { user_id: nora.id } }), 0);
    assert.equal(+(await db.DeletedUser.findOne()).createdAt, +new Date(JSON.parse(saved)[0].at));

    // Someone else who got the same number in the meantime is left alone.
    await restore();
    await db.sequelize.query('UPDATE users SET createdAt = ? WHERE id = ?', { replacements: ['2020-01-01 00:00:00.000 +00:00', nora.id] });
    assert.equal(await redoDeletions(), 0);
    assert.equal((await db.User.findByPk(nora.id)).name, 'Nora Nighthawk');
});

test('the list is made again from the database when it is gone', async () => {
    fs.rmSync(LIST);
    await deletePerson(await db.User.findByPk(mate.id));
    assert.equal(await redoDeletions(), 0);
    assert.deepEqual(JSON.parse(fs.readFileSync(LIST, 'utf8')).map((entry) => entry.user_id), [mate.id]);
});
