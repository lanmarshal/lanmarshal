const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, db } = require('./helpers');
const rooms = require('../webapp/lib/discord_rooms');
const warning = require('../webapp/lib/discord_warning');

const realFetch = globalThis.fetch;
let app, gathering, staff, people, channels, roles, calls, inVoice, whereabouts, refuse, next = 0;
const discordID = (i) => `10000000000000000${i}`;

test.before(async () => {
    app = await startApp();
    gathering = await db.Gathering.create({ name: 'LAN', visible: true, date_start: new Date(), date_stop: new Date(Date.now() + 86400000) });
    people = [];
    for (let i = 0; i < 9; i++) people.push(await db.User.create({ name: `P${i}`, steamID: String(i) }));
    staff = await app.visitor({ siteUID: people[8].id, isStaff: true });
    // P0 and P1 allow moving, P2 doesn't, and P3 to P7 aren't linked.
    for (const [i, may_move] of [[0, true], [1, true], [2, false], [8, false]]) await db.DiscordLink.create({ user_id: people[i].id, discord_id: discordID(i), name: `d${i}`, may_move });
});
test.after(() => { globalThis.fetch = realFetch; return app.close(); });
test.beforeEach(async () => {
    Object.assign(process.env, { AUTH_DISCORD_TOKEN: 'secret', DISCORD_SERVER_ID: '900000000000000001' });
    await db.DiscordRoom.destroy({ where: {} });
    await db.DiscordMove.destroy({ where: {} });
    await db.DiscordRoleMember.destroy({ where: {} });
    channels = new Map(); roles = new Map(); calls = []; inVoice = new Set([discordID(0)]); whereabouts = new Map(); refuse = null;
    globalThis.fetch = async (url, options) => {
        const { hostname, pathname } = new URL(url);
        if (hostname === '127.0.0.1') return realFetch(url, options);
        assert.equal(options.headers.Authorization, 'Bot secret');
        const path = pathname.replace('/api/v10', '');
        const body = options.body && JSON.parse(options.body);
        const call = { method: options.method, path, body };
        const refused = refuse?.(call);
        if (refused) return Response.json(refused.body || {}, { status: refused.status });
        calls.push(call);
        if (path === '/guilds/900000000000000001/channels' && options.method === 'GET') return Response.json([...channels].map(([id, channel]) => ({ id, position: 0, ...channel })));
        if (path === '/guilds/900000000000000001/channels' && options.method === 'PATCH') { for (const { id, position } of body) channels.get(id).position = position; return new Response(null, { status: 204 }); }
        if (path.startsWith('/guilds/900000000000000001/channels')) { const id = String(500000000000000000n + BigInt(++next)); channels.set(id, body); return Response.json({ id }); }
        if (path.endsWith('/soundboard-sounds')) return Response.json(options.method === 'GET' ? { items: soundboard } : { sound_id: 'ours' });
        if (path.includes('/soundboard-sounds/')) { removed.push(path.split('/').pop()); return new Response(null, { status: 204 }); }
        if (path === '/users/@me') return Response.json({ id: 'bot' });
        if (path === '/soundboard-default-sounds') return Response.json([{ name: 'quack', sound_id: 'duck' }, { name: 'sad horn', sound_id: 'horn' }]);
        const [, , , part, member, , held] = path.split('/');
        if (part === 'roles' && options.method === 'POST') { const id = `r${++next}`; roles.set(id, { ...body, members: new Set() }); return Response.json({ id }); }
        if (part === 'roles') return Response.json({}, { status: roles.delete(member) ? 200 : 404 });
        if (part === 'members' && held) {
            if (!roles.has(held)) return Response.json({ code: 10011 }, { status: 404 });
            if (member === discordID(2)) return Response.json({ code: 10007 }, { status: 404 }); // P2 isn't on the server
            roles.get(held).members[options.method === 'PUT' ? 'add' : 'delete'](member);
            return Response.json({});
        }
        if (options.method === 'DELETE' && !path.includes('/messages/')) return channels.delete(path.split('/')[2]) ? Response.json({}) : Response.json({}, { status: 404 });
        if (path.includes('/messages')) return Response.json({ id: `m${++next}` });
        const person = path.split('/').pop();
        if (path.includes('/voice-states/')) return inVoice.has(person) ? Response.json({ channel_id: whereabouts.get(person) || 'lobby' }) : Response.json({}, { status: 404 });
        if (options.method === 'PATCH' && inVoice.has(person)) whereabouts.set(person, body.channel_id);
        if (options.method === 'PATCH') return inVoice.has(path.split('/').pop()) ? Response.json({}) : Response.json({ code: 40032 }, { status: 400 });
        if (path === '/users/@me/channels') return Response.json({ id: `dm-${body.recipient_id}` });
        return Response.json({});
    };
});

