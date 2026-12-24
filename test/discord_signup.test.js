const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, db } = require('./helpers');
const rooms = require('../webapp/lib/discord_rooms');
const { invited: invites } = require('../webapp/lib/discord_signup');
const { connect } = require('../webapp/lib/discord_gateway');

const realFetch = globalThis.fetch;
const GUILD = '900000000000000001', CHANNEL = '600000000000000001';
const discordID = (i) => `10000000000000000${i}`;
let app, gathering, people, calls, refuse, next = 0;

test.before(async () => {
    app = await startApp();
    gathering = await db.Gathering.create({ name: 'LAN', visible: true, date_start: new Date(), date_stop: new Date(Date.now() + 86400000) });
    people = [];
    for (let i = 0; i < 6; i++) people.push(await db.User.create({ name: `P${i}`, steamID: String(i) }));
    for (const i of [0, 1]) await db.GatheringTicket.create({ user_id: people[i].id, gathering_id: gathering.id });
    for (let i = 0; i < 5; i++) await db.DiscordLink.create({ user_id: people[i].id, discord_id: discordID(i), name: `d${i}`, may_move: false }); // P5 isn't linked
});
test.after(() => { globalThis.fetch = realFetch; return app.close(); });
test.beforeEach(async () => {
    Object.assign(process.env, { AUTH_DISCORD_TOKEN: 'secret', DISCORD_SERVER_ID: GUILD });
    await db.DiscordRoom.destroy({ where: {} });
    calls = []; refuse = null;
    globalThis.fetch = async (url, options) => {
        const { hostname, pathname } = new URL(url);
        if (hostname === '127.0.0.1') return realFetch(url, options);
        const call = { method: options.method, path: pathname.replace('/api/v10', ''), body: options.body && JSON.parse(options.body) };
        const status = refuse?.(call);
        if (status) return Response.json({}, { status });
        calls.push(call);
        return Response.json({ id: `m${++next}` });
    };
});

async function make(changes = {}) {
    const tournament = await db.Tournament.create({ gathering_id: gathering.id, name: 'Cup', kind: 'single', team_size: 3, visible: true, started: false, signups_open: true, date_start: new Date(), ...changes });
    await db.DiscordRoom.create({ tournament_id: tournament.id, kind: 'text', channel_id: CHANNEL, told: false });
    const refresh = async () => { rooms.sync(tournament.id); await rooms.idle(); };
    // What Discord is told to do when someone clicks.
    const click = async (i, custom_id, { fields, ...more } = {}, changed = {}) => {
        const before = calls.length;
        const data = { custom_id, ...more, ...fields && { components: Object.entries(fields).map(([id, value]) => ({ components: [{ custom_id: id, value }] })) } };
        await rooms.onInteraction({ id: '1', token: 'T', type: fields ? 5 : 3, guild_id: GUILD, channel_id: CHANNEL, member: { user: { id: discordID(i) } }, data, ...changed });
        await rooms.idle();
        return calls.slice(before).find((call) => call.path === '/interactions/1/T/callback')?.body;
    };
    const teams = async () => Object.fromEntries(await Promise.all((await db.TournamentTeam.findAll({ where: { tournament_id: tournament.id } })).map(async (team) => [team.name, (await db.TournamentPlayer.findAll({ where: { team_id: team.id } })).map((player) => people.findIndex(({ id }) => id === player.user_id))])));
    return { tournament, refresh, click, teams };
}
const lists = () => calls.filter((call) => call.path.startsWith(`/channels/${CHANNEL}/messages`) && call.body?.content?.startsWith('**'));
const isPrivate = (response) => (response.data.flags & 64) === 64;

