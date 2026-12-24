const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, db } = require('./helpers');
const { levelOf } = require('../webapp/lib/caffeine');

const HOUR = 60 * 60 * 1000;
let app, gathering, ann, ben, a, b, guest, staff, monster;
test.before(async () => {
    app = await startApp();
    gathering = await db.Gathering.create({ name: 'LAN', visible: true, date_start: new Date(Date.now() - 10 * HOUR), date_stop: new Date(Date.now() + 10 * HOUR) });
    [ann, ben] = [await db.User.create({ name: 'Ann </script>' }), await db.User.create({ name: 'Ben' })];
    [a, b, guest, staff] = [await app.visitor({ siteUID: ann.id }), await app.visitor({ siteUID: ben.id }), await app.visitor(), await app.visitor({ siteUID: 99, isStaff: true })];
    monster = await db.CaffeineDrink.findOne({ where: { name: 'Monster Energy' } });
});
test.after(() => app.close());
test.beforeEach(() => db.CaffeineEntry.destroy({ where: {} }));

const add = (visit, changes) => visit('/api/caffeine', { json: { drink_id: monster.id, oz: 16, quantity: 1, ...changes } });
const view = async (visit = guest) => JSON.parse((await visit('/api/caffeine')).text);
const ticket = (user, gathering_id = gathering.id) => db.GatheringTicket.create({ user_id: user.id, gathering_id });