// A tournament where each team has the given people.
async function make(teams, changes = {}) {
    const tournament = await db.Tournament.create({ gathering_id: gathering.id, name: 'Cup *', kind: 'single', team_size: 2, visible: true, started: false, signups_open: true, date_start: new Date(), ...changes });
    for (const [t, members] of teams.entries()) {
        const team = await db.TournamentTeam.create({ tournament_id: tournament.id, name: `T${t}`, captain_id: people[members[0]].id, disabled: false });
        for (const i of members) await db.TournamentPlayer.create({ tournament_id: tournament.id, team_id: team.id, user_id: people[i].id });
    }
    const send = async (path, json = {}, visit = staff) => {
        const { status, text } = await visit(`/api/admin/tournaments/${tournament.id}${path}`, { json });
        await rooms.idle();
        return { status, ...JSON.parse(text) };
    };
    return { id: tournament.id, send };
}
const voice = () => [...channels.values()].filter((channel) => channel.type === 2).map((channel) => channel.name).sort();
const dms = () => calls.filter((call) => call.path.startsWith('/channels/dm-')).map((call) => call.path.split('/')[2]).sort();
const moves = () => calls.filter((call) => call.method === 'PATCH' && call.path.includes('/members/')).map((call) => call.path.split('/').pop()).sort();
const expire = async (id) => { await db.DiscordRoom.update({ close_at: new Date(0) }, { where: { tournament_id: id, kind: 'voice', close_at: { [require('sequelize').Op.ne]: null } } }); rooms.sync(id); await rooms.idle(); };

