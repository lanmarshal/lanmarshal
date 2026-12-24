const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startApp, db } = require('./helpers');
const { readCard, buildMessage, permissionsIn } = require('../webapp/lib/announcements');
const { findIdeas, textOf } = require('../webapp/lib/announcement_ideas');

const { sendDue, sendScheduled, findInterrupted } = require('../webapp/lib/announcement_timer');

const realFetch = globalThis.fetch;
const SERVER = '900000000000000001', NEWS = '900000000000000010', QUIET = '900000000000000011', SECRET = '900000000000000012', PLAYERS = '900000000000000020', CLOSED = '900000000000000021', BOT = '900000000000000030';
const VIEW = 1 << 10, SEND = 1 << 11, EMBED = 1 << 14, ATTACH = 1 << 15, EVERYONE = 1 << 17;
let app, gathering, people, admin, helper, visitor, calls, refuse, whileSending, down, botRights;

test.before(async () => {
    app = await startApp();
    gathering = await db.Gathering.create({ name: 'LAN *26*', visible: true, date_start: new Date(Date.now() + 5 * 86400000), date_stop: new Date(Date.now() + 7 * 86400000), city: 'Town' });
    people = [];
    for (const name of ['Boss', 'ZX', 'Nora']) people.push(await db.User.create({ name, steamID: name }));
    admin = await app.visitor({ siteUID: people[0].id, steamID: '1', isAdmin: true });
    helper = await app.visitor({ siteUID: people[1].id, steamID: '2' });
    visitor = await app.visitor({ siteUID: people[2].id, steamID: '3' });
});
test.after(() => { globalThis.fetch = realFetch; return app.close(); });
test.beforeEach(async () => {
    Object.assign(process.env, { AUTH_DISCORD_TOKEN: 'secret', DISCORD_SERVER_ID: SERVER });
    await db.DiscordAnnouncer.destroy({ where: {} });
    await db.DiscordAnnouncement.destroy({ where: {} });
    await db.DiscordScheduled.destroy({ where: {} });
    calls = []; refuse = null; whileSending = null; down = false; botRights = VIEW | SEND | EMBED | ATTACH;
    globalThis.fetch = async (url, options) => {
        const { hostname, pathname } = new URL(url);
        if (hostname === '127.0.0.1') return realFetch(url, options);
        assert.equal(hostname, 'discord.com');
        const place = pathname.replace('/api/v10', '');
        if (down) return Response.json({}, { status: 503 });
        if (options.method === 'GET') return Response.json({
            '/users/@me': { id: BOT },
            [`/guilds/${SERVER}/members/${BOT}`]: { roles: ['r-bot'] },
            [`/guilds/${SERVER}/roles`]: [
                { id: SERVER, name: '@everyone', permissions: String(VIEW), position: 0 }, { id: 'r-bot', name: 'Bot', permissions: String(botRights), managed: true, position: 3 },
                { id: PLAYERS, name: 'Players', permissions: '0', mentionable: true, position: 1 }, { id: CLOSED, name: 'Closed', permissions: '0', mentionable: false, position: 2 },
            ],
            [`/guilds/${SERVER}/channels`]: [
                { id: QUIET, name: 'rules', type: 0, position: 2, permission_overwrites: [{ id: SERVER, allow: '0', deny: String(SEND) }, { id: 'r-bot', allow: '0', deny: String(SEND) }] },
                { id: NEWS, name: 'news', type: 5, position: 1, parent_id: 's' }, { id: 's', name: 'Info', type: 4, position: 0 }, { id: 'v', name: 'Voice', type: 2, position: 0 },
                { id: SECRET, name: 'secret', type: 0, position: 3, permission_overwrites: [{ id: 'r-bot', allow: '0', deny: String(VIEW) }] },
            ],
        }[place]);
        const call = { method: options.method, place, body: options.body instanceof FormData ? JSON.parse(options.body.get('payload_json')) : options.body && JSON.parse(options.body), file: options.body instanceof FormData ? options.body.get('files[0]') : null };
        calls.push(call);
        await whileSending?.();
        if (refuse) return Response.json({}, { status: refuse });
        return options.method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json({ id: 'm1' });
    };
});

