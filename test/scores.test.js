const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startApp, db } = require('./helpers');
const { ranking, voteRanking } = require('../webapp/lib/bracket');
const { listTournaments, tournamentsOf } = require('../webapp/lib/tournaments');

let app, gathering, staff, guest;
const people = [];
const visits = [];
test.before(async () => {
    app = await startApp();
    gathering = await db.Gathering.create({ name: 'LAN', visible: true, date_start: new Date(), date_stop: new Date(Date.now() + 86400000) });
    const boss = await db.User.create({ name: 'Boss' });
    staff = await app.visitor({ siteUID: boss.id, isStaff: true });
    staff.id = boss.id;
    guest = await app.visitor();
    for (let i = 0; i < 6; i++) {
        people.push(await db.User.create({ name: `P${i}` }));
        visits.push(await app.visitor({ siteUID: people[i].id }));
        if (i < 5) await db.GatheringTicket.create({ user_id: people[i].id, gathering_id: gathering.id }); // P5 has none
    }
    await db.GatheringTicket.create({ user_id: boss.id, gathering_id: gathering.id });
});
test.after(() => app.close());

const read = ({ status, text }) => ({ status, ...JSON.parse(text) });
const post = async (visit, url, json = {}) => read(await visit(url, { json }));
const settings = { name: 'High', kind: 'station', team_size: 5, date_start: '2027-02-20T18:00:00Z', signups_open: true, visible: true, tries: '2', unit: 'points', low_wins: false, scores_stop: '' };
async function make(changes, start = true) {
    const { id } = await post(staff, '/api/admin/tournaments', { ...settings, ...changes });
    const admin = (action, json, visit = staff) => post(visit, `/api/admin/tournaments/${id}${action}`, json);
    if (start) assert.equal((await admin('/start')).status, 200);
    return { id, admin, signup: (i) => post(visits[i], `/api/tournaments/${id}/signup`) };
}
const jpeg = [0xff, 0xd8, 0xff, 0xe0, 1, 2, 3];
async function submit(visit, id, value, bytes = jpeg) {
    const form = new FormData();
    form.append('value', value);
    for (const name of ['photo', 'small']) form.append(name, new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }), `${name}.jpg`);
    return read(await visit(`/api/tournaments/${id}/submit`, { form }));
}
const order = (data) => data.ranking.map((row) => [data.teams.find((team) => team.id === row.team).name, row.value]);

test('the best try counts, and whoever had a score first is ahead', () => {
    const tries = [[1, 50], [2, 70], [1, 70], [3, 10], [2, 60], [4, 20]].map(([team_id, value]) => ({ team_id, value, file: `${team_id}-${value}` }));
    assert.deepEqual(ranking(tries, false).map(({ place, team, value, tries: count, file }) => [place, team, value, count, file]), [[1, 2, 70, 2, '2-70'], [2, 1, 70, 2, '1-70'], [3, 4, 20, 1, '4-20'], [4, 3, 10, 1, null]]);
    assert.deepEqual(ranking(tries, true).map((row) => row.team), [3, 4, 1, 2]);
    assert.deepEqual(ranking([], true), []);
});

test('scores can be typed as points or time', () => {
    const page = vm.createContext({});
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../webapp/static/js/score.js'), 'utf8'), page);
    for (const [unit, text, value, shown = text] of [
        ['points', '12,500', 12500], ['points', ' -3 ', -3, '-3'], ['points', '0', 0], ['points', '1.5', null], ['points', '1,5', null], ['points', '', null],
        ['time', '1:23.45', 83450], ['time', '83.45', 83450, '1:23.45'], ['time', '9', 9000, '0:09'], ['time', '1:02:03', 3723000], ['time', '0:00.007', 7], ['time', '1:60', null], ['time', '1:5', null], ['time', '0', null], ['time', 'fast', null],
    ]) {
        assert.equal(page.parseScore(unit, text), value, text);
        if (value !== null) assert.equal(page.formatScore(unit, value), shown);
    }
});

