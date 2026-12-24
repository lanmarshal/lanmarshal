const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, db } = require('./helpers');
const settings = require('../webapp/lib/settings');

const realFetch = globalThis.fetch;
let app;
test.before(async () => {
    app = await startApp();
    await db.Gathering.create({ name: 'LAN', visible: true });
});
test.after(() => { globalThis.fetch = realFetch; return app.close(); });

test('the Discord button goes to a fresh invite, also when Discord has a problem', async (t) => {
    t.mock.method(console, 'error', () => {});
    let answer = null, asked = 0;
    globalThis.fetch = async (url, options) => {
        if (!String(url).startsWith('https://discord.com/')) return realFetch(url, options);
        asked++;
        return answer ? Response.json(answer) : Response.json({}, { status: 500 });
    };
    const visit = await app.visitor();
    await settings.set({ discord_page: '900000000000000001' });
    const later = (minutes) => t.mock.timers.tick(minutes * 60 * 1000);
    const goes = async () => (await visit('/discord')).location;
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    assert.match((await visit('/join_us')).text, /href="\/discord"/);

    // Nothing is known yet, so it goes to Discord's own page about the server.
    assert.match(await goes(), /^https:\/\/discord\.com\/widget\?id=\d+/);
    await goes();
    assert.equal(asked, 1); // not again right away
    later(2);
    const person = (username, channel_id) => ({ id: '0', username, avatar_url: 'https://cdn.discordapp.com/x', status: 'online', channel_id });
    answer = { instant_invite: 'https://discord.com/invite/abc', presence_count: 3, channels: [{ id: '2', name: 'B', position: 1 }, { id: '1', name: 'A', position: 0 }, { id: '3', name: 'Empty', position: 2 }], members: [person('Ann', '2'), person('Bob', '1'), person('Cat')] };
    await Promise.all([goes(), goes()]);
    assert.equal(asked, 2);
    assert.equal(await goes(), 'https://discord.com/invite/abc');
    const { invite, online, rooms, people } = JSON.parse((await visit('/api/discord')).text);
    assert.deepEqual([invite, online, rooms.map((room) => [room.name, room.people.map(({ name }) => name)]), people.length], [undefined, 3, [['A', ['Bob']], ['B', ['Ann']]], 3]);

    answer = null;
    later(6);
    assert.equal(await goes(), 'https://discord.com/invite/abc');
    answer = { instant_invite: 'https://evil.test/', presence_count: 0, channels: [], members: [] };
    later(2);
    assert.match(await goes(), /^https:\/\/discord\.com\/widget/);
});

test('the page can use an invite, or the server of the bot, and is gone without a Discord', async (t) => {
    t.mock.method(console, 'error', () => {});
    const seen = [];
    globalThis.fetch = async (url, options) => {
        if (!String(url).startsWith('https://discord.com/')) return realFetch(url, options);
        seen.push(new URL(url).pathname);
        if (String(url).includes('/invites/')) return Response.json({ guild: { id: '900000000000000002' }, approximate_presence_count: 12 });
        return Response.json({}, { status: 403 }); // the widget is off
    };
    const visit = await app.visitor();
    await settings.set({ discord_page: 'discord.gg/Our-LAN' });
    assert.equal((await visit('/discord')).location, 'https://discord.gg/Our-LAN');
    assert.deepEqual(JSON.parse((await visit('/api/discord')).text), { online: 12, rooms: [], people: [] });
    assert.deepEqual(seen, ['/api/v10/invites/Our-LAN', '/api/guilds/900000000000000002/widget.json']);

    await settings.set({ discord_page: '' });
    for (const url of ['/join_us', '/discord']) assert.equal((await visit(url)).location, '/');
    assert.doesNotMatch((await visit('/')).text, /join_us/);
    assert.deepEqual(JSON.parse((await visit('/api/discord')).text), {});
    process.env.LIVE_DISCORD_SERVER_ID = '900000000000000003';
    t.after(() => { delete process.env.LIVE_DISCORD_SERVER_ID; });
    assert.match((await visit('/')).text, /href="\/join_us"/);
    assert.match((await visit('/discord')).location, /widget\?id=900000000000000003/);
});
