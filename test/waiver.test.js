const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { startApp, db } = require('./helpers');

let app, boss, admin, guest;
test.before(async () => {
    app = await startApp();
    await db.Gathering.create({ name: 'LAN', visible: true, date_start: new Date(), date_stop: new Date(Date.now() + 86400000) });
    const user = await db.User.create({ name: 'Boss', steamID: '1' });
    boss = await app.visitor({ siteUID: user.id, steamID: '1', isSuperAdmin: true, isAdmin: true, isStaff: true });
    admin = await app.visitor({ siteUID: 98, steamID: '98', isAdmin: true, isStaff: true });
    guest = await app.visitor();
});
test.after(() => app.close());

const upload = (visit, content, name = 'waiver.pdf') => {
    const form = new FormData();
    form.append('file', new Blob([content], { type: 'application/pdf' }), name);
    return visit('/api/admin/waiver', { form });
};
const act = async (visit, id, action) => (await visit(`/api/admin/waiver/${id}/${action}`, { json: {} })).status;
const current = async () => (await guest('/waiver.pdf')).text;

test('super admins replace the waiver, go back to an earlier one and delete one', async () => {
    assert.equal((await guest('/waiver.pdf')).status, 404); // a new site has none
    assert.match((await boss('/admin/policy')).text, /There is no waiver for people under 18 yet/);
    assert.doesNotMatch((await boss('/admin/waiver')).text, /All Versions/);
    assert.equal((await upload(boss, '%PDF-1.7 first', 'Año <b>.pdf')).status, 200);
    assert.equal(await current(), '%PDF-1.7 first');
    await upload(boss, '%PDF-1.7 second');
    assert.equal(await current(), '%PDF-1.7 second');
    const [first, second] = await db.WaiverFile.findAll({ order: [['id', 'ASC']] });
    assert.equal(first.name, 'Año <b>.pdf');
    assert.match((await boss('/admin/waiver')).text, /Año &lt;b&gt;\.pdf/);

    assert.equal(await act(boss, first.id, 'use'), 200);
    assert.equal(await current(), '%PDF-1.7 first');
    assert.equal(await act(boss, first.id, 'delete'), 400); // in use
    assert.equal((await boss(`/admin/waiver/${second.id}`)).text, '%PDF-1.7 second');
    assert.equal(await act(boss, second.id, 'delete'), 200);
    assert.deepEqual(fs.readdirSync('waivers').filter((name) => name !== 'signed'), [`${first.file}.pdf`]);
    assert.equal(await act(boss, second.id, 'use'), 404);

    assert.equal(await db.WaiverFile.count(), 1);
    assert.doesNotMatch((await boss('/admin/policy')).text, /There is no waiver/);
});

test('others cannot change it or open earlier ones, and it has to be a PDF', async () => {
    const before = await current();
    const [{ id }] = await db.WaiverFile.findAll();
    for (const visit of [admin, guest]) {
        assert.equal((await upload(visit, '%PDF-1.7 bad')).status, 403);
        for (const action of ['use', 'delete']) assert.equal(await act(visit, id, action), 403);
        for (const url of ['/admin/waiver', `/admin/waiver/${id}`]) assert.equal((await visit(url)).location, '/');
        assert.doesNotMatch((await visit('/')).text, /href="\/admin\/waiver"/);
    }
    assert.match((await admin('/')).text, /href="\/admin\/news"/); // the menu is there
    assert.match((await boss('/')).text, /href="\/admin\/waiver"/);
    assert.equal((await upload(boss, '<script>alert(1)</script>')).status, 400);
    assert.equal((await upload(boss, `%PDF-${'x'.repeat(10 * 1024 * 1024)}`)).status, 400);
    assert.equal((await boss('/api/admin/waiver', { json: {} })).status, 400);
    assert.equal(await current(), before);
});

test('staff add photos of signed waivers, and only super admins open or delete them', async () => {
    const gathering = await db.Gathering.findOne();
    const [kid, stranger] = [await db.User.create({ name: 'Kid <i>', steamID: '50' }), await db.User.create({ name: 'Stranger', steamID: '51' })];
    const ticket = await db.GatheringTicket.create({ user_id: kid.id, gathering_id: gathering.id, checked_in: false });
    await db.Policy.create({ gathering_id: gathering.id, text: 'Be nice', ask_again: false });
    await db.Waiver.create({ gathering_id: gathering.id, user_id: kid.id, under_18: true });
    const staff = await app.visitor({ siteUID: 97, steamID: '97', isStaff: true });
    const jpeg = '\xff\xd8\xffpicture';
    const add = (visit, content = jpeg, user_id = kid.id) => {
        const form = new FormData();
        form.append('user_id', user_id);
        form.append('photo', new Blob([Buffer.from(content, 'latin1')], { type: 'image/jpeg' }), '../x.jpg');
        return visit('/api/admin/checkin/photo', { form });
    };
    const theirs = async () => { const { minor, photos } = JSON.parse((await staff('/admin/checkindata')).text).tickets.find((entry) => entry.id === ticket.id).user; return [minor, photos]; };

    assert.equal((await add(guest)).status, 403);
    assert.equal((await add(staff, '<html>')).status, 400);
    assert.equal((await add(staff, jpeg, stranger.id)).status, 400); // no ticket
    assert.deepEqual([await theirs(), await db.WaiverPhoto.count()], [['waiting', 0], 0]);
    assert.equal((await add(staff)).status, 200);
    assert.deepEqual(await theirs(), ['received', 1]);
    assert.equal((await db.Waiver.findOne({ where: { user_id: kid.id } })).received_by, 97);
    await add(admin);
    assert.equal((await db.Waiver.findOne({ where: { user_id: kid.id } })).received_by, 97); // the first one received it

    const [photo] = await db.WaiverPhoto.findAll({ order: [['id', 'ASC']] });
    for (const visit of [staff, admin, guest]) {
        assert.equal((await visit(`/admin/waiver/photo/${photo.id}`)).location, '/');
        assert.equal((await visit(`/api/admin/waiver/photo/${photo.id}/delete`, { json: {} })).status, 403);
        assert.equal((await visit(`/waivers/signed/${photo.file}.jpg`)).status, 404);
    }
    assert.ok(!(await staff('/admin/checkin')).text.includes(photo.file));
    assert.match((await boss(`/admin/waiver/photo/${photo.id}`)).text, /picture$/);
    assert.match((await boss('/admin/waiver')).text, /Kid &lt;i&gt;[^]*Photo 1<[^]*Photo 2</);

    await boss(`/api/admin/waiver/photo/${photo.id}/delete`, { json: {} });
    assert.equal(fs.readdirSync('waivers/signed').length, 1);
    assert.deepEqual(await theirs(), ['received', 1]);
    for (let i = 1; i < 10; i++) assert.equal((await add(staff)).status, 200);
    assert.match((await add(staff)).text, /up to 10/);
});