const parse = ({ status, text }) => ({ status, ...JSON.parse(text) });
async function send(visit, data, picture, url = '/api/admin/announce') {
    const form = new FormData();
    form.set('data', JSON.stringify(data));
    if (picture) form.set('picture', picture, 'x.png');
    return parse(await visit(url, { form }));
}
const card = { title: 'Hi', description: 'All @everyone' };
const pictures = () => fs.readdirSync(path.resolve('gallery', 'announcements'));

test('admins decide who else can use the page', async () => {
    assert.equal((await helper('/admin/announce')).status, 302);
    assert.equal((await helper('/api/admin/announce/places')).status, 403);
    assert.equal((await send(helper, { channel: NEWS, card })).status, 403);

    const give = (visit, allowed) => visit('/api/admin/announce/people', { json: { user_id: people[1].id, allowed } });
    assert.equal((await give(helper, true)).status, 403);
    const { people: list } = parse(await give(admin, true));
    assert.deepEqual(list.filter((user) => user.allowed).map((user) => user.name), ['ZX']);

    const page = await helper('/admin/announce');
    assert.equal(page.status, 200);
    assert.match(page.text, /href="\/admin\/announce"/); // in their menu
    assert.doesNotMatch(page.text, /access_list|"people":\[\{|href="\/admin\/users"/);
    assert.match((await admin('/admin/announce')).text, /access_list/);
    for (const [, code] of page.text.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) assert.doesNotThrow(() => new vm.Script(code));

    assert.equal((await give(helper, true)).status, 403); // they can't pass it on
    assert.equal((await helper('/admin/users')).status, 302); // and get nothing else
    assert.equal((await send(helper, { channel: NEWS, card })).status, 200);
    await give(admin, false);
    assert.equal((await send(helper, { channel: NEWS, card })).status, 403);
    assert.equal((await visitor('/admin/announce')).status, 302);
});

test('lists the channels where the bot can post, and who it can notify', async () => {
    const { channels, roles } = parse(await admin('/api/admin/announce/places'));
    assert.deepEqual(channels.map(({ name, section, missing, ping }) => [name, section, missing, ping]), [['rules', '', ['Send Messages'], false], ['news', 'Info', [], false]]);
    assert.deepEqual(roles.map((role) => role.name), ['Closed', 'Players']);

    delete process.env.AUTH_DISCORD_TOKEN;
    const { status, error } = parse(await admin('/api/admin/announce/places'));
    assert.equal(status, 503);
    assert.match(error, /not set up/);
});

test("follows Discord's order for permissions", () => {
    const roles = [{ id: 's', permissions: '1' }, { id: 'a', permissions: '2' }, { id: 'b', permissions: '4' }];
    const who = { server: 's', member_id: 'me', held: ['a'], roles };
    const rule = (id, allow, deny) => ({ id, allow: String(allow), deny: String(deny) });
    assert.equal(permissionsIn({}, who), 3n);
    assert.equal(permissionsIn({ permission_overwrites: [rule('s', 8, 2), rule('a', 2, 8), rule('b', 16, 1), rule('me', 32, 1)] }, who), 34n);
    assert.equal(permissionsIn({ permission_overwrites: [rule('s', 0, 1024)] }, { ...who, roles: [{ id: 'a', permissions: '8' }] }), ~0n); // administrators
});

test('posts a card, and only notifies who was chosen', async () => {
    const { status, sent } = await send(admin, { channel: NEWS, topic: 'signup-1', card: { ...card, color: '#00ff00', fields: [{ name: 'When', value: 'Now', inline: true }, {}], buttons: [{ label: 'Go', url: 'https://example.com' }] } });
    assert.equal(status, 200);
    assert.deepEqual([sent[0].channel, sent[0].by, sent[0].topic, sent[0].link], ['news', 'Boss', 'signup-1', `https://discord.com/channels/${SERVER}/${NEWS}/m1`]);
    assert.equal(calls[0].place, `/channels/${NEWS}/messages`);
    assert.equal(calls[0].body.content, '');
    assert.deepEqual(calls[0].body.allowed_mentions, { parse: [], roles: [] });
    assert.deepEqual(calls[0].body.embeds, [{ title: 'Hi', description: 'All @everyone', color: 0x00ff00, fields: [{ name: 'When', value: 'Now', inline: true }] }]);
    assert.deepEqual(calls[0].body.components[0].components, [{ type: 2, style: 5, label: 'Go', url: 'https://example.com' }]);

    assert.equal((await send(admin, { channel: NEWS, card, ping: PLAYERS })).status, 200);
    assert.equal(calls[1].body.content, `<@&${PLAYERS}>`);
    assert.deepEqual(calls[1].body.allowed_mentions, { parse: [], roles: [PLAYERS] });

    // Without the permission it would look like a mention, but notify nobody.
    for (const ping of ['everyone', CLOSED]) assert.match((await send(admin, { channel: NEWS, card, ping })).error, /can't notify/);
    assert.equal((await send(admin, { channel: NEWS, card, ping: 'nobody' })).status, 400);
    botRights |= EVERYONE;
    assert.equal((await send(admin, { channel: NEWS, card: { ...card, text: 'Look!' }, ping: 'here' })).status, 200);
    assert.equal(calls[2].body.content, '@here Look!');
    assert.deepEqual(calls[2].body.allowed_mentions, { parse: ['everyone'], roles: [] });

    assert.match((await send(admin, { channel: QUIET, card })).error, /Send Messages/);
    assert.equal((await send(admin, { channel: SECRET, card })).status, 400);
    assert.equal(calls.length, 3);
});

test('checks a card before it goes to Discord', () => {
    for (const [bad, message] of [
        [{}, /still empty/], [null, /still empty/], [{ title: 'x'.repeat(257) }, /256/], [{ title: 'a', url: 'javascript:alert(1)' }, /https/],
        [{ title: 'a', image: 'nope' }, /https/], [{ title: 'a', fields: [{ name: 'b' }] }, /name and a text/], [{ title: 'a', buttons: [{ label: 'b' }] }, /text and a link/],
        [{ title: 'a', buttons: Array(6).fill({ label: 'b', url: 'https://a.b' }) }, /5 buttons/], [{ description: 'x'.repeat(4000), footer: 'x'.repeat(2010) }, /6000/],
    ]) assert.throws(() => readCard(bad), message);
    assert.equal(readCard({ title: ' a ', color: 'red', extra: 1 }).color, '#f8931f');
    assert.equal(readCard({}, true).image, ''); // only a picture is fine
});

test('uploads a picture, changes a card and deletes it', async () => {
    const png = new Blob(['picture'], { type: 'image/png' });
    assert.match((await send(admin, { channel: NEWS, card }, new Blob(['x'], { type: 'image/svg+xml' }))).error, /PNG/);
    const { sent: [first] } = await send(admin, { channel: NEWS, card }, png);
    assert.equal(calls[0].body.embeds[0].image.url, `attachment://${first.file}`);
    assert.equal(calls[0].file.name, first.file);
    assert.equal((await admin(`/admin/announce/picture/${first.file}`)).text, 'picture');
    assert.equal((await visitor(`/admin/announce/picture/${first.file}`)).status, 404);

    // The same picture again, and then without it on the first card.
    const { sent: [second] } = await send(admin, { channel: NEWS, card, file: first.file });
    assert.equal(second.file, first.file);
    const edited = await send(admin, { card: { title: 'New' } }, null, `/api/admin/announce/${first.id}`);
    assert.equal(edited.status, 200);
    assert.deepEqual([calls[2].method, calls[2].place, calls[2].body.attachments], ['PATCH', `/channels/${NEWS}/messages/m1`, []]);
    assert.deepEqual(pictures(), [first.file]); // the other card still has it
    assert.equal(edited.sent.find((row) => row.id === first.id).card.title, 'New');

    // People with access only change their own.
    await db.DiscordAnnouncer.create({ user_id: people[1].id });
    assert.equal((await send(helper, { card }, null, `/api/admin/announce/${first.id}`)).status, 403);
    assert.equal((await helper(`/api/admin/announce/${first.id}/delete`, { json: {} })).status, 403);

    refuse = 500;
    assert.equal((await admin(`/api/admin/announce/${second.id}/delete`, { json: {} })).status, 502);
    assert.equal((await send(admin, { channel: NEWS, card }, png)).status, 502);
    assert.equal(pictures().length, 1); // nothing is left behind
    refuse = 404; // deleted in Discord already
    assert.match((await send(admin, { card }, null, `/api/admin/announce/${second.id}`)).error, /gone in Discord/);
    assert.equal(parse(await admin(`/api/admin/announce/${second.id}/delete`, { json: {} })).sent.length, 1);
    assert.deepEqual(pictures(), []);
});

test('sends a card later, once, and only if that still makes sense', async () => {
    await db.GatheringAdmin.findOrCreate({ where: { user_id: people[0].id, gathering_id: gathering.id } }); // the timer looks up the real roles
    const time = (minutes) => new Date(Date.now() + minutes * 60000);
    const png = new Blob(['picture'], { type: 'image/png' });
    const plan = (visit = admin, changes = {}, picture = null) => send(visit, { channel: NEWS, card, topic: 'countdown-1', ping: PLAYERS, send_at: time(60).toISOString(), ...changes }, picture);
    for (const send_at of [time(-1).toISOString(), time(600000).toISOString(), '2027-01-01', 'x']) assert.equal((await plan(admin, { send_at })).status, 400);
    assert.equal((await plan(admin, { channel: QUIET })).status, 409); // told right away, not when it is time

    const first = await plan(admin, {}, png);
    assert.equal(first.status, 200);
    assert.deepEqual([first.sent.length, first.scheduled[0].channel, first.scheduled[0].ping, first.scheduled[0].problem], [0, 'news', PLAYERS, null]);
    await sendDue();
    assert.equal(calls.length, 0);
    whileSending = async () => {
        whileSending = null;
        await sendDue(time(61)); // the next round starts while Discord is slow
        assert.equal((await admin(`/api/admin/announce/scheduled/${first.scheduled[0].id}/delete`, { json: {} })).status, 409);
    };
    await sendDue(time(61));
    await sendDue(time(62));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.content, `<@&${PLAYERS}>`);
    assert.ok(calls[0].file);
    assert.equal(await db.DiscordScheduled.count(), 0);
    const row = await db.DiscordAnnouncement.findOne();
    assert.deepEqual([row.message_id, row.topic, row.user_id, row.file], ['m1', 'countdown-1', people[0].id, first.scheduled[0].file]);

    // Discord is down for a moment, and then for too long.
    const { scheduled: [second] } = await plan();
    const now = () => db.DiscordScheduled.findByPk(second.id);
    down = true;
    await sendDue(time(61));
    assert.deepEqual([(await now()).started, (await now()).problem], [false, null]);
    await sendDue(time(95));
    assert.match((await now()).problem, /in time/);
    down = false;
    await sendDue(time(96));
    assert.equal(calls.length, 1);

    // A new time clears the problem. If posting itself fails, it may have arrived, so it isn't tried again.
    const again = (changes, visit = admin) => send(visit, { channel: NEWS, card: { title: 'New' }, send_at: time(60).toISOString(), ...changes }, null, `/api/admin/announce/scheduled/${second.id}`);
    assert.deepEqual((await again()).scheduled.map((entry) => [entry.card.title, entry.problem, entry.ping]), [['New', null, '']]);
    refuse = 500;
    await sendDue(time(61));
    await sendDue(time(62));
    assert.equal(calls.length, 2);
    assert.match((await now()).problem, /500/);
    const failed = await again({ send_at: '' });
    assert.deepEqual([failed.status, failed.error, failed.scheduled[0].problem], [502, failed.scheduled[0].problem, (await now()).problem]);
    refuse = null;

    // Without a time it goes out right away.
    const sentNow = await again({ send_at: '' });
    assert.deepEqual([sentNow.status, sentNow.scheduled.length, sentNow.sent.length], [200, 0, 2]);

    // It depends on the access of whoever scheduled it.
    await db.DiscordAnnouncer.create({ user_id: people[1].id });
    const { scheduled: [third] } = await plan(helper, {}, png);
    const { scheduled: [, fourth] } = await plan(admin, { send_at: time(90).toISOString() });
    assert.equal((await helper(`/api/admin/announce/scheduled/${fourth.id}/delete`, { json: {} })).status, 403);
    await db.DiscordAnnouncer.destroy({ where: {} });
    await sendScheduled(third.id, time(61));
    assert.match((await db.DiscordScheduled.findByPk(third.id)).problem, /no longer has access/);
    assert.equal(calls.length, 4);

    // After a restart in the middle, nobody knows if it arrived.
    await db.DiscordScheduled.update({ started: true }, { where: { id: fourth.id } });
    await findInterrupted();
    await sendDue(time(91));
    assert.equal(calls.length, 4);
    assert.match((await db.DiscordScheduled.findByPk(fourth.id)).problem, /restarted/);

    const count = pictures().length;
    assert.equal(parse(await admin(`/api/admin/announce/scheduled/${third.id}/delete`, { json: {} })).scheduled.length, 1);
    assert.equal(pictures().length, count - 1);
});

test('suggests cards about what is on the site', async () => {
    const now = new Date(), soon = (hours) => new Date(+now + hours * 3600000);
    await db.StoreItem.create({ gathering_id: gathering.id, name: 'Ticket', base_price: 40, is_seat: true, visible: true, quantity_left: 7, sale_start: soon(-1), sale_end: soon(50) }).then((item) => db.StoreItemPricing.create({ item_id: item.id, item_count: 1, price: 30, price_until: soon(20) }));
    const base = { gathering_id: gathering.id, visible: true, signups_open: true, started: false, team_size: 1, date_start: soon(100) };
    await db.Tournament.create({ ...base, name: 'Quake', kind: 'single' });
    await db.Tournament.create({ ...base, name: 'Hidden Cup', kind: 'single', visible: false });
    const full = await db.Tournament.create({ ...base, name: 'Full Cup', kind: 'single', max_teams: 1 });
    await db.TournamentTeam.create({ tournament_id: full.id, name: 'Only one', disabled: false });
    const contest = await db.Tournament.create({ ...base, name: 'Builds', kind: 'contest', started: true });
    await db.TournamentScoring.create({ tournament_id: contest.id, tries: 1, unit: 'votes', date_stop: soon(-1), vote_stop: soon(5), finished: false });
    await db.TournamentVoters.create({ tournament_id: contest.id, voters: 'anyone' });
    const race = await db.Tournament.create({ ...base, name: 'Race', kind: 'station', started: true });
    await db.TournamentScoring.create({ tournament_id: race.id, tries: 1, unit: 'points', finished: true });
    for (const [name, value] of [['Ann_1', 5], ['Bob', 9]]) {
        const team = await db.TournamentTeam.create({ tournament_id: race.id, name, disabled: false });
        await db.TournamentTry.create({ tournament_id: race.id, team_id: team.id, value, status: 'counted' });
    }
    await db.ScheduleItem.create({ gathering_id: gathering.id, title: 'Opening', kind: 'general', location: 'Stage', date_start: soon(1), visible: true, approved: true });
    await db.ScheduleItem.create({ gathering_id: gathering.id, title: 'Not approved', kind: 'general', date_start: soon(1), visible: true, approved: false });
    await db.GatheringNews.create({ gathering_id: gathering.id, title: 'Big <news>', article: '<p>One &amp; two</p><ul><li>three</li></ul>', visible: true });

    const { now: ideas, templates } = await findIdeas(gathering.id);
    const find = (name) => ideas.find((idea) => idea.name.startsWith(name))?.card;
    assert.match(find('Count down').title, /5 days until LAN \\\*26\\\*!/);
    assert.equal(find('Tickets are on sale').fields[0].value, '$30.00');
    assert.ok(find('The lower price'));
    assert.ok(find('Sign up for Quake'));
    assert.match(find('Vote in Builds').description, /even without a ticket/);
    assert.equal(find('Winner of Race').description.split('\n').slice(0, 2).join(), '🥇 **Bob**,🥈 **Ann\\_1**');
    assert.ok(find('Starting soon: Opening'));
    assert.equal(find('News').description, 'One & two\n- three');
    assert.doesNotMatch(JSON.stringify(ideas), /Hidden Cup|Not approved|Full Cup/);
    assert.equal(new Set([...ideas, ...templates].map((idea) => idea.id)).size, ideas.length + templates.length);
    for (const { card: idea } of [...ideas, ...templates]) assert.doesNotThrow(() => buildMessage(readCard(idea), ''), idea.title);
    assert.equal(textOf('a<br>b&#33; &unknown;<script>x</script>'), 'a\nb! &unknown;');

    await gathering.update({ visible: false }); // still being planned
    assert.deepEqual((await findIdeas(gathering.id)).now, []);
    await gathering.update({ visible: true });
});

test('the preview reads text like Discord, and gives tips', () => {
    const page = vm.createContext({});
    for (const file of ['discord_text.js', 'announce.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../webapp/static/js', file), 'utf8'), page);
    const call = (code) => JSON.parse(JSON.stringify(vm.runInContext(code, page)));
    const parts = (text) => call(`discordParts(${JSON.stringify(text)})`);
    assert.deepEqual(parts('a **b *c*** d'), ['a ', { type: 'strong', parts: ['b ', { type: 'em', parts: ['c'] }] }, ' d']);
    assert.deepEqual(parts('\\*x\\* snake_case_name <b>'), ['*x* snake_case_name <b>']);
    assert.deepEqual(parts('[Go](https://a.b) <t:5:R> `*x*`'), [{ type: 'link', parts: ['Go'], url: 'https://a.b' }, ' ', { type: 'time', time: 5, style: 'R' }, ' ', { type: 'code', parts: ['*x*'] }]);
    assert.deepEqual(parts('[x](javascript:alert)'), ['[x](javascript:alert)']);
    assert.deepEqual(call(`discordLines('## A\\n- b\\n> c\\n-# d\\n\\n#e')`).map((line) => line.type), ['h2', 'item', 'quote', 'small', 'line', 'line']);
    assert.equal(call('discordTime(7200, "R", 0)'), 'in 2 hours');

    const advice = (changes, ping = '') => call(`cardAdvice({ ...emptyCard(), ...${JSON.stringify(changes)} }, '${ping}', false)`).join(' ');
    assert.match(advice({ title: 'Food', description: 'At 8 pm at PLACE' }), /PLACE.*emoji.*time zone.*button.*picture/);
    assert.match(advice({ title: '🍕 Food', description: '@everyone' }), /notifies nobody/);
    assert.match(call("cardAdvice({ ...emptyCard(), title: '🎮 3 days to go' }, '', false, true)").join(' '), /sent later/);
    assert.equal(advice({ title: '🍕 Food', description: 'Now', image: 'https://a.b/c.png', buttons: [{}] }), '');
});
