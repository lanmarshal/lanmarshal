const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, db } = require('./helpers');

let app, staff, guest;
test.before(async () => {
    app = await startApp();
    await db.Gathering.create({ name: 'LAN', visible: true, date_start: new Date(), date_stop: new Date(Date.now() + 86400000) });
    staff = await app.visitor({ siteUID: 1, isStaff: true });
    guest = await app.visitor();
});
test.after(() => app.close());
test.beforeEach(() => db.FunLink.destroy({ where: {} }));

const hours = (count) => new Date(Date.now() + count * 3600000).toISOString();
const save = (changes, visit = staff) => visit('/api/admin/links', { json: { name: 'Open Play', url: 'https://play.example/join?a=1&b=2', visible: true, ...changes } });
const inMenu = async () => (await guest('/schedule')).text.includes('Open Play');

test('links show in the menu only at their times', async () => {
    const tries = [[{}, true], [{ visible: false }, false], [{ date_start: hours(1) }, false], [{ date_start: hours(-1) }, true],
        [{ date_stop: hours(-1) }, false], [{ date_stop: hours(1) }, true], [{ date_start: hours(-1), date_stop: hours(1) }, true]];
    for (const [changes, shown] of tries) {
        await db.FunLink.destroy({ where: {} });
        assert.equal((await save(changes)).status, 200);
        assert.equal(await inMenu(), shown, JSON.stringify(changes));
    }
    assert.match((await guest('/schedule')).text, /href="https:\/\/play\.example\/join\?a(=|&#x3D;)1&amp;b(=|&#x3D;)2" target="_blank" rel="noopener/);
});

test('links belong to one event, and can be changed and deleted', async () => {
    await save();
    const link = await db.FunLink.findOne();
    await save({ id: link.id, name: 'Renamed' });
    assert.equal(await inMenu(), false);
    assert.match((await guest('/schedule')).text, /Renamed/);
    await link.update({ gathering_id: 999 });
    assert.doesNotMatch((await guest('/schedule')).text, /Renamed/);
    assert.equal((await save({ id: link.id })).status, 404);
    await staff(`/api/admin/links/${link.id}/delete`, { json: {} });
    assert.equal(await db.FunLink.count(), 1);
    await link.reload();
    await link.update({ gathering_id: (await db.findLiveGathering()).id });
    await staff(`/api/admin/links/${link.id}/delete`, { json: {} });
    assert.equal(await db.FunLink.count(), 0);
});

test('only safe addresses and sensible values are saved', async () => {
    const good = { 'play.example': 'https://play.example/', 'play.example:8080/x': 'https://play.example:8080/x', 'http://10.0.0.5': 'http://10.0.0.5/', '/directions': '/directions' };
    for (const [url, saved] of Object.entries(good)) {
        assert.equal((await save({ url })).status, 200, url);
        assert.equal((await db.FunLink.findOne({ order: [['id', 'DESC']] })).url, saved);
    }
    const count = await db.FunLink.count();
    for (const url of ['', 'javascript:alert(1)', ' JavaScript:alert(1)', 'data:text/html,hi', '//evil.example', '/\\evil.example', '/\t/evil.example', '/.//evil.example', 'not a link', null, { a: 1 }]) {
        assert.equal((await save({ url })).status, 400, String(url));
    }
    for (const changes of [{ name: ' ' }, { name: 'x'.repeat(41) }, { date_start: '2027-01-01T10:00' }, { date_start: hours(2), date_stop: hours(1) }]) {
        assert.equal((await save(changes)).status, 400, JSON.stringify(changes));
    }
    assert.equal(await db.FunLink.count(), count);
});

test('links can have their own icon', async () => {
    const menu = async () => (await guest('/schedule')).text;
    await save();
    assert.match(await menu(), /fa-arrow-up-right-from-square fa-fw"><\/i>&nbsp;Open Play/);
    const { id } = await db.FunLink.findOne();
    await save({ id, icon: 'fa-solid fa-pizza-slice' });
    await save({ id, icon: 'fa-brands fa-discord' });
    assert.match(await menu(), /"fa-brands fa-discord fa-fw"><\/i>&nbsp;Open Play/);
    assert.match((await staff('/admin/links')).text, /"icon":"fa-brands fa-discord"/);
    for (const icon of ['fa-solid fa-nothing', '"><script>', ['fa-solid fa-star'], { a: 1 }, 5]) assert.equal((await save({ id, icon })).status, 400, String(icon));
    await save({ id, icon: '' });
    assert.match(await menu(), /fa-arrow-up-right-from-square fa-fw"><\/i>&nbsp;Open Play/);
    await save({ id, icon: 'fa-solid fa-star' });
    await staff(`/api/admin/links/${id}/delete`, { json: {} });
    assert.equal(await db.FunLinkIcon.count(), 0);
});

test('only staff can manage links', async () => {
    assert.equal((await save({}, guest)).status, 403);
    assert.equal((await guest('/api/admin/links/1/delete', { json: {} })).status, 403);
    assert.equal((await guest('/admin/links')).status, 302);
    await save({ name: '</script><b>' });
    const page = await staff('/admin/links');
    assert.equal(page.status, 200);
    assert.ok(!page.text.includes('</script><b>'));
});
