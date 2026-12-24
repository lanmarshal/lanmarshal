const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { parse } = require('dotenv');
const { startApp, db } = require('./helpers');
const settings = require('../webapp/lib/settings');
const setup = require('../webapp/lib/setup');
const identity = require('../webapp/lib/identity');
const cleanup = require('../webapp/lib/cleanup');
const backups = require('../webapp/lib/backups');
const { deletePerson } = require('../webapp/lib/delete_data');
const { serverID } = require('../webapp/lib/discord');

const DAY = 86400000;
let app, admin, boss, restarts = 0;
const valid = () => ({ ...settings.current(), contact_email: 'help@example.test', waivers_cleanup: '', ...settings.currentDiscord() });
const errorOf = ({ text }) => JSON.parse(text).error;
async function restarted() {
    for (let i = 0; i < 100 && !restarts; i++) await new Promise((resolve) => { setTimeout(resolve, 20); });
    assert.equal(restarts, 1);
    restarts = 0;
    backups.state.closed = false; // as after a real one
}

test.before(async () => {
    app = await startApp();
    backups.hooks.restart = () => { restarts++; };
    boss = await db.User.create({ name: 'Boss', steamID: '1', superAdmin: true });
    admin = await app.visitor({ siteUID: boss.id, steamID: '1' });
});
test.after(() => app.close());

test('only super admins can use the page, and bad values are refused', async () => {
    const helper = await app.visitor({ siteUID: 99, steamID: '9', isAdmin: true });
    assert.equal((await helper('/admin/settings')).status, 302);
    for (const url of ['/api/admin/settings', '/api/admin/settings/keys']) assert.equal((await helper(url, { json: valid() })).status, 403);
    for (const change of [{ group_name: ' ' }, { accent: 'red;}' }, { sign: 'constructor' }, { contact_email: 'nobody' }, { contact_email: 'a@b.c"><script>' }, { address_years: 0 }, { discord_page: 'https://evil.test/invite/x' }, { discord_page: '12' }, { waiver_age: 17 }, { youngest_age: 18 }, { youngest_age: '' }, { DISCORD_SERVER_ID: '12' }]) {
        assert.equal((await admin('/api/admin/settings', { json: { ...valid(), ...change } })).status, 400, JSON.stringify(change));
    }
    assert.equal(await db.SiteSetting.count(), 0);
});

test('saving changes the privacy page', async () => {
    const visitor = await app.visitor();
    const before = (await visitor('/privacy')).text;
    assert.match(before, /talk to our staff/);
    assert.doesNotMatch(before, /mailto:/);
    assert.match(before, /about 1 year after/);
    assert.match(before, /as long as we may need them/);
    assert.equal((await admin('/api/admin/settings', { json: { ...valid(), contact_email: 'help@example.test', address_years: '2', waivers_cleanup: 'yes' } })).status, 200);
    const after = (await visitor('/privacy')).text;
    assert.match(after, /help@example\.test/);
    assert.match(after, /about 2 years after/);
    assert.match(after, /3 years after the event, or 8 years/); // 21 - 13
    assert.equal(restarts, 0);
    await db.SiteSetting.destroy({ where: {} });
    await settings.load();
});