test('people with a ticket add drinks while the event is on', async () => {
    assert.equal((await add(guest)).status, 401);
    await ticket(ann, gathering.id + 1);
    assert.match((await add(a)).text, /need a ticket/);
    await ticket(ann);
    await ticket(ben);
    assert.equal((await add(a)).status, 200);

    const { date_start, date_stop } = gathering;
    await gathering.update({ date_start: new Date(Date.now() + HOUR) });
    assert.match((await add(b)).text, /hasn't started/);
    assert.equal((await add(staff)).status, 200); // to try it out
    assert.equal((await view()).people[0].hourly, null);
    await gathering.update({ date_start, date_stop: new Date(Date.now() - HOUR) });
    for (const visit of [b, staff]) assert.match((await add(visit)).text, /over/);
    assert.match((await guest('/caffeine')).text, /final standings/);
    await gathering.update({ date_stop });
});

test('adds up caffeine by size, ranks people and lists favorites', async () => {
    await add(a, { oz: 8, quantity: 2 }); // half cans
    await add(b, { quantity: 3 });
    const { people, top } = await view();
    assert.deepEqual(people.map(({ name, mg, drinks, level }) => [name, mg, drinks, level]), [['Ben', 480, 3, 1], ['Ann </script>', 160, 2, 0]]);
    assert.ok(Math.abs(people[0].hourly - 48) < 0.1);
    assert.deepEqual(top, [{ name: 'Monster Energy', count: 5 }]);
    const mine = await view(a);
    assert.deepEqual([mine.me.day, mine.recent], [160, [{ drink_id: monster.id, name: 'Monster Energy', oz: 8 }]]);
    assert.doesNotMatch((await guest('/caffeine')).text, /Ann <\/script>/);
    await add(a, { oz: 236.6 / 29.5735 }); // the same size, typed in mL
    assert.equal((await view(a)).recent.length, 1);
    await db.CaffeineEntry.destroy({ where: { user_id: ann.id } });

    // Old drinks count in the total, but not in the last 24 hours. Other events are kept apart.
    const old = await db.CaffeineEntry.create({ gathering_id: gathering.id, user_id: ben.id, name: 'Old', oz: 8, quantity: 1, mg: 100, createdAt: new Date(Date.now() - 25 * HOUR) });
    await db.CaffeineEntry.create({ gathering_id: gathering.id + 1, user_id: ben.id, name: 'Elsewhere', oz: 8, quantity: 1, mg: 5000 });
    const [first] = (await view()).people;
    assert.deepEqual([first.mg, first.day], [580, 480]);
    assert.ok(old.id);
    assert.deepEqual([399, 400, 800, 1200].map((mg) => levelOf(mg).level), [0, 1, 2, 3]);
});

test('refuses mistakes and too many drinks at once', async () => {
    for (const bad of [{ drink_id: 9999 }, { drink_id: null }, { oz: 0 }, { oz: -5 }, { oz: 65 }, { oz: '16' }, { oz: null }, { quantity: 0 }, { quantity: 4 }, { quantity: 1.5 }]) {
        assert.equal((await add(a, bad)).status, 400, JSON.stringify(bad));
    }
    await add(a, { quantity: 2 });
    assert.match((await add(a, { quantity: 2 })).text, /up to 3 drinks/);
    assert.equal((await add(a)).status, 200);
    assert.equal((await add(a)).status, 400);
    assert.equal((await add(b)).status, 200);
    await db.sequelize.query('UPDATE caffeineEntries SET createdAt = ? WHERE user_id = ?', { replacements: [new Date(Date.now() - 16 * 60 * 1000), ann.id] });
    assert.equal((await add(a)).status, 200);
});

test('people take back their own drinks, and staff can take back any', async () => {
    await add(a);
    await add(b);
    const [bens, anns] = await db.CaffeineEntry.findAll({ order: [['id', 'DESC']] });
    const page = `/caffeine/${ben.id}`;
    assert.match((await b(page)).text, new RegExp(`entry/${bens.id}/delete`));
    assert.doesNotMatch((await a(page)).text, /\/delete/);
    for (const visit of [a, guest]) await visit(`/caffeine/entry/${bens.id}/delete`, { method: 'POST' });
    assert.equal(await db.CaffeineEntry.count(), 2);
    await b(`/caffeine/entry/${bens.id}/delete`, { method: 'POST' });
    await staff(`/caffeine/entry/${anns.id}/delete`, { method: 'POST' });
    assert.equal(await db.CaffeineEntry.count(), 0);
    for (const url of [page, '/caffeine/x', '/caffeine/99999']) assert.equal((await guest(url)).location, '/caffeine', url);
});

test('new drinks are added once, and what staff changed stays', async () => {
    const { BATCHES, KINDS } = require('../webapp/lib/caffeine');
    const all = BATCHES.flat();
    assert.equal(new Set(all.map(({ name }) => name.toLowerCase())).size, all.length);
    for (const { name, kind, mg, oz } of all) assert.ok(name.length <= 100 && KINDS[kind] && mg >= 0 && mg <= 1000 && oz >= 0.5 && oz <= 64, name);
    assert.equal(await db.CaffeineDrink.count(), all.length);

    // As a site was before the second list: with its own Surge, and without a drink that staff deleted.
    const before = (await db.CaffeineDrink.findAll({ raw: true })).map(({ id, ...drink }) => drink);
    await db.CaffeineBatch.destroy({ where: {} });
    await db.CaffeineDrink.destroy({ where: { name: [...BATCHES[1].map(({ name }) => name), 'Bang'] } });
    await db.CaffeineDrink.create({ name: 'SURGE', kind: 'soda', mg: 50, oz: 12, visible: false });
    await db.CaffeineDrink.update({ mg: 69 }, { where: { name: 'Pepsi Zero Sugar' } });
    await db.addDrinks();
    const named = (name) => db.CaffeineDrink.findOne({ where: { name } });
    assert.equal(await db.CaffeineDrink.count(), all.length - 1);
    assert.deepEqual([await named('Bang'), await named('Surge'), (await named('SURGE')).mg, (await named('Pepsi Zero Sugar')).mg, (await named('Josta')).kind], [null, null, 50, 38, 'retro']);
    await db.CaffeineDrink.destroy({ where: { name: 'Josta' } });
    await db.addDrinks();
    assert.equal(await named('Josta'), null);
    await db.CaffeineDrink.destroy({ where: { name: ['SURGE'] } });
    await db.CaffeineDrink.bulkCreate(before.filter(({ name }) => ['Bang', 'Surge', 'Josta'].includes(name)));
});

test('staff manage the drinks and reset people', async () => {
    const save = (visit, changes) => visit('/api/admin/caffeine/drinks', { json: { name: 'Jolt', kind: 'soda', mg: 72, oz: 12, visible: true, ...changes } });
    assert.equal((await a('/admin/caffeine')).location, '/');
    assert.equal((await save(a)).status, 403);
    for (const bad of [{ name: ' ' }, { name: 5 }, { kind: 'toString' }, { mg: -1 }, { mg: '72' }, { mg: null }, { oz: 0 }, { oz: 65 }]) {
        assert.equal((await save(staff, bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal((await save(staff, { id: 9999 })).status, 404);
    await save(staff);
    const jolt = await db.CaffeineDrink.findOne({ where: { name: 'Jolt' } });
    assert.match((await a('/caffeine')).text, /Jolt/);
    await add(a, { drink_id: jolt.id, oz: 12 });

    // The log keeps what was true when it was added.
    await save(staff, { id: jolt.id, mg: 1000, visible: false });
    assert.equal((await add(a, { drink_id: jolt.id })).status, 400);
    await staff(`/api/admin/caffeine/drinks/${jolt.id}/delete`, { json: {} });
    assert.equal((await view()).people[0].mg, 72);

    await add(b);
    assert.equal((await a(`/api/admin/caffeine/people/${ben.id}/reset`, { json: {} })).status, 403);
    await staff(`/api/admin/caffeine/people/${ben.id}/reset`, { json: {} });
    assert.deepEqual((await view()).people.map((person) => person.id), [ann.id]);
});