test('staff enter scores at a station, for people with a ticket', async () => {
    const { id, admin, signup } = await make({}, false);
    await signup(0);
    const enter = (i, value) => admin('/tries', { user_id: people[i].id, value });
    assert.equal((await enter(0, 5)).status, 409); // not started
    await admin('/start');
    assert.equal((await signup(1)).status, 200); // still open
    await enter(0, 100);
    const signedUp = await enter(2, 300); // signs up P2 as well
    assert.deepEqual([signedUp.team_size, signedUp.teams.map((team) => team.name)], [1, ['P0', 'P1', 'P2']]);
    assert.deepEqual(order(await enter(0, 200)), [['P2', 300], ['P0', 200]]);
    assert.match((await enter(0, 999)).error, /All 2 tries/);
    assert.match((await enter(5, 1)).error, /no ticket/);
    for (const wrong of ['5', 1.5, null, 1e12]) assert.equal((await enter(1, wrong)).status, 400);
    assert.equal((await admin('/tries', { user_id: staff.id, value: 1 })).status, 403);
    for (const visit of [guest, visits[0]]) assert.equal((await admin('/tries', { user_id: people[0].id, value: 1 }, visit)).status, 403);
    assert.equal((await submit(visits[1], id, 5)).status, 409); // not for stations

    // A mistake can be corrected or deleted, which gives the try back.
    const { tries } = await enter(1, 9000);
    const wrong = tries.at(-1);
    assert.deepEqual(order(await admin(`/tries/${wrong.id}`, { action: 'approve', value: 90, status: 'counted' }))[2], ['P1', 90]);
    assert.equal((await admin(`/tries/${wrong.id}`, { action: 'delete', status: 'waiting' })).status, 409);
    assert.equal((await admin(`/tries/${wrong.id}`, { action: 'delete', status: 'counted' })).tries.length, 3);

    // Someone with a score can't leave or be deleted, but can be disabled.
    assert.equal((await post(visits[1], `/api/tournaments/${id}/leave`)).status, 200);
    assert.equal((await post(visits[0], `/api/tournaments/${id}/leave`)).status, 409);
    const p2 = signedUp.teams[2].id;
    assert.equal((await admin(`/teams/${p2}/delete`)).status, 409);
    assert.deepEqual(order(await admin(`/teams/${p2}`, { disabled: true })), [['P0', 200]]);
    await admin(`/teams/${p2}`, { disabled: false });

    // Others only see their own tries.
    assert.deepEqual(read(await visits[0](`/api/tournaments/${id}`)).tries.map((row) => row.value), [100, 200]);
    assert.deepEqual(read(await guest(`/api/tournaments/${id}`)).tries, []);

    // The end is final until it is reopened.
    const done = await admin('/finish', { finished: true });
    assert.deepEqual([done.podium.length, done.open], [2, false]);
    assert.equal((await enter(3, 1)).status, 409);
    assert.equal((await signup(3)).status, 403);
    assert.equal((await admin(`/teams/${p2}`, { disabled: true })).status, 409);
    const [summary] = await listTournaments({ id });
    assert.deepEqual([summary.winner, summary.status, summary.open], ['P2', 'Finished', false]);
    assert.equal((await tournamentsOf(people[2].id, gathering.id)).find((entry) => entry.id === id).result.won, true);
    const again = await admin('/finish', { finished: false });
    assert.deepEqual([again.podium, again.open], [[], true]);
    assert.equal((await enter(3, 1)).status, 200);
    assert.deepEqual((await admin('/reset')).tries, []);
});

