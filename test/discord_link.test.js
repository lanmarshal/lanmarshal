const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, db } = require('./helpers');

const realFetch = globalThis.fetch;
let app, people, account, status, asked;
test.before(async () => {
    app = await startApp();
    await db.Gathering.create({ name: 'LAN', visible: true, date_start: new Date(), date_stop: new Date(Date.now() + 86400000) });
    people = [await db.User.create({ name: 'A', steamID: '1' }), await db.User.create({ name: 'B', steamID: '2' })];
});
test.after(() => { globalThis.fetch = realFetch; return app.close(); });
test.beforeEach(async () => {
    Object.assign(process.env, { AUTH_DISCORD_KEY: '42', AUTH_DISCORD_SECRET: 'hush' });
    await db.DiscordLink.destroy({ where: {} });
    account = { id: '123456789012345678', username: 'gamer', global_name: 'Gamer <b>' };
    status = 200; asked = [];
    globalThis.fetch = async (url, options) => {
        const { hostname, pathname } = new URL(url);
        if (hostname === '127.0.0.1') return realFetch(url, options);
        asked.push(String(options.body || ''));
        if (pathname.endsWith('/oauth2/token')) return Response.json({ access_token: 'their-key' }, { status });
        assert.equal(options.headers.Authorization, 'Bearer their-key');
        return Response.json(account);
    };
});

const login = (i) => app.visitor({ siteUID: people[i].id, steamID: String(i + 1) });
async function link(visit) {
    const { location } = await visit('/auth/discord');
    const query = new URL(location).searchParams;
    await visit(`/auth/discord/authenticate?code=abc&state=${query.get('state')}`);
    return query;
}
const saved = () => db.DiscordLink.findAll({ raw: true, attributes: ['user_id', 'discord_id', 'may_move'] });

test('someone links their Discord account, chooses about moving, and unlinks it', async () => {
    const visit = await login(0);
    assert.match((await visit('/profile')).text, /href="\/auth\/discord"/);
    const query = await link(visit);
    assert.deepEqual([query.get('client_id'), query.get('scope'), query.get('redirect_uri')], ['42', 'identify', 'https://example.test/auth/discord/authenticate']);
    assert.match(asked[0], /code=abc/);
    const row = (await saved())[0];
    assert.deepEqual([row.user_id, row.discord_id, Boolean(row.may_move)], [people[0].id, account.id, false]);
    const { text } = await visit('/profile');
    assert.match(text, /Gamer &lt;b&gt;/);
    assert.doesNotMatch(text, /hush|their-key/);

    await visit('/profile/discord', { json: { action: 'save', may_move: 'yes' } });
    assert.equal(Boolean((await saved())[0].may_move), true);
    await link(visit); // the same one again keeps the choice
    assert.equal(Boolean((await saved())[0].may_move), true);
    account.id = '223456789012345678';
    await link(visit);
    assert.deepEqual((await saved()).map((entry) => [entry.discord_id, Boolean(entry.may_move)]), [[account.id, false]]);
    await visit('/profile/discord', { json: { action: 'unlink' } });
    assert.equal(await db.DiscordLink.count(), 0);
});

test('a Discord account belongs to one person', async () => {
    await link(await login(0));
    const visit = await login(1);
    await link(visit);
    assert.deepEqual((await saved()).map((row) => row.user_id), [people[0].id]);
    assert.match((await visit('/profile')).text, /already linked to another account/);
    assert.doesNotMatch((await visit('/profile')).text, /already linked to another account/); // only once
});

test('nothing is linked without a matching request, a login or an answer', async (t) => {
    t.mock.method(console, 'error', () => {});
    const visit = await login(0);
    await visit('/auth/discord/authenticate?code=abc&state=');
    await visit('/auth/discord/authenticate?code=abc');
    await visit('/auth/discord');
    await visit('/auth/discord/authenticate?code=abc&state=wrong');
    const { location } = await visit('/auth/discord');
    const state = new URL(location).searchParams.get('state');
    await visit(`/auth/discord/authenticate?error=access_denied&state=${state}`);
    await visit(`/auth/discord/authenticate?code=abc&state=${state}`); // works only once
    assert.equal(asked.length, 0);
    const guest = await app.visitor();
    assert.equal((await guest('/auth/discord')).location, '/profile');
    status = 400;
    await link(visit);
    assert.match((await visit('/profile')).text, /could not confirm your account/);
    assert.equal(await db.DiscordLink.count(), 0);
    process.env.AUTH_DISCORD_SECRET = '';
    assert.doesNotMatch((await visit('/profile')).text, /auth\/discord/);
    assert.equal((await visit('/auth/discord')).location, '/profile');
});

test('in development, the public domain always uses https', () => {
    const { siteURL } = require('../webapp/lib/util');
    process.env.SITE_URL_FROM_REQUEST = '1';
    const at = (host) => siteURL({ protocol: 'http', host });
    assert.deepEqual([at('example.test'), at('localhost:8085')], ['https://example.test', 'http://localhost:8085']);
    delete process.env.SITE_URL_FROM_REQUEST;
    assert.equal(at('evil.test'), 'https://example.test');
});

test('pages say that linking is optional, and what it adds when the bot is set up', async () => {
    const user = await db.User.create({ name: 'Curious', steamID: '900' });
    const visit = await app.visitor({ siteUID: user.id, steamID: '900' });
    const [profile, discord] = [async () => (await visit('/profile')).text, async () => (await visit('/join_us')).text];
    const before = { ...process.env };
    Object.assign(process.env, { AUTH_DISCORD_KEY: 'key', AUTH_DISCORD_SECRET: 'secret', AUTH_DISCORD_TOKEN: '', DISCORD_SERVER_ID: '' });
    assert.match(await profile(), /This is optional/);
    assert.doesNotMatch(await profile(), /Private messages:/);
    assert.equal((await visit('/join_us')).location, '/'); // no server, so no page
    Object.assign(process.env, { AUTH_DISCORD_TOKEN: 'token', DISCORD_SERVER_ID: '900000000000000001' });
    for (const page of [await profile(), await discord()]) assert.match(page, /ptional[^]*Private messages:/);
    assert.match((await (await app.visitor())('/join_us')).text, /Log In to Link Discord/);
    await db.DiscordLink.create({ user_id: user.id, discord_id: '100000000000000099', name: 'curious', may_move: false });
    assert.match(await profile(), /What linking lets you do/);
    assert.match(await discord(), /Your Account Is Linked/);
    for (const name of ['AUTH_DISCORD_KEY', 'AUTH_DISCORD_SECRET', 'AUTH_DISCORD_TOKEN', 'DISCORD_SERVER_ID']) {
        if (before[name] === undefined) delete process.env[name];
        else process.env[name] = before[name];
    }
});
