const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, db } = require('./helpers');

let app, live, next, boss;

test.before(async () => {
    app = await startApp();
    const dates = { date_start: new Date(), date_stop: new Date() };
    live = await db.Gathering.create({ name: 'This Year', visible: true, ...dates });
    next = await db.Gathering.create({ name: 'Next Year', visible: false, ...dates });
    boss = await db.User.create({ name: 'Boss', steamID: '1', superAdmin: true });
});
test.after(() => app.close());

// Every title ends with the name of the group.
const title = async (visit) => (await visit('/')).text.match(/<title>([^<]*) - LAN Party</)[1];

test('a hidden event is only for super admins who switch to it', async () => {
    const guest = await app.visitor();
    const helper = await app.visitor({ siteUID: 5, isAdmin: true });
    const admin = await app.visitor({ siteUID: boss.id });
    for (const visit of [guest, helper, admin]) assert.equal(await title(visit), 'This Year');

    for (const visit of [guest, helper, admin]) await visit(`/admin/gathering/view/${next.id}`, { method: 'POST' });
    assert.equal(await title(guest), 'This Year');
    assert.equal(await title(helper), 'This Year');
    assert.equal(await title(admin), 'Next Year');
    assert.match((await admin('/')).text, /Visitors see <strong>This Year/);

    await admin('/admin/gathering/view/live', { method: 'POST' });
    assert.equal(await title(admin), 'This Year');
    assert.doesNotMatch((await admin('/')).text, /Visitors see/);

    // Making it visible switches people who are already on the site.
    await next.update({ visible: true });
    assert.equal(await title(guest), 'Next Year');
    await next.update({ visible: false });
});

test('losing super admin takes effect right away', async () => {
    const visit = await app.visitor({ siteUID: boss.id });
    await visit(`/admin/gathering/view/${next.id}`, { method: 'POST' });
    assert.equal((await visit('/admin/gathering')).status, 200);
    await boss.update({ superAdmin: false });
    assert.equal((await visit('/admin/gathering')).status, 302);
    assert.equal(await title(visit), 'This Year');
    await boss.update({ superAdmin: true });
});

test('with every event hidden, only super admins get past the notice', async () => {
    await live.update({ visible: false });
    const guest = await app.visitor();
    for (const page of ['/', '/store', '/seating']) assert.match((await guest(page)).text, /No event right now/);
    assert.equal((await guest('/auth/steam/logout')).status, 302);
    const admin = await app.visitor({ siteUID: boss.id });
    assert.match((await admin('/admin/gathering')).text, /Visitors see no event/);
    await admin(`/admin/gathering/${live.id}`, { json: { save_item_name: 'This Year', save_item_visible: '1' } });
    assert.equal(await title(guest), 'This Year');
});
