const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { startApp, db } = require('./helpers');

const hours = (count) => new Date(Date.now() + count * 3600000);
const jpeg = [0xff, 0xd8, 0xff, 0xe0, 1, 2, 3];
let app, live, old, future, people;

test.before(async () => {
    app = await startApp();
    const make = (name, start, visible) => db.Gathering.create({ name, visible, date_start: hours(start), date_stop: hours(start + 48) });
    old = await make('Old LAN', -9000, false);
    live = await make('This LAN', -1, true);
    future = await make('Secret LAN', 900, false);
    const user = (name) => db.User.create({ name, steamID: name });
    people = { ticket: await user('Ticket'), seat: await user('Seat'), nobody: await user('Nobody'), staff: await user('Staff') };
    await db.GatheringTicket.create({ user_id: people.ticket.id, gathering_id: live.id });
    await db.GatheringTicket.create({ user_id: people.ticket.id, gathering_id: future.id });
    await db.SeatingSeatUsers.create({ user_id: people.seat.id, gathering_id: old.id });
    await db.GatheringStaff.create({ user_id: people.staff.id, gathering_id: live.id });
});
test.after(() => app.close());

const login = (name) => app.visitor({ siteUID: people[name].id, steamID: name, steamHandle: name });
function send(visit, event, bytes = jpeg) {
    const form = new FormData();
    form.append('gathering_id', event.id);
    form.append('photo', new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }), 'photo.jpg');
    form.append('small', new Blob([new Uint8Array(jpeg)], { type: 'image/jpeg' }), '../small.jpg');
    return visit('/api/gallery/photos', { form });
}
const change = (visit, action, ids) => visit(`/api/gallery/${action}`, { json: { ids } });

test('only people who were at an event can add pictures to it', async () => {
    const tries = [['ticket', live, 200], ['ticket', old, 403], ['ticket', future, 403], ['seat', old, 200], ['seat', live, 403], ['nobody', live, 403], ['staff', live, 200], ['staff', old, 200], ['staff', future, 403]];
    for (const [name, event, status] of tries) assert.equal((await send(await login(name), event)).status, status, `${name} ${event.name}`);
    assert.equal((await send(await app.visitor(), live)).status, 401);
    assert.equal((await send(await login('ticket'), live, [60, 104, 116, 109, 108])).status, 400); // not a picture
    await db.GalleryPhoto.destroy({ where: {} });
});

test('pictures are private until staff approve them', async () => {
    const [owner, other, staff, guest] = [await login('ticket'), await login('seat'), await login('staff'), await app.visitor()];
    const photo = JSON.parse((await send(owner, live)).text);
    assert.equal(photo.approved, false);
    const file = `/gallery/photo/${photo.file}.jpg`;
    const seen = async (visit) => [(await visit(file)).status, (await visit(file.replace('.jpg', '_small.jpg'))).status, (await visit(`/gallery/${live.id}`)).text.includes(photo.file)];
    assert.deepEqual(await seen(guest), [404, 404, false]);
    assert.deepEqual(await seen(other), [404, 404, false]);
    assert.deepEqual(await seen(owner), [200, 200, true]);
    assert.deepEqual(await seen(staff), [200, 200, true]);
    assert.match((await staff('/')).text, /waiting for approval">1</);
    assert.doesNotMatch((await owner('/')).text, /waiting for approval">/);

    assert.equal((await change(owner, 'approve', [photo.id])).status, 403);
    assert.equal((await change(guest, 'approve', [photo.id])).status, 401);
    assert.equal((await change(staff, 'approve', [photo.id])).status, 200);
    assert.deepEqual(await seen(guest), [200, 200, true]);

    assert.equal((await change(other, 'delete', [photo.id])).status, 403);
    assert.equal((await change(owner, 'delete', [photo.id])).status, 200);
    assert.deepEqual(await seen(staff), [404, 404, false]);
    assert.ok(!fs.readdirSync('gallery').some((name) => name.startsWith(photo.file)));
});

test('staff can hide an approved picture and show it again', async () => {
    const [owner, staff, guest] = [await login('ticket'), await login('staff'), await app.visitor()];
    const photo = JSON.parse((await send(owner, live)).text);
    const file = `/gallery/photo/${photo.file}.jpg`;
    const statuses = async () => [(await guest(file)).status, (await owner(file)).status, (await staff(file)).status];
    await change(staff, 'approve', [photo.id]);
    assert.equal((await change(owner, 'hide', [photo.id])).status, 403);
    assert.equal((await change(guest, 'hide', [photo.id])).status, 401);
    assert.deepEqual(await statuses(), [200, 200, 200]);

    assert.equal((await change(staff, 'hide', [photo.id])).status, 200);
    assert.deepEqual(await statuses(), [404, 200, 200]);
    assert.ok(!(await guest(`/gallery/${live.id}`)).text.includes(photo.file));
    assert.match((await staff(`/gallery/${live.id}`)).text, /"approved":false,"hidden":true/);
    assert.doesNotMatch((await staff('/')).text, /waiting for approval">/); // hidden pictures aren't waiting

    assert.equal((await change(staff, 'approve', [photo.id])).status, 200);
    assert.deepEqual(await statuses(), [200, 200, 200]);
    await change(staff, 'delete', [photo.id]);
});

test('pictures from staff show right away', async () => {
    const photo = JSON.parse((await send(await login('staff'), live)).text);
    assert.equal((await (await app.visitor())(`/gallery/photo/${photo.file}.jpg`)).status, 200);
});

test('events that are still being planned have no gallery', async () => {
    const visit = await login('ticket');
    assert.doesNotMatch((await visit('/gallery')).text, /Secret LAN/);
    assert.equal((await visit(`/gallery/${future.id}`)).location, '/gallery');
    for (const name of ['..%2Fdatabase.sqlite', 'x.jpg']) assert.equal((await visit(`/gallery/photo/${name}`)).status, 404);
});
