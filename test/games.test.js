const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, db } = require('./helpers');
const steam = require('../webapp/lib/steam_games');

let app, staff, admin, gathering;
const people = [];
test.before(async () => {
    app = await startApp();
    gathering = await db.Gathering.create({ name: 'LAN', visible: true, date_start: new Date(), date_stop: new Date() });
    for (let i = 0; i < 8; i++) {
        people.push(await db.User.create({ name: `Person${i}`, steamID: `s${i}` }));
        if (i < 7) await db.GatheringTicket.create({ user_id: people[i].id, gathering_id: gathering.id }); // the last one has none
    }
    staff = await app.visitor({ siteUID: 99, isStaff: true });
    admin = await app.visitor({ siteUID: 98, isStaff: true, isAdmin: true });
});
test.after(() => app.close());

const game = (id, recent = false) => ({ id, name: `Game </script> ${id}`, recent });
const update = async (visit = admin) => { const { status, text } = await visit('/api/games/update', { json: {} }); return { status, ...JSON.parse(text) }; };
const totals = async () => { const { sharing, games } = await steam.popularGames(people.slice(0, 7).map((person) => person.id), true); return [sharing, games.map(({ id, owners, recent }) => [id, owners, recent])]; };

test('staff see how many ticket holders own each game', async (t) => {
    const libraries = { s0: [game(10, true), game(20)], s1: [game(10), game(20)], s2: [game(10)], s3: null, s4: [], s5: [game(30, true)], s6: [game(10, true)], s7: [game(40)] };
    const fetchGames = t.mock.method(steam, 'fetchGames', async (steamID) => libraries[steamID]);
    const store = t.mock.method(steam, 'fetchDetails', async () => new Map([[10, { categories: [1, 2, 48], adult: false, released: new Date('2020-05-01') }], [20, { categories: [1, 27], adult: true }]])); // 30 isn't in the store
    const guest = await app.visitor({ siteUID: people[0].id });
    for (const visit of [guest, staff]) assert.equal((await update(visit)).status, 403);
    assert.doesNotMatch((await staff('/games')).text, /id="games_update"/);
    assert.match((await admin('/games')).text, /id="games_update"/);
    const outsider = await app.visitor({ siteUID: people[7].id });
    for (const visit of [outsider, await app.visitor()]) {
        assert.equal((await visit('/games')).location, '/');
        assert.doesNotMatch((await visit('/')).text, /href="\/games"/);
    }
    assert.match((await guest('/')).text, /href="\/games"/);

    assert.deepEqual([(await update()).left, (await update()).left, (await update()).left], [2, 0, 0]);
    assert.equal(fetchGames.mock.callCount(), 7); // each once, and not the person without a ticket
    assert.deepEqual(await totals(), [6, [[10, 4, 2], [20, 2, 0], [30, 1, 1]]]);
    const { text } = await staff('/games');
    assert.match(text, /6 of 7 share their games, and 1 keep/);
    assert.doesNotMatch(text, /Person\d|games_update"/);

    // How the games are played is only asked once.
    const { games: labelled } = await steam.popularGames([people[0].id, people[5].id], true);
    assert.deepEqual(labelled.map(({ id, labels }) => [id, labels]).sort((a, b) => a[0] - b[0]), [[10, ['single', 'multi', 'coop', 'lan']], [20, ['multi']], [30, []]]);
    assert.deepEqual(store.mock.calls.map((call) => call.arguments[0]), [[10, 20, 30]]);
    // Games from before we kept release dates are asked for again.
    const dates = async () => (await steam.popularGames([people[0].id, people[5].id], true)).games.sort((a, b) => a.id - b.id).map(({ released }) => released?.getUTCFullYear() ?? null);
    assert.deepEqual(await dates(), [2020, null, null]);
    await db.SteamGameRelease.destroy({ where: { game_id: 10 } });
    assert.deepEqual(await dates(), [2020, null, null]);
    assert.deepEqual(store.mock.calls.at(-1).arguments[0], [10]);
    // Ticket holders don't see adult games (20), or those of only one person (30).
    const shown = (page) => JSON.parse(page.match(/const games = (.*);/)[1]).map(({ id }) => id).sort();
    const theirs = (await guest('/games')).text;
    assert.deepEqual([shown(theirs), shown(text)], [[10], [10, 20, 30]]);
    assert.doesNotMatch(theirs, /id="games_update"/);
    await db.SteamGameInfo.destroy({ where: {} });
    const log = t.mock.method(console, 'error', () => {});
    store.mock.mockImplementation(async () => { throw new Error('store is down'); });
    assert.equal((await staff('/games')).status, 200);
    assert.match(log.mock.calls[0].arguments[0], /store is down/);
    log.mock.restore();
    store.mock.mockImplementation(async () => new Map());

    // A day later, someone made theirs private, and Steam fails for someone else, who keeps what we had.
    const old = () => db.SteamLibrary.update({ checked_at: new Date(Date.now() - 25 * 60 * 60 * 1000) }, { where: {} });
    await old();
    libraries.s0 = null;
    fetchGames.mock.mockImplementation(async (steamID) => { if (steamID === 's1') throw new Error('no'); return libraries[steamID]; });
    await update();
    assert.equal((await update()).left, 0);
    const [sharing, games] = await totals();
    assert.deepEqual([sharing, games.sort((a, b) => a[0] - b[0])], [5, [[10, 3, 1], [20, 1, 0], [30, 1, 1]]]);
    assert.equal(await db.OwnedGame.count({ where: { user_id: people[0].id } }), 0);

    // Steam is down.
    t.mock.method(console, 'error', () => {});
    await old();
    fetchGames.mock.mockImplementation(async () => { throw new Error('down'); });
    assert.equal((await update()).status, 502);
    assert.equal((await steam.outdated(people.map((person) => person.id))).length, 8);
});

test('reads what Steam replies, without showing the key when it fails', async (t) => {
    const reply = (body, ok = true, status = 200) => t.mock.method(globalThis, 'fetch', async () => ({ ok, status, json: async () => body }));
    reply({ response: { game_count: 2, games: [{ appid: 730, name: 'CS2', playtime_forever: 9, playtime_2weeks: 3 }, { appid: 5, playtime_forever: 0 }] } });
    assert.deepEqual(await steam.fetchGames('1'), [{ id: 730, name: 'CS2', recent: true }, { id: 5, name: 'Game 5', recent: false }]);
    reply({ response: { game_count: 0 } });
    assert.deepEqual(await steam.fetchGames('1'), []);
    reply({ response: {} }); // private
    assert.equal(await steam.fetchGames('1'), null);
    reply({ response: { store_items: [{ appid: 7, success: 1, categories: { supported_player_categoryids: [2, 9] }, content_descriptorids: [1, 5], release: { steam_release_date: 1500000000, original_release_date: 1000000000 } }, { appid: 8, success: 1, content_descriptorids: [3], release: { steam_release_date: 1500000000 } }, { appid: 9, success: 1 }, { success: 15 }] } });
    assert.deepEqual([...await steam.fetchDetails([7, 8, 9])], [
        [7, { categories: [2, 9], adult: false, released: new Date(1000000000000) }],
        [8, { categories: [], adult: true, released: new Date(1500000000000) }],
        [9, { categories: [], adult: false, released: null }],
    ]);
    reply({}, false, 403);
    await assert.rejects(steam.fetchGames('1'), (error) => /403/.test(error.message) && !/key=/.test(error.message));
});