test('people create, join and leave teams with buttons, by the rules of the site', async () => {
    const { tournament, refresh, click, teams } = await make({ max_teams: 2 });
    await refresh();
    assert.equal(lists().length, 1);
    assert.deepEqual(lists()[0].body.components.map((entry) => entry.components.map((button) => button.custom_id)), [['create', 'join', 'looking', 'leave'], ['invite', 'choose']]);
    assert.ok(calls.some((call) => call.method === 'PUT' && call.path.includes('/messages/pins/')));
    await refresh();
    assert.equal(lists().length, 1); // nothing changed

    const unlinked = await click(5, 'create');
    assert.match(unlinked.data.content, /link your Discord/i);
    assert.match(unlinked.data.components[0].components[0].url, /^https:\/\/example\.test\/profile/);
    assert.match((await click(2, 'create')).data.content, /need a ticket/);
    assert.equal((await click(0, 'create')).type, 9);
    const made = await click(0, 'create', { fields: { name: 'Al*pha', password: 'pw' } });
    assert.ok(isPrivate(made));
    assert.match(made.data.content, /captain of \*\*Al\\\*pha/);
    assert.equal(lists().at(-1).method, 'PATCH');
    assert.match(lists().at(-1).body.content, /Al\\\*pha\*\* 🔒 \(1 of 3\) P0/);
    assert.match((await click(0, 'create')).data.content, /already on a team/);
    assert.match((await click(1, 'create', { fields: { name: 'AL*PHA', password: '' } })).data.content, /already a team with that name/);

    const [{ options }] = (await click(2, 'join')).data.components[0].components;
    assert.deepEqual([options.length, options[0].description], [1, '1 of 3, needs a password']);
    const pick = { values: [options[0].value] };
    const asked = await click(2, 'pick:0', pick);
    assert.deepEqual([asked.type, asked.data.custom_id], [9, `password:${options[0].value}`]);
    assert.match((await click(2, asked.data.custom_id, { fields: { password: 'wrong' } })).data.content, /not correct/);
    assert.deepEqual((await teams())['Al*pha'], [0]);
    assert.match((await click(2, asked.data.custom_id, { fields: { password: 'pw' } })).data.content, /You are now on/);
    assert.deepEqual((await teams())['Al*pha'], [0, 2]);

    await click(1, 'create', { fields: { name: 'Beta', password: '' } });
    assert.equal(lists().at(-1).body.components[0].components[0].disabled, true); // full
    assert.equal((await click(2, 'leave')).data.components[0].components[0].custom_id, 'leave_now');
    assert.deepEqual((await teams())['Al*pha'], [0, 2]); // asked first
    await click(2, 'leave_now');
    assert.match((await click(3, 'pick:0', { values: [String((await db.TournamentTeam.findOne({ where: { name: 'Beta' } })).id)] })).data.content, /now on/);
    assert.deepEqual(await teams(), { 'Al*pha': [0], Beta: [1, 3] });

    // The buttons go when sign-ups close, and old menus stop working.
    await tournament.update({ signups_open: false });
    await refresh();
    assert.deepEqual(lists().at(-1).body.components, []);
    assert.match((await click(2, 'pick:0', pick)).data.content, /closed/);
});

test('a captain invites people, who can join without the password', async () => {
    const { click, teams } = await make({ team_size: 4 });
    assert.match((await click(3, 'invite')).data.content, /Only the captain/);
    await click(0, 'create', { fields: { name: 'Alpha', password: 'pw' } });
    assert.equal((await click(0, 'invite')).data.components[0].components[0].max_values, 3);
    const users = { ...Object.fromEntries([0, 1, 2, 5].map((i) => [discordID(i), { username: `u${i}` }])), [discordID(9)]: { username: 'robot', bot: true } };
    calls = [];
    const invitation = await click(0, 'invited', { values: [1, 2, 5, 9].map(discordID), resolved: { users } }, { application_id: 'APP' });
    assert.ok(!isPrivate(invitation));
    assert.deepEqual([invitation.data.allowed_mentions, invitation.then], [{ users: [discordID(1), discordID(2)] }, undefined]); // P5 isn't linked
    const { body: left } = calls.find((call) => call.path === '/webhooks/APP/T');
    assert.equal(left.flags & 64, 64); // only the captain sees who was left out
    assert.match(left.content, new RegExp(`<@${discordID(5)}> yet, because they haven't linked[^]*bots`));
    assert.match((await click(0, 'invited', { values: [discordID(1)], resolved: { users } })).data.content, /few minutes ago/);

    const [one] = invitation.data.components[0].components;
    const message = { message: invitation.data };
    assert.match((await click(3, one.custom_id, {}, message)).data.content, /someone else/);
    const accepted = await click(1, one.custom_id, {}, message);
    assert.deepEqual([accepted.type, accepted.data.components[0].components.length], [7, 1]); // the other can still join
    assert.match(accepted.data.content, /joined \*\*Alpha/);
    assert.deepEqual(await teams(), { Alpha: [0, 1] });
});

