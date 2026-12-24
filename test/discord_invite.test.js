const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers');

const [LIVE, OWN] = ['900000000000000001', '900000000000000002'];
let app, boss, status;

test.before(async (t) => {
    app = await startApp();
    boss = await app.visitor({ siteUID: 1, steamID: '1', isSuperAdmin: true });
    const real = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
        if (!String(url).startsWith('https://discord.com/api/v10')) return real(url, options);
        if (status) return Response.json({}, { status });
        const path = String(url).split('/v10')[1];
        return Response.json({
            '/applications/@me': { id: '42', name: 'Test Bot', flags: 1 << 19, redirect_uris: [] },
            '/users/@me/guilds': [{ id: LIVE, name: 'Real', permissions: '8' }, { id: OWN, name: 'Own', permissions: String(1 << 10 | 1 << 11) }],
            [`/guilds/${OWN}/channels`]: [{ id: '2', name: 'photos', type: 0, position: 2 }, { id: '1', name: 'general', type: 0, position: 1 }, { id: '3', name: 'Voice', type: 2, position: 0 }],
            [`/guilds/${LIVE}/channels`]: [],
        }[path]);
    };
});
test.after(() => {
    for (const name of ['AUTH_DISCORD_TOKEN', 'LIVE_DISCORD_SERVER_ID', 'DISCORD_MODE']) delete process.env[name];
    return app.close();
});
const look = async (server = '') => { const { status: code, text } = await boss(`/api/admin/settings/discord?server=${server}`); return { code, ...JSON.parse(text) }; };

test('it explains what is missing without a bot, and only super admins can ask', async () => {
    assert.deepEqual(await look(), { code: 409, error: 'Add the Discord bot token under Keys first' });
    const helper = await app.visitor({ siteUID: 2, steamID: '2', isAdmin: true });
    assert.equal((await helper('/api/admin/settings/discord')).status, 403);
});

test('it links to an invitation with everything the bot needs', async () => {
    process.env.AUTH_DISCORD_TOKEN = 'secret-token';
    const data = await look(OWN);
    const query = new URL(data.invite).searchParams;
    assert.deepEqual([query.get('client_id'), query.get('scope')], ['42', 'bot applications.commands']);
    const asked = BigInt(query.get('permissions'));
    assert.equal(asked & 1n << 3n, 0n); // never Administrator
    assert.ok(asked & 1n << 28n && asked & 1n << 51n);
    const [real, own] = data.servers;
    assert.deepEqual(real.missing, []); // an administrator can do everything
    assert.ok(own.missing.includes('Manage Channels') && !own.missing.includes('Send Messages'));
    assert.equal(new URL(own.invite).searchParams.get('guild_id'), OWN);
    assert.deepEqual(data.channels.map((channel) => channel.name), ['general', 'photos']);
    assert.equal(data.reads, true);
    assert.equal(data.redirect, 'https://example.test/auth/discord/authenticate');
    assert.doesNotMatch(JSON.stringify(data), /secret-token/);
    assert.deepEqual((await look('123')).channels, []); // not a server the bot is in
});

test('a development copy does not offer the real server', async () => {
    Object.assign(process.env, { DISCORD_MODE: 'test', LIVE_DISCORD_SERVER_ID: LIVE });
    assert.deepEqual((await look(LIVE)).servers.map((server) => server.id), [OWN]);
});

test('it says when Discord refuses the token', async (t) => {
    t.mock.method(console, 'error', () => {});
    status = 401;
    assert.match((await look()).error, /does not accept the bot token/);
    status = 500;
    assert.match((await look()).error, /did not answer/);
    status = null;
});