test('each match has two voice channels while it is played, and players are moved or told', async () => {
    const { id, send } = await make([[0, 3], [1, 4], [2, 5], [6, 7]]);
    const opened = await send('/discord', { action: 'open' });
    assert.match(opened.discord.url, /channels\/900000000000000001\/\d+/);
    assert.deepEqual([...channels.values()].map((channel) => channel.type), [4, 0]);
    await send('/discord', { action: 'open' });
    assert.equal(channels.size, 2); // not twice

    let data = await send('/start');
    assert.equal(voice().length, 4);
    assert.ok([...channels.values()].filter((channel) => channel.type === 2).every((channel) => channel.parent_id && !channel.permission_overwrites));
    assert.deepEqual(moves(), [discordID(0)]); // P1 allows it too, but isn't in voice
    assert.deepEqual(dms(), [`dm-${discordID(1)}`, `dm-${discordID(2)}`]);
    const [dm] = calls.filter((call) => call.path.startsWith('/channels/dm-'));
    assert.match(dm.body.content, /Cup \\\*.*is starting.*<#\d+>[^]*don't have to join ours[^]*https:\/\/example\.test\/tournaments/);

    // Scoring a match closes its channels a bit later, and the final opens when both teams are known.
    calls = [];
    const [one, two] = data.matches;
    await send(`/matches/${one.id}`, { teams: one.teams, scores: [1, 0] });
    assert.equal(voice().length, 4);
    await expire(id);
    assert.equal(voice().length, 2);
    data = await send(`/matches/${two.id}`, { teams: two.teams, scores: [1, 0] });
    await expire(id);
    assert.deepEqual(voice(), data.matches[2].teams.map((team) => `Match 3: ${data.teams.find((entry) => entry.id === team).name}`).sort());
    assert.deepEqual(dms(), []); // only at the start

    const results = () => calls.filter((call) => /🏆/.test(call.body?.content));
    assert.equal(results().length, 0);
    const locks = () => calls.filter((call) => call.method === 'PUT' && call.path.includes('/permissions/'));
    assert.equal(locks().length, 0);

    // A cleared score brings the match back. After the final, no voice channels are left.
    data = await send(`/matches/${data.matches[2].id}`, { teams: data.matches[2].teams, scores: [1, 0] });
    await expire(id);
    assert.deepEqual([voice(), channels.size], [[], 2]);
    const nameOf = (team) => data.teams.find((entry) => entry.id === team).name;
    const [first, second] = data.matches[2].teams;
    assert.equal(results().length, 1);
    assert.deepEqual(locks().map((call) => [call.path.split('/').pop(), BigInt(call.body.deny) >> 11n & 1n]), [['bot', 0n], ['900000000000000001', 1n]]); // the bot can still write
    assert.ok(calls.indexOf(results()[0]) < calls.indexOf(locks()[0]));
    assert.ok(results()[0].body.content.startsWith(`🏆 **${nameOf(first)}** won **Cup \\***! Congratulations!\n🥈 **${nameOf(second)}**`));
    await send(`/matches/${data.matches[2].id}`, { teams: data.matches[2].teams, scores: [0, 1] }); // corrected
    assert.deepEqual([results().length, results()[1].method], [2, 'PATCH']);
    assert.ok(results()[1].body.content.startsWith(`🏆 **${nameOf(second)}** won`));
    await send(`/matches/${data.matches[2].id}`, { teams: data.matches[2].teams, scores: null });
    assert.equal(voice().length, 2);
    assert.equal(await db.DiscordRoom.count({ where: { kind: ['winner', 'lock'] } }), 0);
    assert.deepEqual([locks().length, locks()[2].body.deny], [3, '0']);

    await send('/discord', { action: 'close' });
    assert.equal(channels.size, 4); // people are warned first
    await expire(id);
    assert.deepEqual([channels.size, await db.DiscordRoom.count()], [0, 0]);
});

test('a round robin and solo games only get the channels they need', async () => {
    const robin = await make([[0, 3], [1, 4], [2, 5], [6, 7]], { kind: 'robin' });
    await robin.send('/discord', { action: 'open' });
    await robin.send('/start');
    assert.equal(voice().length, 4); // two matches at a time, not all six
    await robin.send('/delete');
    await expire(robin.id);
    assert.equal(channels.size, 0);

    const solo = await make([[0], [1], [2]], { team_size: 1, kind: 'boiloff' });
    await solo.send('/discord', { action: 'open' });
    const { teams } = await solo.send('/start');
    assert.equal(voice().length, 1);
    await solo.send('/round', { round: 1, scores: Object.fromEntries(teams.map((team) => [team.id, 1])), through: [teams[0].id, teams[1].id] });
    assert.equal(voice().length, 1);
});

test('people go back to where they were when the channels close', async () => {
    const teams = [[0, 3], [1, 4], [2, 5], [6, 7]];
    const { id, send } = await make(teams);
    inVoice.add(discordID(1));
    whereabouts.set(discordID(1), 'bar');
    const at = (i) => whereabouts.get(discordID(i)) || 'lobby';
    await send('/discord', { action: 'open' });
    await send('/start');
    assert.ok(channels.has(at(0)) && channels.has(at(1)));

    // Stopping closes the channels after a warning. P1 went somewhere else in the meantime, and stays there.
    whereabouts.set(discordID(1), 'elsewhere');
    calls = [];
    await send('/reset');
    await warning.idle();
    assert.equal(voice().length, 4);
    assert.equal(calls.filter((call) => /^This channel closes <t:\d+:R>/.test(call.body?.content)).length, 4);
    await rooms.syncAll();
    await rooms.idle();
    await warning.idle();
    assert.equal(calls.filter((call) => /^This channel closes/.test(call.body?.content)).length, 4); // once
    await expire(id);
    assert.deepEqual([voice(), at(0), at(1), channels.size], [[], 'lobby', 'elsewhere', 2]);
    assert.equal(await db.DiscordMove.count(), 0);

    // From match to match, they still go back to the first channel.
    let data = await send('/start');
    const teamOf = (i) => data.teams.find((team) => team.players.some((player) => player.id === people[i].id)).id;
    for (const match of data.matches.slice(0, 2)) data = await send(`/matches/${match.id}`, { teams: match.teams, scores: match.teams[1] === teamOf(0) ? [0, 1] : [1, 0] });
    const final = at(0);
    await expire(id);
    assert.deepEqual([at(0), channels.has(final), voice().length], [final, true, 2]);
    await send('/discord', { action: 'close' });
    await expire(id);
    assert.deepEqual([at(0), at(1), channels.size], ['lobby', 'elsewhere', 0]);
});

test('players get a role that staff can mention, for as long as they are on a team', async (t) => {
    t.mock.method(console, 'error', () => {});
    const { id, send } = await make([[0, 3], [1, 2]]);
    await send('/discord', { action: 'open' });
    const all = () => [...roles.values()].map((role) => [role.name, [...role.members].sort()]);
    assert.deepEqual(all(), [['Cup *', [discordID(0), discordID(1)]]]); // P2 isn't on the server, and P3 isn't linked
    const [role] = roles.values();
    assert.deepEqual([role.permissions, role.mentionable], ['0', false]);
    calls = [];
    await rooms.syncAll();
    await rooms.idle();
    assert.equal(calls.filter((call) => call.path.includes('/roles')).length, 0); // nothing changed

    await db.TournamentPlayer.destroy({ where: { tournament_id: id, user_id: people[1].id } });
    await rooms.syncAll();
    await rooms.idle();
    assert.deepEqual(all(), [['Cup *', [discordID(0)]]]);

    // Someone deleted the role by hand: it comes back once it is needed.
    roles.clear();
    await db.TournamentPlayer.create({ tournament_id: id, team_id: (await db.TournamentTeam.findOne({ where: { tournament_id: id } })).id, user_id: people[1].id });
    for (let i = 0; i < 2; i++) { await rooms.syncAll(); await rooms.idle(); }
    assert.deepEqual(all(), [['Cup *', [discordID(0), discordID(1)]]]);
    await send('/discord', { action: 'close' });
    assert.deepEqual([roles.size, await db.DiscordRoleMember.count()], [0, 0]);
});

test('after a false start, the messages about matches go and the bot apologizes once', async () => {
    const { send } = await make([[0, 3], [1, 4]]);
    await send('/discord', { action: 'open' });
    const said = (pattern) => calls.filter((call) => call.method === 'POST' && pattern.test(call.body?.content));
    const deleted = () => calls.filter((call) => call.method === 'DELETE' && call.path.includes('/messages/')).length;
    const notices = () => db.DiscordRoom.count({ where: { kind: 'notice' } });
    await send('/start');
    assert.deepEqual([said(/is ready/).length, deleted(), await notices()], [1, 0, 1]);
    await send('/reset');
    await rooms.syncAll();
    await rooms.idle();
    assert.deepEqual([said(/false start! \*\*Cup/).length, deleted(), await notices()], [1, 1, 1]);
    assert.deepEqual(said(/false start/)[0].body.allowed_mentions, { users: [discordID(0), discordID(1)] });
    await send('/start'); // now for real: the apology goes
    assert.deepEqual([said(/is ready/).length, said(/false start/).length, deleted(), await notices()], [2, 1, 2, 1]);
    await send('/discord', { action: 'close' });
});

let soundboard = [];
const removed = [];
test('the bot joins each closing channel to play the message, unless the tournament goes on', async (t) => {
    t.mock.method(console, 'error', () => {});
    const times = { ...warning.times };
    t.after(() => Object.assign(warning.times, times));
    const { announce } = warning;
    Object.assign(warning.times, { warn: 1000, join: 1, stay: 1 });
    const joined = [];
    // A sound that the bot added earlier makes place for the new one. Someone else's stays.
    soundboard = [{ name: 'Channel closing', sound_id: 'old', user: { id: 'bot' } }, { name: 'Channel closing', sound_id: 'theirs', user: { id: 'someone' } }];
    t.after(() => { soundboard = []; });
    const rows = ['a', 'b', 'c'].map((channel_id) => ({ channel_id, close_at: new Date() }));
    const sounds = () => calls.filter((call) => call.path.endsWith('/send-soundboard-sound')).map((call) => [call.path.split('/')[2], call.body.sound_id]);
    announce(rows, (id) => joined.push(id), async (id) => id !== 'b');
    await warning.idle();
    assert.deepEqual(joined, ['a', 'c', null]);
    assert.deepEqual(sounds(), [['a', 'ours'], ['c', 'ours']]);
    assert.deepEqual(removed, ['old']);
    soundboard = [];
    assert.match(calls.find((call) => call.method === 'POST' && call.path.endsWith('/soundboard-sounds')).body.sound, /^data:audio\/mpeg;base64,.{1000}/);

    // Without permission it still leaves the channel, and next time it plays one of Discord's own sounds if it can't add ours.
    refuse = (call) => call.path.endsWith('/send-soundboard-sound') && { status: 403 };
    announce(rows.slice(0, 1), (id) => joined.push(id), async () => true);
    await warning.idle();
    assert.equal(joined.at(-1), null);
    calls = [];
    refuse = (call) => call.method === 'POST' && call.path.endsWith('/soundboard-sounds') && { status: 403 };
    announce(rows.slice(0, 1), () => {}, async () => true);
    await warning.idle();
    assert.deepEqual(sounds(), [['a', 'horn']]);

    // Starting again within the 30 seconds keeps the channels.
    Object.assign(warning.times, times);
    const { id, send } = await make([[0, 3], [1, 4]]);
    await send('/discord', { action: 'open' });
    await send('/start');
    await send('/reset');
    await send('/start');
    await expire(id);
    assert.equal(voice().length, 2);
    assert.equal(await db.DiscordRoom.count({ where: { kind: 'voice', close_at: null } }), 2);
});

test('problems with Discord never stop the tournament, and are tried again', async (t) => {
    t.mock.method(console, 'error', () => {});
    const { id, send } = await make([[0, 3], [1, 4]]);
    refuse = (call) => call.body?.type === 0 && { status: 403 };
    const failed = await send('/discord', { action: 'open' });
    assert.deepEqual([failed.status, channels.size, await db.DiscordRoom.count()], [502, 0, 0]);
    assert.match(failed.error, /Manage Channels/);
    refuse = null;
    await send('/discord', { action: 'open' });

    let slow = 1;
    refuse = (call) => (call.body?.type === 2 ? { status: 500 } : null);
    assert.equal((await send('/start')).started, true);
    assert.equal(voice().length, 0);
    assert.match(JSON.parse((await staff(`/api/admin/tournaments/${id}`)).text).discord.problem, /status 500/);
    refuse = () => (slow-- > 0 ? { status: 429, body: { retry_after: 0.01 } } : null);
    await rooms.syncAll();
    await rooms.idle();
    assert.equal(voice().length, 2);
    assert.deepEqual(dms().length, 1);
    assert.equal(JSON.parse((await staff(`/api/admin/tournaments/${id}`)).text).discord.problem, null);
});

test('without permission to move people, everyone still gets a message', async () => {
    const { send } = await make([[0, 3], [1, 4]]);
    await send('/discord', { action: 'open' });
    refuse = (call) => call.path.includes('/members/') && { status: 403 };
    await send('/start');
    assert.deepEqual([voice().length, dms().length], [2, 2]);
    assert.match((await send('/teams/0')).error, /gone/);
    const { id } = await db.Tournament.findOne({ order: [['id', 'DESC']] });
    assert.match(JSON.parse((await staff(`/api/admin/tournaments/${id}`)).text).discord.problem, /Move Members/);
});

test('staff can make channels, and so can who runs the tournament with a linked account', async () => {
    const { id, send } = await make([[0, 3], [1, 4]]);
    const guest = await app.visitor();
    assert.equal((await send('/discord', { action: 'open' }, guest)).status, 403);
    await db.CommunityTournament.create({ tournament_id: id, gathering_id: gathering.id, user_id: people[7].id, approved: true, official: false });
    const runner = await app.visitor({ siteUID: people[7].id });
    assert.match((await send('/discord', { action: 'open' }, runner)).error, /Link your Discord/);
    assert.equal(channels.size, 0);
    const unlinked = await app.visitor({ siteUID: people[7].id, isStaff: true });
    assert.ok((await send('/discord', { action: 'open' }, unlinked)).discord.url);
    await send('/discord', { action: 'close' }, unlinked);
    await db.DiscordRoom.destroy({ where: {} });
    channels.clear();
    await db.CommunityTournament.update({ user_id: people[0].id }, { where: { tournament_id: id } });
    assert.equal((await send('/discord', { action: 'open' }, await app.visitor({ siteUID: people[0].id }))).status, 200);
    process.env.DISCORD_SERVER_ID = '';
    assert.equal((await send('/discord', { action: 'open' })).status, 409);
    assert.equal(JSON.parse((await staff(`/api/admin/tournaments/${id}`)).text).discord, null);
});

test('a development copy uses the test server, and never the live one', () => {
    const { serverID } = require('../webapp/lib/discord');
    Object.assign(process.env, { DISCORD_SERVER_ID: '', LIVE_DISCORD_SERVER_ID: '900000000000000002', TEST_DISCORD_SERVER_ID: '900000000000000003' });
    assert.equal(serverID(), '900000000000000002');
    process.env.DISCORD_MODE = 'test';
    assert.equal(serverID(), '900000000000000003');
    process.env.TEST_DISCORD_SERVER_ID = '';
    assert.equal(serverID(), null);
    for (const name of ['DISCORD_MODE', 'LIVE_DISCORD_SERVER_ID', 'TEST_DISCORD_SERVER_ID']) delete process.env[name];
});

test('staff choose where the section goes, and the next one goes there too', async (t) => {
    await db.DiscordPlace.destroy({ where: {} });
    const existing = (id, name, position) => channels.set(`70000000000000000${id}`, { type: 4, name, position });
    const reset = async () => { channels.clear(); await db.DiscordRoom.destroy({ where: {} }); existing(1, 'Info', 0); existing(2, 'LAN', 1); existing(3, 'Staff', 2); existing(4, 'Archive', 7); calls = []; };
    const order = () => [...channels].filter(([, channel]) => channel.type === 4).sort(([a, one], [b, two]) => (one.position ?? 0) - (two.position ?? 0) || (a < b ? -1 : 1)).map(([, channel]) => channel.name);
    const open = async (name, place, visit) => { const made = await make([[0], [1]], { name }); return made.send('/discord', { action: 'open', place }, visit); };
    const moved = () => calls.filter((call) => call.method === 'PATCH' && call.path.endsWith('/channels')).flatMap((call) => call.body.map(({ id }) => channels.get(id).name));
    const LAN = '700000000000000002';

    await reset();
    await open('One');
    assert.deepEqual(order(), ['Info', 'LAN', 'Staff', 'Archive', 'One']);
    await open('Two', 'top');
    assert.deepEqual(order()[0], 'Two');

    await reset();
    await open('One', LAN);
    assert.deepEqual(order(), ['Info', 'LAN', 'One', 'Staff', 'Archive']);
    assert.deepEqual(moved(), ['One', 'Staff']); // the rest stays as it was
    await open('Two'); // remembered, and after the one that is there
    assert.deepEqual(order(), ['Info', 'LAN', 'One', 'Two', 'Staff', 'Archive']);
    const [oneID] = [...channels].find(([, channel]) => channel.name === 'One' && channel.type === 4);
    await open('Three', oneID);
    assert.deepEqual(order(), ['Info', 'LAN', 'One', 'Three', 'Two', 'Staff', 'Archive']);

    // Whoever runs their own tournament can't choose, or see what sections there are.
    const own = await make([[0], [1]], { name: 'Own' });
    await db.CommunityTournament.create({ tournament_id: own.id, gathering_id: gathering.id, user_id: people[2].id, approved: true, official: false });
    const runner = await app.visitor({ siteUID: people[2].id });
    const list = `/api/admin/tournaments/${own.id}/discord/places`;
    assert.equal((await runner(list)).status, 403);
    const { sections, place } = JSON.parse((await staff(list)).text);
    assert.deepEqual([sections.map((section) => section.name), place], [order(), oneID]);
    await own.send('/discord', { action: 'open', place: 'top' }, runner);
    assert.equal(order()[3], 'Own');

    // The channels are made even when they can't be moved, or the section is gone.
    t.mock.method(console, 'error', () => {});
    await reset();
    refuse = (call) => call.method === 'PATCH' && call.path.endsWith('/channels') && { status: 403 };
    const stuck = await open('Stuck', LAN);
    assert.ok(stuck.discord.url);
    assert.match(stuck.discord.problem, /could not put them in the right place/);
    refuse = null;
    assert.match((await open('Lost', '700000000000000009')).discord.problem, /right place/);
    assert.equal(JSON.parse((await staff(list)).text).place, 'bottom'); // the remembered one is gone
    await db.DiscordPlace.destroy({ where: {} });
});
