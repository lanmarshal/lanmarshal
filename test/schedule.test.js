const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startApp, db } = require('./helpers');

let app, gathering, staff;
test.before(async () => {
    app = await startApp();
    gathering = await db.Gathering.create({ name: 'LAN', visible: true, date_start: new Date(), date_stop: new Date(Date.now() + 86400000) });
    staff = await app.visitor({ siteUID: 1, isStaff: true });
});
test.after(() => app.close());

const values = { title: 'Opening </script>', kind: 'general', location: 'Stage', description: 'Hi', visible: true, date_start: '2027-02-19T19:00:00.000Z', date_stop: '2027-02-19T20:00:00.000Z' };
const save = (visit, changes) => visit('/api/admin/schedule', { json: { ...values, ...changes } });
const seen = async () => JSON.parse((await (await app.visitor())('/api/schedule')).text).items;

test('staff add, change, hide and delete items, and visitors see them in order', async () => {
    assert.equal((await save(staff, {})).status, 200);
    const { items } = JSON.parse((await save(staff, { title: 'Setup', date_start: '2027-02-19T17:00:00Z', date_stop: '' })).text);
    assert.deepEqual(items.map((item) => item.title), ['Setup', 'Opening </script>']);
    assert.deepEqual((await seen()).map((item) => item.title), ['Setup', 'Opening </script>']);
    assert.ok(!('visible' in (await seen())[0]));
    assert.match((await (await app.visitor())('/schedule')).text, /Opening \\u003c\/script>/);

    const [setup, opening] = items;
    await save(staff, { id: opening.id, title: 'Welcome', visible: false });
    assert.deepEqual((await seen()).map((item) => item.title), ['Setup']);
    assert.doesNotMatch((await (await app.visitor())('/schedule')).text, /Welcome/);
    assert.match((await staff('/admin/schedule')).text, /Welcome/);
    await staff(`/api/admin/schedule/${setup.id}/delete`, { json: {} });
    assert.deepEqual(await seen(), []);
});

test('mistakes are refused', async () => {
    const before = await db.ScheduleItem.count();
    for (const bad of [{ title: ' ' }, { title: 5 }, { title: 'x'.repeat(256) }, { kind: 'toString' }, { kind: undefined }, { date_start: '' }, { date_start: '2027-02-19T19:00' }, { date_stop: values.date_start }]) {
        const { status, text } = await save(staff, bad);
        assert.equal(status, 400, JSON.stringify(bad));
        assert.ok(JSON.parse(text).error);
    }
    assert.equal(await db.ScheduleItem.count(), before);
});

test('only staff can change it, and only for their own event', async () => {
    const other = await db.ScheduleItem.create({ ...values, title: 'Elsewhere', approved: true, gathering_id: gathering.id + 1 });
    const guest = await app.visitor({ siteUID: 2 });
    assert.equal((await guest('/admin/schedule')).location, '/');
    assert.equal((await save(guest, {})).status, 403);
    assert.equal((await guest(`/api/admin/schedule/${other.id}/delete`, { json: {} })).status, 403);
    assert.equal((await save(staff, { id: other.id })).status, 404);
    assert.equal((await save(staff, { id: 'x' })).status, 404);
    await staff(`/api/admin/schedule/${other.id}/delete`, { json: {} });
    assert.equal((await other.reload()).title, 'Elsewhere');
    assert.ok((await seen()).every((item) => item.title !== 'Elsewhere'));
});

