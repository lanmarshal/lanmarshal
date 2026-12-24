const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, db } = require('./helpers');
const { findIdeas } = require('../webapp/lib/announcement_ideas');
const { infoCard } = require('../webapp/lib/discord_info');

const HOUR = 3600000;
let app, gathering, staff, guest, player, user, yes, maybe, elsewhere;
const settings = { name: 'Cup', game: 'RL', kind: 'single', team_size: 1, max_teams: '', date_start: new Date(Date.now() + 5 * HOUR), signups_open: true, visible: true };
const post = async (visit, url, json = {}) => { const { status, text } = await visit(url, { json }); return { status, ...JSON.parse(text) }; };
const save = (json) => post(staff, '/api/admin/tournaments', { ...settings, ...json });
const seen = async (id) => JSON.parse((await guest(`/api/tournaments/${id}`)).text).sponsor?.company;

test.before(async () => {
    app = await startApp();
    const old = await db.Gathering.create({ name: 'Old LAN', visible: true, date_start: new Date(Date.now() - 900 * HOUR), date_stop: new Date(Date.now() - 800 * HOUR) });
    gathering = await db.Gathering.create({ name: 'LAN', visible: true, date_start: new Date(Date.now() - HOUR), date_stop: new Date(Date.now() + 40 * HOUR) });
    const sponsor = async (company, status, gathering_id = gathering.id) => {
        const row = await db.Sponsors.create({ company, link: 'chairs.test', contact: 'Private person', email: 'private@example.test' });
        await db.SponsorsStatus.create({ sponsor_id: row.id, gathering_id, status });
        return row;
    };
    yes = await sponsor('Chairs </script> Inc', 4);
    maybe = await sponsor('Maybe Inc', 3);
    elsewhere = await sponsor('Old Friend Inc', 4, old.id);
    user = await db.User.create({ name: 'Nora' });
    await db.GatheringTicket.create({ user_id: user.id, gathering_id: gathering.id });
    staff = await app.visitor({ siteUID: 99, isStaff: true });
    player = await app.visitor({ siteUID: user.id });
    guest = await app.visitor();
});
test.after(() => app.close());

test('staff can only choose a sponsor that said yes to this event', async () => {
    const { text } = await staff('/admin/tournaments');
    assert.match(text, /Chairs &lt;\/script&gt; Inc<\/option>/);
    assert.doesNotMatch(text, /Maybe Inc|Old Friend Inc/);
    const before = await db.Tournament.count();
    for (const sponsor of [maybe.id, elsewhere.id, 999, 'x']) assert.equal((await save({ sponsor })).status, 400);
    assert.equal(await db.Tournament.count(), before); // nothing is half saved
    const { id } = await save({ sponsor: String(yes.id) });
    assert.equal(await seen(id), yes.company);
    assert.equal((await save({ id, sponsor: maybe.id })).status, 400);
    assert.equal(await seen(id), yes.company);
    await save({ id }); // a form without the field changes nothing
    assert.equal(await seen(id), yes.company);
    assert.equal((await save({ id, sponsor: '' })).sponsor, null);
    assert.equal(await seen(id), undefined);
});

test('visitors see the sponsor everywhere, but no contact details', async () => {
    const { id } = await save({ name: 'Sponsored Cup', sponsor: yes.id });
    for (const url of [`/tournaments/${id}`, `/api/tournaments/${id}`, '/tournaments', '/api/screen']) {
        const { status, text } = await guest(url);
        assert.equal(status, 200, url);
        assert.match(text, /Chairs/, url);
        assert.doesNotMatch(text, /[Pp]rivate|Chairs <\/script>.*<\/body>/, url);
    }
    assert.equal(JSON.parse((await guest(`/api/tournaments/${id}`)).text).sponsor.link, 'https://chairs.test/');
    const { now } = await findIdeas(gathering.id);
    assert.match(JSON.stringify(now.find((idea) => idea.name === 'Sign up for Sponsored Cup').card.fields), /Sponsored by.*Chairs/);
    assert.match(JSON.stringify((await infoCard(await db.Tournament.findByPk(id))).fields), /Sponsored by.*Chairs/);
});

test('a sponsor that changes its mind is hidden, and comes back', async () => {
    const { id } = await save({ sponsor: yes.id });
    const status = await db.SponsorsStatus.findOne({ where: { sponsor_id: yes.id } });
    await status.update({ status: 3 });
    assert.equal(await seen(id), undefined);
    assert.doesNotMatch((await guest('/tournaments')).text, /Chairs/);
    // Staff still see the choice, and saving something else keeps it.
    const { sponsor_choice: choice } = JSON.parse((await staff(`/api/admin/tournaments/${id}`)).text);
    assert.deepEqual(choice, { id: yes.id, company: yes.company, shown: false });
    assert.equal((await save({ id, name: 'Renamed', sponsor: yes.id })).status, 200);
    assert.equal((await save({ sponsor: yes.id })).status, 400); // but a new tournament can't have it
    await status.update({ status: 4 });
    assert.equal(await seen(id), yes.company);
});

test('whoever suggests a tournament cannot choose a sponsor', async () => {
    const { id } = await post(player, '/api/tournaments', { ...settings, sponsor: yes.id });
    assert.equal(await db.TournamentSponsor.count({ where: { tournament_id: id } }), 0);
    await post(staff, `/api/admin/tournaments/${id}/approve`);
    await save({ id, sponsor: yes.id });
    const mine = await post(player, '/api/tournaments', { ...settings, id, sponsor: '' });
    assert.deepEqual([mine.status, mine.sponsor.company, 'sponsor_choice' in mine], [200, yes.company, false]);
    assert.doesNotMatch((await player(`/admin/tournaments/${id}`)).text, /id="tournament_sponsor"/);
    await post(staff, `/api/admin/tournaments/${id}/delete`);
    assert.equal(await db.TournamentSponsor.count({ where: { tournament_id: id } }), 0);
});