test('people look for a team, and a captain adds them', async () => {
    const { tournament, click, teams } = await make({ team_size: 3 });
    const looking = () => lists().at(-1).body.content.match(/Looking for a team\*\* \((\d+)\): (.*)/)?.slice(1);
    assert.match((await click(2, 'looking')).data.content, /now on the list/); // without a ticket
    await click(3, 'looking');
    await click(4, 'looking');
    assert.deepEqual(looking(), ['3', 'P2, P3, P4']);
    assert.equal((await click(4, 'looking')).data.components[0].components[0].custom_id, 'looking_stop');
    await click(4, 'looking_stop');
    assert.deepEqual(looking(), ['2', 'P2, P3']);

    assert.match((await click(3, 'choose')).data.content, /Only the captain/);
    await click(0, 'create', { fields: { name: 'Alpha', password: 'pw' } });
    assert.match((await click(0, 'looking')).data.content, /already on a team/);
    const [menu] = (await click(0, 'choose')).data.components[0].components;
    assert.deepEqual([menu.max_values, menu.options.map((option) => option.label)], [2, ['P2', 'P3']]);
    calls = [];
    const reply = await click(0, menu.custom_id, { values: [menu.options[0].value, String(people[4].id)] });
    assert.match(reply.data.content, /Added to your team: \*\*P2\*\*\.\nThey are no longer looking/);
    assert.deepEqual(calls.filter((call) => call.path === '/users/@me/channels').map((call) => call.body.recipient_id), [discordID(2)]);
    assert.ok(calls.some((call) => /P0\*\* added you to \*\*Alpha/.test(call.body?.content)));
    assert.deepEqual([await teams(), looking()], [{ Alpha: [0, 2] }, ['1', 'P3']]);
    assert.match((await click(3, 'chosen:0', { values: [String(people[3].id)] })).data.content, /Only the captain/);

    // Joining a team takes someone off the list, and a very long list still fits.
    await click(1, 'create', { fields: { name: 'Beta', password: '' } });
    await click(3, 'pick:0', { values: [String((await db.TournamentTeam.findOne({ where: { name: 'Beta', tournament_id: tournament.id } })).id)] });
    assert.equal(looking(), undefined);
    for (let i = 0; i < 40; i++) await db.TournamentLooking.create({ tournament_id: tournament.id, user_id: (await db.User.create({ name: `${'*'.repeat(25)}${i}` })).id });
    await click(4, 'looking');
    assert.ok(lists().at(-1).body.content.length <= 2000);
    assert.match(looking()[1], /and \d+ more/);
});