test('screenshots count once someone else approved them, and only the top three are public', async () => {
    const { id, admin, signup } = await make({ kind: 'remote' });
    assert.equal((await submit(guest, id, 5)).status, 401);
    assert.match((await submit(visits[0], id, 5)).error, /Sign up/);
    for (let i = 0; i < 5; i++) await signup(i);
    assert.equal((await submit(visits[0], id, 5, [1, 2, 3])).status, 400);
    for (const wrong of ['', 'x', '1.5']) assert.equal((await submit(visits[0], id, wrong)).status, 400);

    const first = await submit(visits[0], id, 500);
    assert.deepEqual([first.tries[0].status, first.ranking], ['waiting', []]);
    const { file } = first.tries[0];
    const canSee = async (visit, name = file) => (await visit(`/tournaments/shot/${name}.jpg`)).status === 200;
    assert.deepEqual([await canSee(visits[0]), await canSee(staff), await canSee(visits[1]), await canSee(guest)], [true, true, false, false]);
    assert.equal(await canSee(guest, '../../../database.sqlite'), false);
    assert.equal((await listTournaments({ id }))[0].reported, 1);
    assert.match((await staff('/tournaments')).text, /1 waiting/);
    assert.match((await admin('/finish', { finished: true })).error, /waiting/);

    // Waiting ones count as tries, and rejected ones don't.
    const second = (await submit(visits[0], id, 9999)).tries[1];
    assert.match((await submit(visits[0], id, 1)).error, /All 2 tries/);
    const check = (row, json, visit) => admin(`/tries/${row.id}`, { status: 'waiting', ...json }, visit);
    assert.equal((await check(second, { action: 'reject', reason: ' ' })).status, 400);
    assert.equal((await check(second, { action: 'reject', reason: 'Blurry' }, visits[1])).status, 403);
    await check(second, { action: 'reject', reason: 'Blurry' });
    assert.equal((await check(second, { action: 'approve', value: 1 })).status, 409); // someone was faster
    const third = await submit(visits[0], id, 600);
    assert.deepEqual(third.tries.map((row) => [row.status, row.reason]), [['waiting', null], ['rejected', 'Blurry'], ['waiting', null]]);

    // Approving can correct the number. The time it was sent in counts, not when it was approved.
    const later = (await submit(visits[1], id, 700)).tries[0];
    await check(later, { action: 'approve', value: 700 });
    assert.deepEqual(order(await check(third.tries[2], { action: 'approve', value: 700 })), [['P0', 700], ['P1', 700]]);
    assert.equal(await canSee(guest, third.tries[2].file), true);
    assert.equal(await canSee(guest), false);
    assert.equal(await canSee(guest, `${third.tries[2].file}_small`), true);
    await check(first.tries[0], { action: 'approve', value: 500 });
    assert.equal(await canSee(guest), false); // not the best try

    // Out of the top three, a screenshot is private again.
    for (const [i, value] of [[2, 800], [3, 900]]) await check((await submit(visits[i], id, value)).tries[0], { action: 'approve', value });
    assert.deepEqual([await canSee(guest, third.tries[2].file), await canSee(guest, later.file)], [true, false]);
    assert.ok(!(await guest('/api/screen')).text.includes(later.file));
    assert.ok(!(await guest(`/tournaments/${id}`)).text.includes(later.file));

    // Staff who play can't check their own.
    await post(staff, `/api/tournaments/${id}/signup`);
    const own = (await submit(staff, id, 99999)).tries[0];
    assert.match((await check(own, { action: 'approve', value: 99999 })).error, /your own/);
    assert.equal((await admin('/delete')).status, 200);
    assert.equal(await db.TournamentTry.count({ where: { tournament_id: id } }), 0);
    assert.deepEqual(fs.readdirSync(path.resolve('gallery/screenshots')), []);
});

test('no scores are taken after the last moment, but they can still be checked', async () => {
    const { id, admin, signup } = await make({ kind: 'remote', unit: 'time', low_wins: true, tries: '' });
    await signup(0);
    await signup(1);
    await submit(visits[0], id, 61000);
    const { tries: [row] } = await submit(visits[1], id, 59000);
    await post(staff, '/api/admin/tournaments', { ...settings, id, kind: 'remote', unit: 'time', low_wins: true, scores_stop: '2020-01-01T00:00:00Z' });
    assert.match((await submit(visits[0], id, 100)).error, /time is up/);
    assert.equal((await signup(2)).status, 403);
    await admin(`/tries/${row.id}`, { action: 'approve', value: 59000, status: 'waiting' });
    const { tries } = await admin(`/tries/${row.id - 1}`, { action: 'approve', value: 61000, status: 'waiting' });
    assert.equal(tries.length, 2);
    assert.deepEqual(order(await admin('/finish', { finished: true })), [['P1', 59000], ['P0', 61000]]);
    assert.equal((await post(staff, '/api/admin/tournaments', { ...settings, id, kind: 'remote', unit: 'points' })).status, 409);
});

