const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startApp, db } = require('./helpers');

const day = 86400000;
const from = (days) => ({ date_start: new Date(Date.now() + days * day), date_stop: new Date(Date.now() + (days + 2) * day) });
let app, me, friend, live, past, other, visits;

test.before(async () => {
    app = await startApp();
    me = await db.User.create({ name: 'Me', steamID: '1' });
    friend = await db.User.create({ name: 'Friend', steamID: '2' });
    past = await db.Gathering.create({ name: 'Last LAN', visible: true, ...from(-100) });
    other = await db.Gathering.create({ name: 'Not Mine', visible: true, ...from(-50) });
    live = await db.Gathering.create({ name: 'Next LAN', visible: true, ...from(5) });
    for (const event of [past, live]) await db.GatheringTicket.create({ user_id: me.id, gathering_id: event.id, checked_in: true });
    await db.SeatingSeatUsers.create({ gathering_id: live.id, room_id: 1, x: 1, y: 1, ticket_id: 1, user_id: me.id });
    const login = (user, more) => app.visitor({ siteUID: user.id, steamID: user.steamID, ...more });
    visits = { me: await login(me), friend: await login(friend), staff: await login(friend, { isStaff: true }), guest: await app.visitor() };
});
test.after(() => app.close());
test.beforeEach(async () => {
    await db.Computer.destroy({ where: {} });
    await db.ComputerBrought.destroy({ where: {} });
    await live.update(from(5));
});

const parse = ({ status, text }) => ({ status, ...JSON.parse(text) });
const post = async (url, json = {}, who = 'me') => parse(await visits[who](`/api/computers${url}`, { json }));
const add = async (values) => post('', { name: 'Beast', ...values });
const jpeg = (text) => new Blob([Buffer.from([0xff, 0xd8, 0xff]), text], { type: 'image/jpeg' });
async function upload(place, text, who = 'me') {
    const form = new FormData();
    form.append('photo', jpeg(text), 'a.jpg');
    form.append('small', jpeg(`small ${text}`), 'b.jpg');
    return parse(await visits[who](`/api/computers/${place}/photos`, { form }));
}
const files = () => fs.readdirSync(path.resolve('gallery', 'computers')).length;
const card = async (who) => parse(await visits[who](`/api/seating/people/${me.id}`));
const photo = async (who, file) => (await visits[who](`/computers/photo/${file}.jpg`)).status;

test('people keep several computers, and only change their own', async () => {
    const { id, computers } = await add({ cpu: ' Ryzen ', from: 2019, to: null, extra: 'x' });
    assert.deepEqual([computers[0].specs.cpu, computers[0].specs.from, computers[0].shared, computers[0].specs.extra], ['Ryzen', 2019, false, undefined]);
    assert.equal((await add({ name: 'Old One', retired: true, shared: true })).computers.length, 2);
    const edited = await post('', { id, name: 'Beast 2', shared: true });
    assert.deepEqual(edited.computers.map((computer) => computer.specs.name), ['Beast 2', 'Old One']);

    for (const bad of [{ name: ' ' }, { name: 'x'.repeat(61) }, { from: 1950 }, { from: '2019' }, { from: 2020, to: 2010 }]) assert.equal((await add(bad)).status, 400, JSON.stringify(bad));
    assert.equal((await post('', { name: 'x' }, 'guest')).status, 401);
    assert.equal((await post('', { id, name: 'Mine now' }, 'friend')).status, 404);
    assert.equal((await post(`/${id}/delete`, {}, 'staff')).status, 404);
    assert.equal((await upload(id, 'x', 'friend')).status, 404);

    const { text } = await visits.me('/profile');
    assert.match(text, /My Computers/);
    assert.match(text, new RegExp(`data-bringing="${live.id}"`));
    assert.match(text, new RegExp(`data-brought="${past.id}"`));
    for (const [, code] of text.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) assert.doesNotThrow(() => new vm.Script(code));
});