test('/invite asks one person, and kindly declines if that is not possible', async () => {
    invites.clear();
    const { click, teams } = await make();
    const users = { ...Object.fromEntries([0, 1, 2, 3, 5].map((i) => [discordID(i), { username: `u${i}` }])), [discordID(9)]: { username: 'robot', bot: true } };
    const invite = async (from, to) => {
        calls = [];
        await rooms.onInteraction({ id: '1', token: 'T', type: 2, guild_id: GUILD, channel_id: CHANNEL, member: { user: { id: discordID(from) } }, data: { name: 'invite', options: [{ name: 'player', type: 6, value: discordID(to) }], resolved: { users } } });
        return calls[0].body;
    };
    const declined = async (from, to, reason) => { const response = await invite(from, to); assert.ok(isPrivate(response)); assert.match(response.data.content, reason); assert.deepEqual(response.data.allowed_mentions, { parse: [] }); };
    await declined(0, 1, /Only the captain/);
    await click(0, 'create', { fields: { name: 'Alpha', password: 'pw' } });
    await click(1, 'create', { fields: { name: 'Beta' } });
    await declined(5, 1, /link your Discord/i);
    await declined(0, 5, /Sorry.*haven't linked.*sending them a private message/);
    const dms = () => calls.filter((call) => call.path.startsWith('/channels/m') && call.body?.content);
    assert.equal(dms().length, 1);
    assert.match(dms()[0].body.content, /Alpha\*\* for \*\*Cup[^]*https:\/\/example\.test\/profile[^]*Link Discord[^]*<#600000000000000001>/);
    await declined(0, 5, /few minutes ago/);
    assert.equal(dms().length, 0); // not again
    invites.clear();
    refuse = (call) => call.path === '/users/@me/channels' && 403;
    await declined(0, 5, /haven't linked/);
    assert.match(calls.at(-1).body.content, /couldn't send a private message/);
    await declined(0, 5, /haven't linked.*sending them/); // it didn't arrive, so it tries again
    refuse = null;
    await declined(0, 0, /your own team/);
    await declined(0, 1, /already on a team/);
    await declined(0, 9, /bots/);
    const invitation = await invite(0, 2);
    assert.ok(!isPrivate(invitation));
    assert.deepEqual(invitation.data.allowed_mentions, { users: [discordID(2)] });
    assert.match(dms()[0].body.content, /Alpha[^]*click your \*\*Join\*\* button/);
    await declined(0, 2, /few minutes ago/);
    await click(2, invitation.data.components[0].components[0].custom_id, {}, { message: invitation.data });
    assert.deepEqual(await teams(), { Alpha: [0, 2], Beta: [1] });
});

test('solo tournaments only need one click, and clicks elsewhere are left to other copies of the site', async () => {
    const { tournament, click, teams, refresh } = await make({ team_size: 1 });
    assert.equal(await click(0, 'create', {}, { guild_id: '900000000000000009' }), undefined);
    assert.equal(await click(0, 'create', {}, { channel_id: '600000000000000009' }), undefined);
    assert.match((await click(0, 'create')).data.content, /signed up/);
    assert.deepEqual(await teams(), { P0: [0] });
    assert.deepEqual(lists().at(-1).body.components[0].components.map((button) => button.label), ['Sign Up', 'Withdraw']);
    assert.match((await click(1, 'constructor')).data.content, /no longer works/);
    await tournament.update({ visible: false });
    assert.match((await click(1, 'create')).data.content, /not open yet/);

    // Someone deleted the list: it comes back.
    await tournament.update({ visible: true, name: 'Other', max_teams: 9 });
    refuse = (call) => call.method === 'PATCH' && 404;
    const before = lists().length;
    await refresh();
    assert.equal(lists()[before].method, 'POST');
});

test('the rules are pinned, follow changes, and can be asked for with /rules', async () => {
    const { tournament, refresh } = await make({ name: 'Cup *', description: 'Be nice.\nhttps://example.test/a_b_c @everyone' });
    const posts = () => calls.filter((call) => call.body?.content?.startsWith('**Rules'));
    await refresh();
    assert.equal(posts().length, 1);
    assert.equal(posts()[0].body.content, '**Rules of Cup \\***\nBe nice.\nhttps://example.test/a_b_c @everyone');
    assert.deepEqual(posts()[0].body.allowed_mentions, { parse: [] });
    assert.ok(calls.indexOf(posts()[0]) < calls.indexOf(lists().find((call) => /Teams/.test(call.body.content))));
    assert.equal(calls.filter((call) => call.method === 'PUT').length, 2); // both are pinned
    await tournament.update({ description: 'x'.repeat(5000) });
    await refresh();
    await refresh();
    assert.deepEqual([posts().length, posts()[1].method], [2, 'PATCH']);
    assert.ok(posts()[1].body.content.length <= 2000);
    assert.match(posts()[1].body.content, /Read the rest on https:\/\/example\.test\/tournaments\/\d+$/);

    // Nobody needs a linked account for this.
    const ask = async (channel_id, guild_id = GUILD) => {
        calls = [];
        await rooms.onInteraction({ id: '1', token: 'T', type: 2, guild_id, channel_id, member: { user: { id: discordID(5) } }, data: { name: 'rules' } });
        return calls[0]?.body.data;
    };
    await tournament.update({ description: 'Short' });
    const reply = await ask(CHANNEL);
    assert.match(reply.content, /Short$/);
    assert.equal(reply.flags & 64, 64); // only they see it
    assert.match((await ask('600000000000000009')).content, /Use this in the channel of a tournament/);
    assert.equal(await ask(CHANNEL, '900000000000000009'), undefined);
    await tournament.update({ description: '' });
    assert.match((await ask(CHANNEL)).content, /no rules yet/);

    calls = [];
    await rooms.addCommands();
    assert.deepEqual(calls.slice(1).map((call) => [call.method, call.path.replace(/m\d+/, 'ID'), call.body.name]), ['rules', 'info', 'invite'].map((name) => ['POST', `/applications/ID/guilds/${GUILD}/commands`, name]));
});

test('/info elsewhere privately explains what the bot can do', async () => {
    const ask = async () => {
        calls = [];
        await rooms.onInteraction({ id: '1', token: 'T', type: 2, guild_id: GUILD, channel_id: '600000000000000009', member: { user: { id: discordID(5) } }, data: { name: 'info' } });
        const { flags, embeds: [card] } = calls[0].body.data;
        assert.equal(flags & 64, 64);
        assert.ok(card.fields.every(({ value }) => value && value.length <= 1024));
        return card;
    };
    assert.match((await ask()).fields[0].value, /none right now/);
    const { tournament } = await make();
    const card = await ask();
    assert.equal(card.fields[0].value, `<#${CHANNEL}>`);
    assert.match(JSON.stringify(card), /\/rules.*\/invite.*example\.test\/profile#discord/);
    await tournament.update({ visible: false }); // hidden ones aren't given away
    assert.match((await ask()).fields[0].value, /none right now/);
});

test('/info shows a card about the tournament', async () => {
    const { tournament, click } = await make({ name: 'Cup *', game: 'Quake', description: 'r'.repeat(5000), max_teams: 8 });
    const ask = async () => {
        calls = [];
        await rooms.onInteraction({ id: '1', token: 'T', type: 2, guild_id: GUILD, channel_id: CHANNEL, member: { user: { id: discordID(5) } }, data: { name: 'info' } });
        const { flags, embeds: [card] } = calls[0].body.data;
        assert.equal(flags, undefined); // everyone sees it
        const size = [card.title, card.description, card.author?.name, ...card.fields.flatMap(({ name, value }) => [name, value])].join('').length;
        assert.ok(size <= 6000 && card.fields.every(({ value }) => value && value.length <= 1024)); // Discord's limits
        return { card, about: Object.fromEntries(card.fields.map(({ name, value }) => [name.replace(/^\S+ /, ''), value])) };
    };
    const { card, about } = await ask();
    assert.deepEqual([card.title, card.url, card.author.name], ['Cup \\*', `https://example.test/tournaments/${tournament.id}`, 'Quake']);
    assert.match(card.description, /…\n\[Read the rest\]/);
    assert.match(about.Starts, /^<t:\d{10}:F>\n<t:\d{10}:R>$/);
    assert.deepEqual([about.Status, about.Teams, about.Prediction, about['Fuel gauge']], ['Sign-ups open', '0 of 8 signed up\n3 players each', undefined, undefined]);

    await click(0, 'create', { fields: { name: 'Alpha' } });
    await click(1, 'create', { fields: { name: 'Beta' } });
    for (const [i, mg] of [[0, 160], [1, 900], [1, 200], [4, 5000]]) await db.CaffeineEntry.create({ gathering_id: gathering.id, user_id: people[i].id, name: 'Cola', oz: 12, quantity: 1, mg });
    const later = (await ask()).about;
    assert.match(later.Prediction, /\*\*(Alpha|Beta)\*\* wins/);
    assert.match(later['Fuel gauge'], /\*\*1,260 mg\*\*.*\*\*P1\*\* with 1,100 mg/); // only the players count
});

test('a long list of teams still fits in a message', async () => {
    const { tournament, refresh } = await make();
    for (let i = 0; i < 60; i++) await db.TournamentTeam.create({ tournament_id: tournament.id, name: `${'*'.repeat(50)}${i}`, disabled: false });
    await refresh();
    const { content } = lists().at(-1).body;
    assert.ok(content.length <= 2000);
    assert.match(content, /and \d+ more on https/);
});

test('the bot stays connected, and starts over when the connection is lost', async (t) => {
    const sockets = [];
    t.mock.method(console, 'log', () => {});
    const errors = t.mock.method(console, 'error', () => {}).mock;
    const realSocket = globalThis.WebSocket;
    globalThis.WebSocket = class extends EventTarget {
        static OPEN = 1;
        readyState = 1; sent = [];
        constructor() { super(); sockets.push(this); }
        send(text) { this.sent.push(JSON.parse(text)); }
        close() { this.closed = true; }
        get(message) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) })); }
        lose(code) { this.dispatchEvent(Object.assign(new Event('close'), { code })); }
    };
    t.after(() => { globalThis.WebSocket = realSocket; });
    const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
    const clicks = [];
    const { stop, join } = connect((click) => clicks.push(click), { firstWait: 5 });
    sockets[0].get({ op: 10, d: { heartbeat_interval: 20 } });
    assert.deepEqual([sockets[0].sent[0].op, sockets[0].sent[0].d.token, sockets[0].sent[0].d.presence.status], [2, 'secret', 'online']);
    sockets[0].get({ op: 0, s: 7, t: 'INTERACTION_CREATE', d: { id: 'x' } });
    assert.deepEqual(clicks, [{ id: 'x' }]);
    join('G', 'C');
    assert.deepEqual([sockets[0].sent[1].op, sockets[0].sent[1].d.channel_id], [4, 'C']);
    await pause(30);
    assert.deepEqual(sockets[0].sent[2], { op: 1, d: 7 });
    await pause(60); // no answer to that, so the connection is dead
    assert.ok(sockets[0].closed);
    assert.equal(sockets.length, 2);
    sockets[1].lose(4004); // the token is wrong: trying again can't help
    await pause(40);
    assert.equal(sockets.length, 2);
    assert.match(errors.calls.at(-1).arguments[0], /AUTH_DISCORD_TOKEN/);
    stop();
});