test('the site takes on the name, color and shape of the group', async () => {
    const visitor = await app.visitor();
    assert.match((await visitor('/privacy')).text, /the site of LAN Party keeps/);
    assert.equal((await admin('/api/admin/settings', { json: { ...valid(), group_name: 'Pixel <Pals>', accent: '#0A1B5C', sign: 'star' } })).status, 200);
    const page = (await visitor('/')).text;
    assert.match(page, /<title>[^<]+ - Pixel &lt;Pals&gt;<\/title>/);
    assert.doesNotMatch(page, /<Pals>/);
    const color = page.match(/--accent: (#[0-9a-f]{6});/)[1];
    assert.notEqual(color, '#0a1b5c'); // too dark to read
    assert.equal(identity.readable(color), color);
    assert.equal(identity.readable('#f8931f'), '#f8931f');
    assert.equal(JSON.parse((await visitor('/api/screen')).text).sign, identity.signPath());
    assert.ok((await visitor('/images/default_banner.svg')).text.includes(`d="${identity.signPath()}"`));
    assert.equal(identity.siteTitle('PIXEL <pals> 2027'), 'PIXEL <pals> 2027');
    await db.SiteSetting.destroy({ where: {} });
    await settings.load();
});

test('a logo and icon can be uploaded and removed', async () => {
    const visitor = await app.visitor();
    const helper = await app.visitor({ siteUID: 99, steamID: '9', isAdmin: true });
    const png = fs.readFileSync(`${__dirname}/../webapp/static/images/lanparty.png`);
    const send = (who, kind, body, type) => who(`/api/admin/settings/pictures/${kind}`, { form: new Blob([body], { type }) });
    assert.equal((await send(helper, 'logo', png, 'image/png')).status, 403);
    assert.equal((await send(admin, 'logo', '<svg onload="alert(1)"/>', 'image/svg+xml')).status, 400);
    assert.equal((await send(admin, 'logo', '', 'image/png')).status, 400);
    assert.equal((await send(admin, 'constructor', png, 'image/png')).status, 404);
    assert.equal((await send(admin, 'logo', Buffer.alloc(1024 * 1024 + 1), 'image/png')).status, 413);
    assert.doesNotMatch((await visitor('/')).text, /site-logo/);
    const standard = (await visitor('/images/icon.png')).text;
    for (const kind of ['logo', 'icon']) assert.equal(JSON.parse((await send(admin, kind, png, 'image/png')).text).own, true);
    await identity.loadPictures(); // as after a restart
    assert.match((await visitor('/')).text, /<img src="\/images\/logo\.png\?v&#x3D;\d{10,}" alt="LAN Party" class="site-logo">/);
    const own = (await visitor('/images/icon.png')).text;
    assert.notEqual(own, standard);
    assert.equal((await visitor('/favicon.ico')).text, own);
    for (const kind of ['logo', 'icon']) assert.equal(JSON.parse((await admin(`/api/admin/settings/pictures/${kind}/remove`, { json: {} })).text).own, false);
    assert.equal((await visitor('/images/icon.png')).text, standard);
});

test('the Discord server is saved for this kind of site only, and needs a restart', async () => {
    const [live, own] = ['900000000000000001', '900000000000000002'];
    process.env.LIVE_DISCORD_SERVER_ID = live;
    assert.equal(serverID(), live);
    process.env.DISCORD_MODE = 'test';
    assert.equal(serverID(), null);
    assert.ok(JSON.parse((await admin('/api/admin/settings', { json: { ...valid(), DISCORD_SERVER_ID: own } })).text).boot);
    await restarted();
    assert.equal(serverID(), own);
    delete process.env.DISCORD_MODE;
    assert.equal(serverID(), live);
    await admin('/api/admin/settings', { json: { ...valid(), DISCORD_SERVER_ID: '' } }); // turns it off, also when it is in .env
    await restarted();
    assert.equal(serverID(), null);
    delete process.env.LIVE_DISCORD_SERVER_ID;
});

test('missing keys can be added, but never seen or replaced', async () => {
    fs.writeFileSync('.env', "# My notes\nAUTH_STEAM_API_KEY=already-there\nAUTH_DISCORD_TOKEN=\n");
    process.env.PAYPAL_LIVE_SECRET = 'hidden-secret';
    const page = (await admin('/admin/settings')).text;
    assert.doesNotMatch(page, /hidden-secret|already-there/);
    assert.match(page, /name="AUTH_DISCORD_TOKEN"/);
    assert.doesNotMatch(page, /name="PAYPAL_LIVE_SECRET"/);
    const send = (json) => admin('/api/admin/settings/keys', { json });
    assert.equal((await send({ AUTH_STEAM_API_KEY: 'another' })).status, 409);
    for (const bad of ["x'\nHTTPS_DOMAIN=evil.test", "x'y", 'two words', 'x\ny']) assert.equal((await send({ AUTH_DISCORD_TOKEN: bad })).status, 400, bad);
    assert.equal((await send({ AUTH_DISCORD_TOKEN: 'to#ken$1', SOMETHING_ELSE: 'x' })).status, 200);
    await restarted();
    const text = fs.readFileSync('.env', 'utf8');
    assert.match(text, /^# My notes\n/);
    assert.deepEqual({ ...parse(text) }, { AUTH_STEAM_API_KEY: 'already-there', AUTH_DISCORD_TOKEN: 'to#ken$1' });
    assert.equal(fs.statSync('.env').mode & 0o777, 0o600);
    delete process.env.PAYPAL_LIVE_SECRET;
});

test('a new site is set up with the code from its log, and the first login becomes super admin', async () => {
    await boss.update({ superAdmin: false });
    await db.SiteSetting.destroy({ where: {} });
    await settings.load();
    fs.rmSync('.env');
    const before = { ...process.env };
    for (const name of ['AUTH_STEAM_API_KEY', 'SESSION_SECRET', 'HTTPS_DOMAIN']) delete process.env[name];
    await setup.prepare();
    const code = fs.readFileSync(setup.FILE, 'utf8').trim();
    const visitor = await app.visitor();
    assert.equal((await visitor('/store')).location, '/setup');
    assert.match((await visitor('/setup')).text, /name="AUTH_STEAM_API_KEY"/);
    const send = (json) => visitor('/api/setup', { json });
    const values = { group_name: 'New Group', contact_email: 'new@example.test', code: code.toLowerCase().replaceAll('-', ' '), address: 'https://lan.example.test', AUTH_STEAM_API_KEY: 'steamkey' };
    assert.equal((await send({ ...values, code: 'AAAA-AAAA-AAAA' })).status, 403);
    assert.equal((await send({ ...values, AUTH_STEAM_API_KEY: '' })).status, 400);
    assert.equal((await send({ ...values, address: 'javascript:alert(1)' })).status, 400);
    for (const name of ['group_name', 'contact_email']) assert.equal((await send({ ...values, [name]: '' })).status, 400);
    assert.ok(!fs.existsSync('.env'));
    assert.equal(JSON.parse((await send(values)).text).next, '/auth/steam');
    await restarted();
    assert.deepEqual([settings.current().group_name, settings.current().contact_email], ['New Group', 'new@example.test']);
    const saved = parse(fs.readFileSync('.env', 'utf8'));
    assert.deepEqual([saved.AUTH_STEAM_API_KEY, saved.HTTPS_DOMAIN, saved.SESSION_SECRET.length], ['steamkey', 'lan.example.test', 64]);

    // After the restart, the code still works. Only the browser that entered it becomes the super admin.
    Object.assign(process.env, before);
    await setup.prepare();
    assert.equal(fs.readFileSync(setup.FILE, 'utf8').trim(), code);
    assert.equal((await visitor('/store')).status, 200);
    // A mistake in the Steam key can be fixed until there is a super admin. Nothing else that is set can be.
    process.env.AUTH_DISCORD_TOKEN = 'token';
    assert.match((await visitor('/setup')).text, /name="AUTH_STEAM_API_KEY"/);
    assert.equal((await send({ code, AUTH_DISCORD_TOKEN: 'another' })).status, 409);
    delete process.env.AUTH_DISCORD_TOKEN;
    assert.equal((await send({ code, AUTH_STEAM_API_KEY: 'better' })).status, 200);
    await restarted();
    assert.equal(parse(fs.readFileSync('.env', 'utf8')).AUTH_STEAM_API_KEY, 'better');
    const [stranger, owner] = await Promise.all(['Stranger', 'Owner'].map((name, i) => db.User.create({ name, steamID: `5${i}` })));
    const res = { clearCookie() {} };
    await setup.claim({ cookies: {} }, res, stranger);
    await setup.claim({ cookies: { [setup.COOKIE]: 'AAAA-AAAA-AAAA' } }, res, stranger);
    assert.ok(!stranger.superAdmin);
    assert.equal(await setup.claim({ cookies: { [setup.COOKIE]: code } }, res, owner), true);
    assert.equal(owner.superAdmin, true);
    assert.ok(!fs.existsSync(setup.FILE));
    await setup.claim({ cookies: { [setup.COOKIE]: code } }, res, stranger);
    assert.ok(!stranger.superAdmin);
    assert.equal((await visitor('/setup')).location, '/');
    assert.equal((await send(values)).status, 403);

    for (let i = 0; i < 12; i++) try { setup.checkCode('no'); } catch { /* wrong on purpose */ }
    assert.throws(() => setup.checkCode('no'), { status: 429 });
    await owner.update({ superAdmin: false });
    await boss.update({ superAdmin: true });
});

test('addresses go a year after the event, with 30 days of notice, unless it is on hold', async () => {
    const now = Date.now();
    const make = async (name, days) => {
        const event = await db.Gathering.create({ name, visible: true, date_start: new Date(now - (days + 1) * DAY), date_stop: new Date(now - days * DAY) });
        await db.StoreOrder.create({ gathering_id: event.id, user_id: boss.id, paid: true, total: 40, api_token: 'PAY', payer_last_name: 'Name', payer_address: '1 Street', payer_ip: '203.0.113.9' });
        return event;
    };
    const [old, recent, disputed] = [await make('Old LAN', 800), await make('Recent LAN', 100), await make('Disputed LAN', 800)];
    const addressOf = async (event) => (await db.StoreOrder.findOne({ where: { gathering_id: event.id } })).payer_address;
    await cleanup.run(new Date(now));
    assert.equal(await addressOf(old), '1 Street'); // long due, but nobody was told yet
    const coming = (await cleanup.overview()).coming.map((row) => row.event);
    assert.deepEqual(coming.sort(), ['Disputed LAN', 'Old LAN']);
    const page = (await admin('/admin/data')).text;
    assert.match(page, /title="Data requests waiting">2</);
    assert.match(page, /Old LAN:<\/strong> the address in 1 order </);
    assert.doesNotMatch((await admin('/admin/data')).text, /title="Data requests waiting"/); // seen
    await admin(`/api/admin/data/hold/${disputed.id}`, { json: { hold: 'yes' } });

    await cleanup.run(new Date(now + 29 * DAY));
    assert.equal(await addressOf(old), '1 Street');
    await cleanup.run(new Date(now + 31 * DAY));
    assert.deepEqual([await addressOf(old), await addressOf(recent), await addressOf(disputed)], [null, '1 Street', '1 Street']);
    const order = await db.StoreOrder.findOne({ where: { gathering_id: old.id } });
    assert.deepEqual([order.total, order.api_token, order.payer_last_name, order.payer_ip], [40, 'PAY', 'Name', null]);

    await admin(`/api/admin/data/hold/${disputed.id}`, { json: { hold: 'no' } });
    await cleanup.run(new Date(now + 40 * DAY));
    assert.equal(await addressOf(disputed), '1 Street'); // the 30 days start again
    await cleanup.run(new Date(now + 71 * DAY));
    assert.equal(await addressOf(disputed), null);
});

test('waivers only go when that is turned on, and those of minors later', async () => {
    const event = await db.Gathering.create({ name: 'Ancient LAN', visible: true, date_start: new Date(Date.now() - 5 * 365 * DAY), date_stop: new Date(Date.now() - 5 * 365 * DAY) });
    const [adult, minor] = await Promise.all(['Adult', 'Minor'].map((name) => db.User.create({ name, steamID: name })));
    const policy = await db.Policy.create({ gathering_id: event.id, text: 'Be nice' });
    fs.mkdirSync('waivers/signed', { recursive: true });
    for (const user of [adult, minor]) {
        const own = { gathering_id: event.id, user_id: user.id };
        await db.Waiver.create({ ...own, under_18: user === minor });
        await db.WaiverPhoto.create({ ...own, file: user.name });
        fs.writeFileSync(`waivers/signed/${user.name}.jpg`, 'x');
        const agreement = await db.PolicyAgreement.create({ policy_id: policy.id, user_id: user.id });
        await db.PolicyWitness.create({ agreement_id: agreement.id, staff_id: boss.id });
    }
    await deletePerson(adult);
    const later = (days) => cleanup.run(new Date(Date.now() + days * DAY));
    const left = async () => (await Promise.all([db.Waiver, db.WaiverPhoto, db.PolicyAgreement, db.PolicyWitness].map((model) => model.count()))).join();
    for (const days of [0, 40]) await later(days);
    assert.equal(await left(), '2,2,2,2');
    await settings.save({ ...valid(), waivers_cleanup: 'yes' });
    for (const days of [0, 40]) await later(days);
    assert.equal(await left(), '1,1,1,1');
    assert.deepEqual(['Adult', 'Minor'].map((name) => fs.existsSync(`waivers/signed/${name}.jpg`)), [false, true]);
    assert.equal((await db.Waiver.findOne()).user_id, minor.id);
    assert.equal((await db.DeletedUser.findOne()).name, null); // that name was only for the waiver
    for (const days of [4 * 365, 4 * 365 + 40]) await later(days);
    assert.equal(await left(), '0,0,0,0');
});

test('the bottom of each page links to the source code', async () => {
    const visitor = await app.visitor();
    assert.equal((await admin('/api/admin/settings', { json: { ...valid(), source_url: 'javascript:alert(1)' } })).status, 400);
    assert.equal((await admin('/api/admin/settings', { json: { ...valid(), source_url: 'https://code.example/ours' } })).status, 200);
    assert.match((await visitor('/')).text, /Runs on <a href="https:\/\/code\.example\/ours"/);
    await settings.set({ source_url: '' });
});