test('an event keeps the computer as it was', async () => {
    const { id } = await add({ gpu: 'Old card' });
    const { computers: [{ photos: [{ file }] }] } = await upload(id, 'first');
    const bring = (computers, event = live) => post(`/events/${event.id}`, { computers });
    assert.deepEqual((await bring([id])).brought, { [live.id]: [{ computer_id: id }] });
    assert.deepEqual((await bring([])).brought, {});
    await bring([id]);
    assert.equal((await bring([id], other)).status, 403);
    assert.equal((await post(`/events/${live.id}`, { computers: [id] }, 'friend')).status, 403);

    // Changes before the end still count.
    await post('', { id, name: 'Beast', gpu: 'Better card' });
    const [row] = await db.ComputerBrought.findAll();
    assert.equal(row.specs, null);
    assert.equal((await post(`/brought/${row.id}`, { name: 'x' })).status, 409);

    // Nobody looks at the site between the end of the event and the upgrade.
    await live.update(from(-3));
    const upgraded = await post('', { id, name: 'Beast II', gpu: 'New card', photos: [] });
    assert.equal(upgraded.computers[0].photos.length, 0);
    const [copy] = upgraded.brought[live.id];
    assert.deepEqual([copy.specs.name, copy.specs.gpu, copy.photos[0].file], ['Beast', 'Better card', file]);
    assert.equal(await photo('me', file), 200); // the copy still has it
    assert.equal(await photo('friend', file), 404);

    // It also outlives the computer.
    assert.equal((await post(`/${id}/delete`)).computers.length, 0);
    const kept = await post(`/brought/${copy.id}`, { ...copy.specs, story: 'Won it all' });
    assert.equal(kept.brought[live.id][0].specs.story, 'Won it all');
    assert.equal((await post(`/brought/${copy.id}`, copy.specs, 'friend')).status, 404);
    assert.equal(files(), 2);
    assert.equal((await upload(`brought/${copy.id}`, 'second')).brought[live.id][0].photos.length, 2);
    assert.deepEqual((await post(`/brought/${copy.id}/delete`)).brought, {});
    assert.equal(files(), 0);
});

test('a computer can be added to an event that is over', async () => {
    const { id } = await add({ retired: true, cpu: 'Pentium' });
    const { brought } = await post(`/events/${past.id}`, { computers: [id] });
    assert.equal(brought[past.id][0].specs.cpu, 'Pentium');
    assert.equal((await post(`/events/${past.id}`, { computers: [id] })).brought[past.id].length, 1); // not twice
    const { id: second } = await add({ name: 'Laptop' });
    assert.equal((await post(`/events/${past.id}`, { computers: [second] })).brought[past.id].length, 2); // and nothing is replaced

    // When an event's end moves, what was brought follows the computer again.
    await post(`/events/${live.id}`, { computers: [id] });
    await live.update(from(-3));
    await visits.me('/profile');
    await live.update(from(-1));
    assert.deepEqual((await post('', { id, name: 'Renamed' })).brought[live.id], [{ computer_id: id }]);
});

test('pictures have a limit and leave nothing behind', async () => {
    const { id } = await add();
    let reply;
    for (let i = 0; i < 5; i++) reply = await upload(id, `p${i}`);
    assert.equal((await upload(id, 'p6')).status, 400);
    assert.equal(files(), 10);
    const [first, ...others] = reply.computers[0].photos.map((entry) => entry.file);
    const form = new FormData();
    form.append('photo', new Blob(['<svg>']), 'a.jpg');
    form.append('small', jpeg('x'), 'b.jpg');
    await post('', { id, name: 'Beast', photos: [...others, 'made-up'] });
    assert.equal(files(), 8);
    assert.equal(await photo('me', first), 404);
    assert.equal(parse(await visits.me(`/api/computers/${id}/photos`, { form })).status, 400);
    await post(`/${id}/delete`);
    assert.equal(files(), 0);
});

test('others see shared computers on the seating chart, and staff can hide them', async () => {
    const { id: secret } = await add({ name: 'Secret' });
    await upload(secret, 's');
    assert.deepEqual([(await card('friend')).computers, (await card('guest')).logInForComputers], [[], false]);
    const { id: old } = await add({ name: 'Old', shared: true, retired: true });
    const { id } = await add({ name: 'Beast', shared: true });
    const { computers } = await upload(id, 'b');
    const hiddenFile = computers[0].photos[0].file, file = computers[2].photos[0].file;
    await post(`/events/${live.id}`, { computers: [old] });

    const seen = await card('friend');
    assert.deepEqual(seen.computers.map((entry) => [entry.specs.name, entry.brought, entry.retired]), [['Old', true, true], ['Beast', false, false]]);
    const guest = await card('guest');
    assert.deepEqual([guest.computers, guest.logInForComputers], [[], true]);
    assert.deepEqual([await photo('friend', file), await photo('guest', file), await photo('friend', hiddenFile), await photo('staff', hiddenFile)], [200, 404, 404, 404]);

    // One picture, and then the whole computer.
    const hide = (values, who = 'staff', computer = id) => post(`/${computer}/hide`, values, who);
    assert.equal((await hide({ hidden: true }, 'friend')).status, 403);
    assert.equal((await hide({ hidden: true }, 'me')).status, 403);
    assert.equal((await hide({ hidden: true }, 'staff', secret)).status, 404); // staff don't get to know about these
    await hide({ hidden: true, file });
    assert.deepEqual([(await card('friend')).computers[1].photos.length, (await card('staff')).computers[1].photos.length], [0, 1]);
    assert.deepEqual([await photo('friend', file), await photo('staff', file), await photo('me', file)], [404, 200, 200]);
    await hide({ hidden: true });
    assert.equal((await card('friend')).computers.length, 1);
    const mine = await post('', { id, name: 'Beast', shared: true, hidden: false }); // the owner can't undo it
    assert.deepEqual([mine.computers[2].hidden, mine.computers[2].photos[0].hidden], [true, true]);
    await hide({ hidden: false });
    await hide({ hidden: false, file });
    assert.equal((await card('friend')).computers[1].photos.length, 1);

    await db.SeatingSeatUsers.update({ gathering_id: past.id }, { where: { user_id: String(me.id) } }); // no seat here anymore
    assert.deepEqual((await card('friend')).computers, []);
    await db.SeatingSeatUsers.update({ gathering_id: live.id }, { where: { user_id: String(me.id) } });
});