test('people can suggest items, which show once staff approve them', async () => {
    const [ann, ben] = [await db.User.create({ name: 'Ann' }), await db.User.create({ name: 'Ben' })];
    const [a, b, guest] = [await app.visitor({ siteUID: ann.id }), await app.visitor({ siteUID: ben.id }), await app.visitor()];
    const suggest = (visit, changes) => visit('/api/schedule', { json: { ...values, title: 'Karaoke', ...changes } });
    const view = async (visit) => JSON.parse((await visit('/api/schedule')).text);

    assert.equal((await suggest(guest)).status, 401);
    // Only with a ticket for this event.
    await db.GatheringTicket.create({ user_id: ann.id, gathering_id: gathering.id + 1 });
    assert.equal((await suggest(a)).status, 403);
    const before = (await a('/schedule')).text;
    assert.match(before, /Get a Ticket to Suggest/);
    assert.doesNotMatch(before, /id="schedule_add"/);
    for (const { id: user_id } of [ann, ben]) await db.GatheringTicket.create({ user_id, gathering_id: gathering.id });
    const after = (await a('/schedule')).text;
    assert.match(after, /id="schedule_add"/);
    assert.doesNotMatch(after, /Get a Ticket to Suggest/);
    assert.equal((await suggest(a, { title: '' })).status, 400);
    const [{ id }] = JSON.parse((await suggest(a, { visible: true, approved: true, id: 1 })).text).waiting;
    assert.deepEqual((await view(a)).waiting.map((item) => item.title), ['Karaoke']);
    for (const visit of [a, b, guest]) assert.ok((await view(visit)).items.every((item) => item.id !== id));
    for (const visit of [b, guest]) assert.doesNotMatch((await visit('/schedule')).text, /Karaoke/);
    const page = (await staff('/admin/schedule')).text;
    assert.match(page, /"by":"Ann"/);
    assert.match(page, /Suggestions waiting for approval">1</);
    assert.doesNotMatch((await a('/schedule')).text, /Suggestions waiting for approval/);

    // Editing isn't approving, and others can't approve it or take it back.
    await save(staff, { id, title: 'Karaoke night' });
    assert.equal((await a(`/api/admin/schedule/${id}/approve`, { json: {} })).status, 403);
    await b(`/api/schedule/${id}/delete`, { json: {} });
    assert.equal((await db.ScheduleItem.findByPk(id)).approved, false);
    assert.equal((await staff(`/api/admin/schedule/${id}/approve`, { json: {} })).status, 200);
    assert.ok((await view(guest)).items.some((item) => item.title === 'Karaoke night'));
    assert.deepEqual((await view(a)).waiting, []);
    await a(`/api/schedule/${id}/delete`, { json: {} }); // too late
    assert.ok(await db.ScheduleItem.findByPk(id));

    for (let i = 0; i < 5; i++) assert.equal((await suggest(b)).status, 200);
    assert.match((await suggest(b)).text, /already have 5/);
    const [first] = (await view(b)).waiting;
    assert.equal(JSON.parse((await b(`/api/schedule/${first.id}/delete`, { json: {} })).text).waiting.length, 4);
    assert.equal((await staff(`/api/admin/schedule/${first.id}/approve`, { json: {} })).status, 404);

    await gathering.update({ date_stop: new Date(Date.now() - 1000) });
    assert.equal((await suggest(a)).status, 403);
    assert.doesNotMatch((await a('/schedule')).text, /id="schedule_add"/);
});

test('the page sorts items into days and knows what is on now', () => {
    const page = vm.createContext({});
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../webapp/static/js/schedule.js'), 'utf8'), page);
    const at = (day, hour, minute = 0) => new Date(2027, 1, day, hour, minute).toISOString();
    const late = { date_start: at(19, 22), date_stop: at(20, 2) };
    const open = { date_start: at(20, 9), date_stop: null };
    const days = page.scheduleDays([{ date_start: at(19, 18) }, late, open]);
    assert.deepEqual(Array.from(days, ({ day, items }) => [day, items.length]), [['Friday, February 19', 2], ['Saturday, February 20', 1]]);
    assert.match(page.scheduleEnd(late), /^Sat 2:00\sAM$/);
    assert.equal(page.scheduleEnd(open), '');

    // Where the event starts and ends. Something at exactly those times is part of it, whatever the event's seconds are.
    const [start, stop] = [new Date(2027, 1, 19, 18, 0, 30).toISOString(), at(21, 15)];
    const items = [at(19, 12), at(19, 18), at(20, 9), at(21, 15), at(21, 16)].map((date_start) => ({ date_start }));
    assert.deepEqual(Array.from(page.scheduleWithMarks(items, start, stop), (item) => item.mark || items.indexOf(item)), [0, 'Event Starts', 1, 2, 3, 'Event Ends', 4]);
    assert.deepEqual(items.map((item) => page.scheduleOutside(item, start, stop)), ['before', null, null, null, 'after']);
    assert.equal(page.scheduleWithMarks([], start, stop).length, 0);
    assert.equal(page.scheduleWithMarks(items, null, stop).length, 5);
    const state = (item, ...when) => page.scheduleState(item, new Date(at(...when)));
    assert.deepEqual([state(late, 19, 21), state(late, 20, 1), state(late, 20, 2)], ['later', 'now', 'past']);
    assert.deepEqual([state(open, 20, 9, 29), state(open, 20, 9, 30)], ['now', 'past']);
});