test('settings are checked before anything is saved', async () => {
    const before = await db.Tournament.count();
    for (const wrong of [{ tries: '0' }, { tries: '101' }, { unit: 'toString' }, { scores_stop: 'soon' }]) assert.equal((await post(staff, '/api/admin/tournaments', { ...settings, ...wrong })).status, 400);
    assert.equal(await db.Tournament.count(), before);
});

test('whoever suggested one runs it, but not for themselves or for people who did not sign up', async () => {
    const { id } = await post(visits[0], '/api/tournaments', settings);
    await post(staff, `/api/admin/tournaments/${id}/approve`);
    const run = (action, json) => post(visits[0], `/api/admin/tournaments/${id}${action}`, json);
    assert.equal((await run('/start')).status, 200);
    for (const i of [0, 1]) await post(visits[i], `/api/tournaments/${id}/signup`);
    assert.equal((await run('/tries', { user_id: people[1].id, value: 5 })).status, 200);
    assert.equal((await run('/tries', { user_id: people[2].id, value: 5 })).status, 403);
    assert.equal((await run('/tries', { user_id: people[0].id, value: 5 })).status, 403);
    const own = (await post(staff, `/api/admin/tournaments/${id}/tries`, { user_id: people[0].id, value: 9 })).tries.at(-1);
    assert.equal((await run(`/tries/${own.id}`, { action: 'approve', value: 99, status: 'counted' })).status, 403);
    for (const [visit, url] of [[guest, `/tournaments/${id}`], [visits[0], `/admin/tournaments/${id}`], [staff, `/admin/tournaments/${id}`], [staff, '/admin/tournaments'], [visits[1], '/tournaments']]) {
        const { status, text } = await visit(url);
        assert.equal(status, 200, url);
        for (const [, code] of text.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) assert.doesNotThrow(() => new vm.Script(code), url);
    }
});

const HOUR = 3600 * 1000;
const at = (hours) => new Date(Date.now() + hours * HOUR).toISOString();
const contest = { kind: 'contest', tries: '', scores_stop: at(1), vote_stop: at(2) };
async function sendEntry(i, id, title) {
    const form = new FormData();
    form.append('title', title);
    for (const name of ['photo', 'small']) form.append(name, new Blob([new Uint8Array(jpeg)], { type: 'image/jpeg' }), `${name}.jpg`);
    return read(await visits[i](`/api/tournaments/${id}/submit`, { form }));
}
// Moves a contest on, as if time went by.
const moveTo = (id, opens, closes) => db.TournamentScoring.update({ date_stop: at(opens), vote_stop: at(closes) }, { where: { tournament_id: id } });
// A contest with an approved entry of each of the first people, with voting open.
async function makeContest(count) {
    const made = await make(contest);
    const entries = [];
    for (let i = 0; i < count; i++) {
        await made.signup(i);
        const [entry] = (await sendEntry(i, made.id, `Build ${i}`)).tries;
        await made.admin(`/tries/${entry.id}`, { action: 'approve', status: 'waiting' });
        entries.push(entry);
    }
    await moveTo(made.id, -1, 1);
    return { ...made, entries, vote: (visit, entry, votes = 1) => post(visit, `/api/tournaments/${made.id}/vote`, { entry: entry.id, count: votes }) };
}

test('the most votes win, and whoever wins rock paper scissors goes first', () => {
    const list = (...rows) => voteRanking(rows.map(([team_id, votes, won = null], i) => ({ id: i + 1, team_id, votes, won, file: 'x' })));
    const places = (rows) => rows.map((row) => [row.team, row.place, row.tied]);
    assert.deepEqual(places(list([1, 2], [2, 5], [3, 5], [4, 5], [2, 1])), [[2, 1, true], [3, 1, true], [4, 1, true], [1, 4, false]]);
    assert.deepEqual(places(list([1, 2], [2, 5], [3, 5, 1], [4, 5])), [[3, 1, false], [2, 2, true], [4, 2, true], [1, 4, false]]);
    assert.deepEqual(places(list([2, 5], [3, 5, 1], [4, 5, 2])), [[3, 1, false], [4, 2, false], [2, 3, false]]);
    assert.deepEqual(places(list([1, 0], [2, 0])), [[1, 1, false], [2, 1, false]]); // no votes is not a tie to settle
});