test("reads the text from Steam's system information", () => {
    const page = vm.createContext({});
    for (const file of ['computer_card.js', 'computers.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../webapp/static/js', file), 'utf8'), page);
    const read = (text) => JSON.parse(JSON.stringify(vm.runInContext(`parseSteamInfo(${JSON.stringify(text)})`, page)));
    assert.deepEqual(read(`Computer Information:
    Manufacturer:  Unknown
Processor Information:
    CPU Vendor:  AuthenticAMD
    CPU Brand:  AMD Ryzen 7 5800X 8-Core Processor             
Video Card:
    Driver:  NVIDIA GeForce RTX 3080
    Primary Display Resolution:  2560 x 1440
    VendorID:  0x10de
Sound card:
    Audio device: Speakers
    Driver:  Realtek
Memory:
    RAM:  32688 Mb
Miscellaneous:
    Total Hard Disk Space Available:  1907726 MB
`), { cpu: 'AMD Ryzen 7 5800X', gpu: 'NVIDIA GeForce RTX 3080', monitor: '2560 x 1440', memory: '32 GB', storage: '2 TB' });
    assert.deepEqual(read('    CPU Brand:  Intel(R) Core(TM) i7-9700K CPU @ 3.60GHz\r\nSound card:\r\n    Driver:  Realtek\r\nMemory:\r\n    RAM:  15792 Mb\r\n'), { cpu: 'Intel Core i7-9700K', memory: '16 GB' });
    // Copied on Linux: nothing is indented, and the driver says more than the name.
    assert.deepEqual(read(`Computer Information:
Manufacturer: ASUSTeK COMPUTER INC.
Model: PRIME B550-PLUS
Form Factor: Desktop
Processor Information:
CPU Brand: AMD Ryzen 5 5600X 6-Core Processor
CPU Model: 0x21
Browser Video Decode: Enabled
Video Card:
Driver: AMD AMD Radeon RX 6800 XT (radeonsi, navi21, ACO, DRM 3.64, 7.3.6-test.x86_64)
Driver Version: 4.6 (Compatibility Profile) Mesa 26.3.1
Monitor Refresh Rate: 144 Hz
Primary Display Resolution: 3840 x 2160
Desktop Resolution: 11220 x 2880
Sound card:
Audio device: USB Mixer
Memory:
RAM: 32001 Mb
Miscellaneous:
Total Hard Disk Space Available: 475315 MB
Storage:
Number of SSDs: 3
SSD sizes: 1000G,512G,512G
HDD sizes: 4000G
Removable drive sizes: 0B,64G
`), { cpu: 'AMD Ryzen 5 5600X', gpu: 'AMD Radeon RX 6800 XT', monitor: '3840 x 2160, 144 Hz', memory: '32 GB', storage: '1 TB SSD, 2 × 512 GB SSD, 4 TB HDD', motherboard: 'ASUS PRIME B550-PLUS' });
    const gpu = (driver) => read(`Video Card:\nDriver: ${driver}\nMemory:\n`).gpu;
    assert.equal(gpu('NVIDIA Corporation NVIDIA GeForce RTX 3060/PCIe/SSE2'), 'NVIDIA GeForce RTX 3060');
    assert.equal(gpu('AMD Radeon(TM) RX 580 Series'), 'AMD Radeon RX 580 Series');
    assert.deepEqual(read('Video Card:\nSound card:\nDriver: Realtek'), {}); // that is the sound card's
    assert.deepEqual(read('hello'), {});
    assert.deepEqual(['{from:2015,to:2021}', '{from:2020}', '{to:2001}', '{}'].map((years) => vm.runInContext(`computerYears(${years})`, page)), ['2015 to 2021', 'Since 2020', 'Until 2001', '']);
});