test('entries of a contest are private until voting opens', async () => {
    for (const wrong of [{ scores_stop: '' }, { vote_stop: '' }, { vote_stop: at(0.5) }]) assert.equal((await post(staff, '/api/admin/tournaments', { ...settings, ...contest, ...wrong })).status, 400);
    const { id, admin, signup } = await make(contest);
    await signup(0);
    const { tries: [entry], scoring } = await sendEntry(0, id, 'Castle </script>');
    assert.deepEqual([entry.title, entry.status, scoring.tries, scoring.phase], ['Castle </script>', 'waiting', 1, 'entries']);
    assert.match((await sendEntry(0, id, 'Two')).error, /already have an entry/);
    await admin(`/tries/${entry.id}`, { action: 'approve', status: 'waiting' });
    const seen = async () => [(await guest(`/tournaments/shot/${entry.file}.jpg`)).status, read(await guest(`/api/tournaments/${id}`)).entries.length, (await guest('/api/screen')).text.includes(entry.file)];
    assert.deepEqual(await seen(), [404, 0, false]);
    const vote = () => post(visits[1], `/api/tournaments/${id}/vote`, { entry: entry.id, count: 1 });
    assert.match((await vote()).error, /hasn't opened/);
    await moveTo(id, -1, 1);
    assert.deepEqual(await seen(), [200, 1, true]);
    assert.equal((await signup(1)).status, 403);
    assert.equal((await vote()).status, 200);
    for (const [visit, url] of [[guest, `/tournaments/${id}`], [staff, `/admin/tournaments/${id}`]]) {
        for (const [, code] of (await visit(url)).text.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) assert.doesNotThrow(() => new vm.Script(code), url);
    }
    // Rejecting an entry takes it out and gives the votes back.
    assert.equal((await admin(`/tries/${entry.id}`, { action: 'reject', reason: 'Not built here', status: 'counted' })).votes, 0);
    assert.deepEqual(await seen(), [404, 0, false]);
});

test('each ticket is a vote that can be changed, and counts stay secret until voting closes', async () => {
    const extra = await db.GatheringTicket.create({ user_id: people[3].id, gathering_id: gathering.id }); // P3 has two
    const { id, admin, entries, vote } = await makeContest(3);
    const mine = async (promise) => (await promise).my_votes;
    assert.equal((await vote(guest, entries[0])).status, 401);
    assert.match((await vote(visits[5], entries[0])).error, /need a ticket/);
    assert.match((await vote(visits[0], entries[0])).error, /your own/);
    for (const wrong of [-1, 1.5, '1', null]) assert.equal((await vote(visits[4], entries[0], wrong)).status, 400);
    assert.equal((await vote(visits[4], { id: 99999 })).status, 404);

    assert.deepEqual(await mine(vote(visits[4], entries[0])), { most: 1, entries: { [entries[0].id]: 1 } });
    assert.deepEqual(await mine(vote(visits[4], entries[1])), { most: 1, entries: { [entries[1].id]: 1 } }); // moved
    assert.deepEqual((await vote(visits[4], entries[1], 2)).status, 409);
    assert.deepEqual(await mine(vote(visits[3], entries[0], 2)), { most: 2, entries: { [entries[0].id]: 2 } });
    assert.match((await vote(visits[3], entries[1])).error, /Take one back/);
    await vote(visits[3], entries[0], 1);
    assert.deepEqual(await mine(vote(visits[3], entries[1])), { most: 2, entries: { [entries[0].id]: 1, [entries[1].id]: 1 } });
    await vote(visits[3], entries[1], 0);
    await vote(visits[3], entries[0], 2);

    // Nobody sees the counts yet, not even staff.
    for (const data of [read(await guest(`/api/tournaments/${id}`)), await admin(`/teams/${entries[2].team}`, {})]) {
        assert.deepEqual([data.ranking, data.entries.map((entry) => entry.votes)], [[], [null, null, null]]);
    }
    assert.match((await admin('/finish', { finished: true })).error, /hasn't closed/);

    // A ticket that is given away takes its vote along, and the new owner can use it.
    const give = (from, to) => visits[from]('/api/seating', { json: { action: 'transferTicket', ticket_id: extra.id, user_id: people[to].id } });
    await give(3, 5);
    assert.deepEqual(read(await visits[3](`/api/tournaments/${id}`)).my_votes, { most: 1, entries: { [entries[0].id]: 1 } });
    assert.deepEqual(await mine(vote(visits[5], entries[1])), { most: 1, entries: { [entries[1].id]: 1 } });

    // After voting has closed, the result stays, whatever happens to the ticket.
    await moveTo(id, -2, -1);
    assert.match((await vote(visits[4], entries[0])).error, /closed/);
    await give(5, 3);
    assert.deepEqual(read(await guest(`/api/tournaments/${id}`)).ranking.map((row) => [row.entry, row.value]), [[entries[1].id, 2], [entries[0].id, 1], [entries[2].id, 0]]);
    // Unless voting goes on again.
    await post(staff, '/api/admin/tournaments', { ...settings, ...contest, id, scores_stop: at(-2), vote_stop: at(1) });
    assert.equal(await db.TournamentVote.count({ where: { tournament_id: id } }), 2);
    assert.equal((await post(staff, '/api/admin/tournaments', { ...settings, ...contest, id })).status, 409); // can't go back to taking entries
    await extra.destroy();
});

test('a tie is settled with rock paper scissors, or shared', async () => {
    const { id, admin, entries, vote } = await makeContest(3);
    await vote(visits[3], entries[0]);
    await vote(visits[4], entries[1]);
    await vote(visits[0], entries[2]);
    const settle = (entry, tied, visit) => admin('/tiebreak', { entry: entry.id, tied: tied.map((other) => other.id) }, visit);
    assert.match((await settle(entries[0], entries)).error, /hasn't closed/);
    await moveTo(id, -2, -1);
    assert.equal((await settle(entries[0], entries, visits[4])).status, 403);
    assert.equal((await settle(entries[0], entries.slice(0, 2))).status, 409); // they saw something else
    const places = ({ ranking }) => ranking.map((row) => [row.entry, row.place]);
    const first = await settle(entries[2], entries);
    assert.deepEqual(places(first), [[entries[2].id, 1], [entries[0].id, 2], [entries[1].id, 2]]);
    assert.equal(first.tries.find((row) => row.id === entries[2].id).won_by, 'Boss');
    assert.deepEqual(places(await settle(entries[1], entries.slice(0, 2))), [[entries[2].id, 1], [entries[1].id, 2], [entries[0].id, 3]]);
    assert.deepEqual((await admin('/finish', { finished: true })).podium.map((row) => row.place), [1, 2, 3]);
    assert.equal((await admin('/tiebreak', { entry: entries[1].id, undo: true })).status, 409); // finished
    await admin('/finish', { finished: false });
    assert.deepEqual(places(await admin('/tiebreak', { entry: entries[1].id, undo: true })).map(([, place]) => place), [1, 1, 1]);
    await admin('/finish', { finished: true });
    assert.equal((await listTournaments({ id }))[0].winner, 'P0, P1 and P2');
});

test('whoever suggested a contest settles ties, but not their own', async () => {
    const { id } = await post(visits[0], '/api/tournaments', { ...settings, ...contest });
    await post(staff, `/api/admin/tournaments/${id}/approve`);
    const run = (action, json) => post(visits[0], `/api/admin/tournaments/${id}${action}`, json);
    await run('/start');
    const entries = [];
    for (const i of [0, 1, 2]) {
        await post(visits[i], `/api/tournaments/${id}/signup`);
        const [entry] = (await sendEntry(i, id, '')).tries;
        assert.equal((await run(`/tries/${entry.id}`, { action: 'approve', status: 'waiting' })).status, i ? 200 : 403);
        await post(staff, `/api/admin/tournaments/${id}/tries/${entry.id}`, { action: 'approve', status: 'waiting' });
        entries.push(entry.id);
    }
    await moveTo(id, -1, 1);
    for (const [i, entry] of [[3, 1], [4, 2]]) await post(visits[i], `/api/tournaments/${id}/vote`, { entry: entries[entry], count: 1 });
    await moveTo(id, -2, -1);
    assert.equal((await run('/tiebreak', { entry: entries[1], tied: entries.slice(1) })).ranking[0].entry, entries[1]);
    await run('/tiebreak', { entry: entries[1], undo: true });
    await db.TournamentVote.create({ tournament_id: id, ticket_id: 9999, user_id: 1, try_id: entries[0] });
    assert.match((await run('/tiebreak', { entry: entries[1], tied: entries })).error, /in this tie yourself/);
});

test('a contest can give each person one vote, with or without a ticket', async () => {
    assert.equal((await post(staff, '/api/admin/tournaments', { ...settings, ...contest, voters: 'toString' })).status, 400);
    const extra = await db.GatheringTicket.create({ user_id: people[3].id, gathering_id: gathering.id });
    for (const voters of ['holder', 'anyone']) {
        const { id, entries, vote } = await makeContest(3);
        const save = (values) => post(staff, '/api/admin/tournaments', { ...settings, ...contest, id, scores_stop: at(-1), vote_stop: at(1), ...values });
        assert.equal((await save({ voters })).scoring.voters, voters);
        assert.equal((await vote(guest, entries[0])).status, 401);
        assert.match((await vote(visits[0], entries[0])).error, /your own/);

        // P3 has two tickets, but still one vote, which moves.
        assert.deepEqual((await vote(visits[3], entries[0])).my_votes, { most: 1, entries: { [entries[0].id]: 1 } });
        assert.equal((await vote(visits[3], entries[0], 2)).status, 409);
        assert.deepEqual((await vote(visits[3], entries[1])).my_votes, { most: 1, entries: { [entries[1].id]: 1 } });
        assert.deepEqual((await vote(visits[3], entries[0], 0)).my_votes.entries, { [entries[1].id]: 1 }); // nothing there to take back
        await vote(visits[4], entries[1]); // others keep theirs
        assert.equal(await db.TournamentVote.count({ where: { tournament_id: id } }), 2);
        assert.equal((await vote(visits[5], entries[1])).status, voters === 'anyone' ? 200 : 403); // P5 has no ticket
        assert.match((await save({ voters: 'ticket' })).error, /can no longer change/);
        assert.equal((await save({ voters })).status, 200);

        // The vote stays as long as they have a ticket, or always when they don't need one.
        const mine = await db.GatheringTicket.findAll({ where: { user_id: people[3].id } });
        const left = async () => Object.keys(read(await visits[3](`/api/tournaments/${id}`)).my_votes.entries).length;
        const give = (ticket, from, to) => visits[from]('/api/seating', { json: { action: 'transferTicket', ticket_id: ticket.id, user_id: people[to].id } });
        await give(mine[0], 3, 4);
        assert.equal(await left(), 1);
        await give(mine[1], 3, 4);
        assert.equal(await left(), voters === 'anyone' ? 1 : 0);
        for (const ticket of mine) await give(ticket, 4, 3);
    }
    await extra.destroy();
});

test('an entry from staff is approved right away, but not their score', async () => {
    const send = (visit, id, value) => {
        const form = new FormData();
        form.append('title', 'Tower');
        form.append('value', value);
        for (const name of ['photo', 'small']) form.append(name, new Blob([new Uint8Array(jpeg)], { type: 'image/jpeg' }), `${name}.jpg`);
        return visit(`/api/tournaments/${id}/submit`, { form }).then(read);
    };
    const made = await make(contest);
    await post(staff, `/api/tournaments/${made.id}/signup`);
    await made.signup(0);
    const { tries: [own] } = await send(staff, made.id, '');
    assert.equal(own.status, 'counted');
    assert.equal((await db.TournamentTry.findByPk(own.id)).checked_by, staff.id);
    assert.equal((await send(visits[0], made.id, '')).tries[0].status, 'waiting');
    // Other staff can still reject it.
    const other = await app.visitor({ siteUID: people[5].id, isStaff: true });
    assert.equal((await post(other, `/api/admin/tournaments/${made.id}/tries/${own.id}`, { action: 'reject', status: 'counted', reason: 'Wrong world' })).status, 200);

    const scores = await make({ kind: 'remote' });
    await post(staff, `/api/tournaments/${scores.id}/signup`);
    assert.equal((await send(staff, scores.id, '100')).tries[0].status, 'waiting');
});
