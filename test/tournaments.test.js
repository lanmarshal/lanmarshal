const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { startApp, db } = require('./helpers');

let app, gathering, staff, guest;
const people = [];
const visits = [];
test.before(async () => {
    app = await startApp();
    gathering = await db.Gathering.create({ name: 'LAN', visible: true, date_start: new Date(), date_stop: new Date() });
    staff = await app.visitor({ siteUID: 99, isStaff: true });
    guest = await app.visitor();
    for (let i = 0; i < 9; i++) {
        people.push(await db.User.create({ name: `P${i}` }));
        visits.push(await app.visitor({ siteUID: people[i].id }));
        if (i < 8) await db.GatheringTicket.create({ user_id: people[i].id, gathering_id: gathering.id }); // P8 has none
    }
});
test.after(() => app.close());

const post = async (visit, url, json = {}) => { const { status, text } = await visit(url, { json }); return { status, ...JSON.parse(text) }; };
const settings = { name: 'Rocket </script>', game: 'RL', kind: 'single', team_size: 2, max_teams: '', date_start: '2027-02-20T18:00:00Z', signups_open: true, visible: true };
async function make(changes) {
    const { id } = await post(staff, '/api/admin/tournaments', { ...settings, ...changes });
    const api = `/api/admin/tournaments/${id}`;
    return { id, api, admin: (path, json) => post(staff, api + path, json), signup: (i, name) => post(visits[i], `/api/tournaments/${id}/signup`, { name }) };
}
const roster = (data) => Object.fromEntries(data.teams.map((team) => [team.name, team.players.map((player) => player.name)]));

test('a captain with a ticket signs up a team, renames it and leaves', async () => {
    const { id, api, signup, admin } = await make({ max_teams: 2 });
    assert.equal((await post(guest, `/api/tournaments/${id}/signup`, { name: 'X' })).status, 401);
    assert.match((await signup(8, 'X')).error, /need a ticket/);
    assert.equal((await signup(0, ' ')).status, 400);
    const { teams, me } = await signup(0, 'Alpha');
    assert.deepEqual([teams[0].captain_id, me.team, 'free' in teams[0]], [people[0].id, teams[0].id, false]);
    assert.match((await signup(0, 'Again')).error, /already on a team/);
    assert.match((await signup(1, 'ALPHA')).error, /already a team/);
    assert.equal((await post(visits[1], `/api/tournaments/${id}/rename`, { name: 'Mine' })).status, 403);
    assert.equal((await post(visits[0], `/api/tournaments/${id}/rename`, { name: 'Omega' })).teams[0].name, 'Omega');
    await signup(1, 'Beta');
    assert.match((await signup(2, 'Gamma')).error, /full/);
    assert.equal((await post(visits[1], `/api/tournaments/${id}/leave`)).teams.length, 1);
    await post(staff, '/api/admin/tournaments', { ...settings, id, signups_open: false });
    assert.match((await signup(2, 'Gamma')).error, /closed/);

    // Two at once can't both take the last place.
    await post(staff, '/api/admin/tournaments', { ...settings, id, max_teams: 2 });
    assert.deepEqual((await Promise.all([signup(3, 'One'), signup(4, 'Two')])).map(({ status }) => status).sort(), [200, 409]);

    for (const page of [`/tournaments/${id}`, `/admin/tournaments/${id}`]) {
        const { status, text } = await staff(page);
        assert.equal(status, 200);
        for (const [, code] of text.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) assert.doesNotThrow(() => new vm.Script(code), page);
    }
    for (const visit of [guest, visits[0]]) {
        assert.equal((await visit(`/admin/tournaments/${id}`)).location, '/');
        for (const path of ['', '/start', '/move', '/delete', '/teams', '/reset']) assert.equal((await post(visit, api + path)).status, 403, path);
    }
    assert.equal((await admin('/delete')).status, 200);
    assert.equal(await db.TournamentPlayer.count({ where: { tournament_id: id } }), 0);
});

test('people without a ticket can join a team, with its password if it has one', async () => {
    const { id, admin, signup } = await make({ team_size: 3 });
    const [alpha] = (await signup(0, 'Alpha')).teams;
    const join = (i, password, team_id = alpha.id) => post(visits[i], `/api/tournaments/${id}/join`, { team_id, password });
    const setPassword = (i, password) => post(visits[i], `/api/tournaments/${id}/password`, { password });
    assert.equal((await post(guest, `/api/tournaments/${id}/join`, { team_id: alpha.id })).status, 401);
    assert.equal((await setPassword(1, 'mine')).status, 403);
    assert.equal((await setPassword(0, ' secret ')).teams[0].locked, true);
    for (const wrong of [undefined, '', 'Secret', { length: 1 }]) assert.equal((await join(8, wrong)).status, 403, String(wrong));
    const joined = await join(8, 'secret'); // P8 has no ticket
    assert.deepEqual([joined.me.team, joined.me.ticket, joined.teams[0].captain_id], [alpha.id, false, people[0].id]);
    assert.match((await join(8, 'secret')).error, /already on a team/);

    // The password is stored hashed, and never sent to anyone.
    const { join_password } = await db.TournamentTeam.findByPk(alpha.id);
    assert.doesNotMatch(join_password, /secret/);
    for (const visit of [guest, visits[0], staff]) assert.ok(!(await visit(`/tournaments/${id}`)).text.includes(join_password));
    assert.ok(!(await staff(`/admin/tournaments/${id}`)).text.includes(join_password));

    // A ticketless player doesn't make the team incomplete, but a ticketless captain does.
    assert.equal((await setPassword(0, '')).teams[0].locked, false);
    await join(1);
    assert.match((await join(2)).error, /full/);
    assert.equal((await admin('/disable-incomplete')).teams[0].disabled, false);
    assert.equal((await post(visits[0], `/api/tournaments/${id}/leave`)).teams[0].captain_id, people[1].id); // P8 was first, but has no ticket
    await admin(`/teams/${alpha.id}`, { captain_id: people[8].id });
    await join(2);
    assert.equal((await admin('/disable-incomplete')).teams[0].disabled, true);
    await post(visits[2], `/api/tournaments/${id}/leave`);
    assert.match((await join(3)).error, /not taking part/);
    assert.equal((await join(3, '', 99999)).status, 404);

    const { teams } = await post(visits[4], `/api/tournaments/${id}/signup`, { name: 'Locked', password: 'x' });
    assert.equal(teams.at(-1).locked, true);
    await post(staff, '/api/admin/tournaments', { ...settings, id, signups_open: false });
    assert.match((await join(3, 'x', teams.at(-1).id)).error, /closed/);
});

test('staff arrange teams from the people with tickets', async () => {
    const { admin, signup } = await make();
    await signup(0, 'Alpha');
    const { teams: [alpha], free } = await signup(1, 'Beta').then(() => admin('/teams', { name: 'Empty' }));
    assert.deepEqual(free.map(({ name }) => name), ['P2', 'P3', 'P4', 'P5', 'P6', 'P7']);
    const move = (i, team_id) => admin('/move', { user_id: people[i].id, team_id });
    assert.match((await move(8, alpha.id)).error, /no ticket/);
    assert.equal((await move(2, 99999)).status, 404);
    assert.deepEqual(roster(await move(2, alpha.id)), { Alpha: ['P0', 'P2'], Beta: ['P1'], Empty: [] });

    // Moving the captain leaves the other player in charge.
    const beta = (await move(2, alpha.id)).teams[1];
    const moved = await move(0, beta.id);
    assert.deepEqual(roster(moved), { Alpha: ['P2'], Beta: ['P1', 'P0'], Empty: [] });
    assert.deepEqual(moved.teams.map((team) => team.captain_id), [people[2].id, people[1].id, null]);
    assert.equal((await admin(`/teams/${beta.id}`, { captain_id: people[0].id })).teams[1].captain_id, people[0].id);
    assert.equal((await admin(`/teams/${beta.id}`, { captain_id: people[5].id })).status, 409);
    assert.deepEqual(roster(await move(3, 'new'))['Team P3'], ['P3']);
    const off = await move(3, null);
    assert.deepEqual([roster(off)['Team P3'], off.free.some(({ name }) => name === 'P3')], [[], true]);
    assert.ok((await admin(`/teams/${beta.id}/delete`)).free.some(({ name }) => name === 'P1'));
});

test('people looking for a team can be added by a captain or by staff', async () => {
    const { id, admin, signup } = await make({ team_size: 2 });
    const look = (i, looking = true) => post(visits[i], `/api/tournaments/${id}/looking`, { looking });
    const pick = (i, j) => post(visits[i], `/api/tournaments/${id}/pick`, { user_id: people[j].id });
    const names = (list) => list.map(({ name }) => name);
    assert.equal((await post(guest, `/api/tournaments/${id}/looking`, { looking: true })).status, 401);
    for (const i of [8, 1, 2, 3]) await look(i); // P8 has no ticket
    assert.deepEqual(names((await look(3, false)).looking), ['P8', 'P1', 'P2']);
    await signup(0, 'Alpha');
    assert.match((await look(0)).error, /already on a team/);
    assert.match((await pick(0, 3)).error, /no longer looking/);
    assert.equal((await pick(1, 2)).status, 403);
    const picked = await pick(0, 8);
    assert.deepEqual([roster(picked), names(picked.looking)], [{ Alpha: ['P0', 'P8'] }, ['P1', 'P2']]);
    assert.match((await pick(0, 1)).error, /full/);
    await signup(1, 'Beta'); // takes them off the list

    await look(8); // already on a team
    await post(visits[8], `/api/tournaments/${id}/leave`);
    await look(8);
    const { free, teams } = await admin('/teams', { name: 'Empty' });
    assert.deepEqual([names(free).slice(0, 3), free.map((player) => player.looking).slice(0, 3)], [['P2', 'P8', 'P3'], [true, true, false]]);
    const moved = await admin('/move', { user_id: people[8].id, team_id: teams[1].id });
    assert.deepEqual([roster(moved).Beta, names(moved.looking)], [['P1', 'P8'], ['P2']]);
    // Staff put someone back on the list, or take them off it.
    const place = (i, team_id) => admin('/move', { user_id: people[i].id, team_id });
    const back = await place(1, 'looking'); // the captain
    assert.deepEqual([roster(back).Beta, names(back.looking), back.free.find(({ name }) => name === 'P1').looking], [['P8'], ['P2', 'P1'], true]);
    assert.equal(back.teams.find(({ name }) => name === 'Beta').captain_id, people[8].id);
    assert.deepEqual(names((await place(1, 'looking')).looking), ['P2', 'P1']); // not twice
    assert.deepEqual(names((await place(1, null)).looking), ['P2']);
    assert.deepEqual(names((await place(3, 'looking')).looking), ['P2', 'P3']); // was on no team
    await place(3, null);
    await place(1, teams[1].id);
    const { id: soloID } = await make({ team_size: 1 });
    assert.equal((await post(staff, `/api/admin/tournaments/${soloID}/move`, { user_id: people[1].id, team_id: 'looking' })).status, 409);
    await post(staff, '/api/admin/tournaments', { ...settings, id, signups_open: false });
    assert.match((await look(3)).error, /closed/);
    assert.match((await pick(0, 2)).error, /closed/);
    assert.equal((await post(visits[4], `/api/tournaments/${(await make({ team_size: 1 })).id}/looking`, { looking: true })).status, 409);
    await admin('/delete');
    assert.equal(await db.TournamentLooking.count({ where: { tournament_id: id } }), 0);
});

test('teams that are incomplete or have a captain without a ticket can be disabled, and only the others play', async () => {
    const { id, admin, signup } = await make({ kind: 'third' });
    for (const i of [0, 1, 2, 3]) await signup(i, `T${i}`);
    let data = await admin('/move', { user_id: people[4].id, team_id: (await db.TournamentTeam.findOne({ where: { tournament_id: id, name: 'T0' } })).id });
    const team = (name) => data.teams.find((entry) => entry.name === name);
    await admin('/move', { user_id: people[5].id, team_id: team('T1').id });
    await admin('/move', { user_id: people[6].id, team_id: team('T2').id });
    const ticket = await db.GatheringTicket.findOne({ where: { user_id: people[2].id } });
    await ticket.destroy(); // refunded
    data = await admin('/disable-incomplete');
    assert.deepEqual(data.teams.map(({ name, disabled }) => [name, disabled]), [['T0', false], ['T1', false], ['T2', true], ['T3', true]]);
    assert.equal(team('T2').players[0].ticket, false);
    data = await admin(`/teams/${team('T3').id}`, { disabled: false });
    data = await admin('/start');
    assert.deepEqual(new Set(data.matches.flatMap((match) => match.teams).filter(Number)), new Set(['T0', 'T1', 'T3'].map((name) => team(name).id)));

    // The teams are fixed now, but a player can still be replaced.
    assert.match((await signup(7, 'Late')).error, /closed/);
    assert.equal((await post(visits[0], `/api/tournaments/${id}/leave`)).status, 403);
    for (const [path, json] of [['/start'], ['/teams', { name: 'Late' }], ['/disable-incomplete'], [`/teams/${team('T0').id}`, { disabled: true }], [`/teams/${team('T0').id}/delete`], ['/move', { user_id: people[7].id, team_id: 'new' }]]) {
        assert.equal((await admin(path, json)).status, 409, path);
    }
    assert.equal((await admin('/move', { user_id: people[7].id, team_id: team('T3').id })).status, 200);
    const back = await admin('/reset');
    assert.deepEqual([back.started, back.matches], [false, []]);
    await ticket.constructor.create({ user_id: people[2].id, gathering_id: gathering.id });
});

test('staff enter scores until someone wins, and can correct them', async () => {
    const { id, admin, signup } = await make({ team_size: 1 });
    assert.equal((await admin('/start')).status, 409);
    for (const i of [0, 1, 2, 3]) await signup(i);
    let data = await admin('/start');
    assert.deepEqual(data.teams.map((team) => team.name), ['P0', 'P1', 'P2', 'P3']);
    const score = async (index, scores, teams) => admin(`/matches/${data.matches[index].id}`, { teams: teams || data.matches[index].teams, scores });
    for (const bad of [[1, 1], [1], ['2', 1], [-1, 0], [1.5, 0], 'x', undefined]) assert.equal((await score(0, bad)).status, 400, JSON.stringify(bad));
    assert.equal((await score(2, [1, 0])).status, 409); // teams aren't known yet
    assert.equal((await score(0, [1, 0], [...data.matches[0].teams].reverse())).status, 409);
    await score(0, [2, 1]);
    data = await score(1, [0, 3]);
    assert.deepEqual(data.matches[2].teams, [data.matches[0].teams[0], data.matches[1].teams[1]]);
    data = await score(2, [5, 4]);
    assert.equal(data.podium[0].team, data.matches[0].teams[0]);
    assert.match((await guest('/tournaments')).text, /Finished/);

    // Changing an earlier winner would leave the final with the wrong team.
    assert.match((await score(0, [0, 1])).error, /Match 3 was already played/);
    assert.equal((await score(0, null)).status, 409);
    assert.deepEqual((await score(0, [9, 1])).matches[0].scores, [9, 1]);
    await score(2, null);
    data = await score(0, [0, 1]);
    assert.deepEqual([data.matches[2].teams[0], data.podium], [data.matches[0].teams[1], []]);
    assert.equal((await post(staff, '/api/admin/tournaments', { ...settings, team_size: 1, id, kind: 'double' })).status, 409);
});

test('in a boiloff, staff choose who goes through until one is left', async () => {
    const { id, admin, signup } = await make({ kind: 'boiloff', team_size: 1 });
    for (const i of [0, 1, 2, 3]) await signup(i);
    let data = await admin('/start');
    const [a, b, c, d] = data.teams.map((team) => team.id);
    assert.deepEqual([data.matches, data.rounds.length, data.rounds[0].length], [[], 1, 4]);
    const scores = { [a]: 10, [b]: 30, [c]: 20, [d]: null };
    const send = (json) => admin('/round', { round: 1, scores, ...json });
    for (const bad of [{ scores: null }, { scores: { [a]: 1 } }, { scores: { ...scores, [a]: '1' } }, { scores: { ...scores, [a]: 1.5 } }, { through: [] }, { through: [a, a] }, { through: [99999] }, { through: 'x' }]) {
        assert.equal((await send(bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal((await send({ round: 2 })).status, 409);
    assert.equal((await admin('/round/undo', { round: 1 })).status, 409);
    assert.equal((await post(visits[0], `/api/admin/tournaments/${id}/round`, { round: 1, scores })).status, 403);
    assert.equal((await send({})).rounds[0].find((entry) => entry.team === b).score, 30);

    data = await send({ through: [b, c] });
    assert.deepEqual([data.rounds[1].map((entry) => entry.team), data.podium], [[b, c], []]);
    assert.equal((await send({ through: [a] })).status, 409); // someone else already went on
    data = await admin('/round', { round: 2, scores: { [b]: 1, [c]: 5 }, through: [c] });
    assert.deepEqual(data.podium.map(({ team }) => team), [c, b, a]);
    assert.match((await guest('/tournaments')).text, /🏆 P2/);
    assert.equal((await admin('/round', { round: 3, scores: { [c]: 1 }, through: [c] })).status, 409);

    data = await admin('/round/undo', { round: 3 });
    assert.deepEqual([data.podium, data.rounds.length, data.rounds[1].map((entry) => entry.score)], [[], 2, [1, 5]]);
    assert.equal((await admin('/reset')).rounds.length, 0);
    assert.equal(await db.TournamentRound.count({ where: { tournament_id: id } }), 0);
});

test('tournaments are on the schedule by themselves', async () => {
    const { id, admin, signup } = await make({ team_size: 1, name: 'Chess', date_start: '2027-02-20T10:00:00Z' });
    await db.ScheduleItem.bulkCreate([['Early', 9], ['Late', 11]].map(([title, hour]) => ({ gathering_id: gathering.id, title, kind: 'general', visible: true, approved: true, date_start: new Date(Date.UTC(2027, 1, 20, hour)) })));
    const items = async (visit = guest) => JSON.parse((await visit('/api/schedule')).text).items;
    const find = async () => (await items()).find((item) => item.tournament === id);
    assert.deepEqual((await items()).map((item) => item.title).filter((title) => ['Early', 'Chess', 'Late'].includes(title)), ['Early', 'Chess', 'Late']);
    assert.deepEqual([(await find()).state, (await find()).kind], [null, 'tournament']);

    await signup(0);
    await signup(1);
    const [match] = (await admin('/start')).matches;
    assert.equal((await find()).state, 'now');
    await admin(`/matches/${match.id}`, { teams: match.teams, scores: [1, 0] });
    assert.equal((await find()).state, 'past');
    assert.match((await find()).description, /Winner: P[01]/);

    await post(staff, '/api/admin/tournaments', { ...settings, id, team_size: 1, name: 'Chess', visible: false });
    assert.equal(await find(), undefined);
    assert.match((await staff('/admin/schedule')).text, new RegExp(`"tournament":${id},`));
    // The schedule's own buttons can't touch it.
    assert.equal((await post(staff, '/api/admin/schedule', { id: `tournament-${id}`, title: 'X', kind: 'food', date_start: '2027-02-20T10:00:00Z' })).status, 404);
    await post(staff, `/api/admin/schedule/tournament-${id}/delete`);
    assert.ok(await db.Tournament.findByPk(id));
});

test('settings are checked, and hidden tournaments and other events stay private', async () => {
    for (const bad of [{ name: ' ' }, { kind: 'toString' }, { team_size: 0 }, { team_size: 33 }, { max_teams: 1 }, { max_teams: 65 }, { kind: 'robin', max_teams: 17 }, { date_start: '' }, { date_start: 'soon' }]) {
        assert.equal((await post(staff, '/api/admin/tournaments', { ...settings, ...bad })).status, 400, JSON.stringify(bad));
    }
    const { id } = await make({ visible: false, name: 'Surprise' });
    assert.doesNotMatch((await guest('/tournaments')).text, /Surprise/);
    assert.match((await staff('/admin/tournaments')).text, /Surprise/);
    assert.equal((await guest(`/tournaments/${id}`)).location, '/tournaments');
    assert.equal((await guest(`/api/tournaments/${id}`)).status, 404);
    assert.equal((await post(visits[0], `/api/tournaments/${id}/signup`, { name: 'X' })).status, 404);
    await db.Tournament.update({ gathering_id: gathering.id + 1 }, { where: { id } });
    assert.equal((await staff(`/admin/tournaments/${id}`)).location, '/admin/tournaments');
    assert.equal((await post(staff, `/api/admin/tournaments/${id}/delete`)).status, 404);
});

test('captains report scores, which count once both agree', async () => {
    const { id, admin, signup } = await make({ team_size: 1, captains_report: true });
    for (const i of [0, 1, 2, 3]) await signup(i);
    const report = (visit, match, scores) => post(visit, `/api/tournaments/${id}/report`, { match: match.id, teams: match.teams, scores });
    assert.equal((await report(visits[0], { id: 1, teams: [1, 2] }, [1, 0])).status, 409); // not started
    let data = await admin('/start');
    const [match, second, final] = data.matches;
    const visitOf = (team) => visits[people.findIndex((person) => person.id === data.teams.find((entry) => entry.id === team).captain_id)];
    const [one, two] = match.teams.map(visitOf);
    const outsider = visitOf(second.teams[0]);

    assert.equal((await report(guest, match, [2, 1])).status, 401);
    assert.equal((await report(visits[7], match, [2, 1])).status, 403); // on no team
    assert.equal((await report(outsider, match, [2, 1])).status, 403);
    assert.equal((await report(one, match, [1, 1])).status, 400);
    assert.equal((await report(one, final, [2, 1])).status, 409);

    // One report doesn't count yet, but staff and the other captain see it.
    data = await report(one, match, [2, 1]);
    assert.deepEqual([data.matches[0].scores, data.reports.length], [null, 1]);
    const look = async (visit) => JSON.parse((await visit(`/api/tournaments/${id}`)).text).reports.length;
    assert.deepEqual([await look(two), await look(outsider), await look(guest)], [1, 0, 0]);
    const manager = async () => (await staff('/admin/tournaments')).text;
    assert.match(await manager(), /1 score to check/);
    assert.equal(JSON.parse((await staff(`/api/admin/tournaments/${id}`)).text).reports[0].team, match.teams[0]);

    // They disagree, then the second captain corrects theirs.
    data = await report(two, match, [1, 2]);
    assert.deepEqual([data.matches[0].scores, data.reports.length], [null, 2]);
    data = await report(two, match, [2, 1]);
    assert.deepEqual([data.matches[0].scores, data.matches[0].agreed, data.reports.length, data.matches[2].teams[0]], [[2, 1], true, 0, match.teams[0]]);
    assert.doesNotMatch(await manager(), /to check/);
    assert.equal((await report(two, match, [0, 9])).status, 409);

    // Staff can clear it, and then the old reports are gone.
    data = await admin(`/matches/${match.id}`, { teams: match.teams, scores: null });
    assert.deepEqual([data.matches[0].scores, data.reports.length], [null, 0]);
    data = await report(two, match, [1, 0]);
    assert.equal(data.matches[0].scores, null);
    data = await admin(`/matches/${match.id}`, { teams: match.teams, scores: [3, 1] });
    assert.deepEqual([data.matches[0].scores, data.matches[0].agreed, data.reports.length], [[3, 1], false, 0]);

    // A report for a match that got other teams after a correction doesn't count.
    await admin(`/matches/${second.id}`, { teams: second.teams, scores: [1, 0] });
    await report(one, { id: final.id, teams: [match.teams[0], second.teams[0]] }, [5, 0]);
    data = await admin(`/matches/${second.id}`, { teams: second.teams, scores: [0, 1] });
    assert.equal(data.reports.length, 0);
    await admin('/reset');
    assert.equal(await db.TournamentReport.count({ where: { tournament_id: id } }), 0);
});

test('captains can only report scores when that is on', async () => {
    const { id, admin, signup } = await make({ team_size: 1 }); // off for official ones
    for (const i of [0, 1]) await signup(i);
    const { matches: [match], teams, captains_report } = await admin('/start');
    assert.equal(captains_report, false);
    const captain = visits[people.findIndex((person) => person.id === teams[0].captain_id)];
    const report = () => post(captain, `/api/tournaments/${id}/report`, { match: match.id, teams: match.teams, scores: [1, 0] });
    const change = (captains_report) => post(staff, '/api/admin/tournaments', { ...settings, team_size: 1, id, captains_report });
    assert.equal((await report()).status, 403);
    assert.equal((await change(true)).captains_report, true);
    assert.equal((await change(undefined)).captains_report, true); // not on the form, so it stays
    assert.equal((await report()).reports.length, 1);
    assert.equal((await change(false)).reports.length, 0);
    assert.equal((await report()).status, 403);

    // On for suggested ones, and whoever runs it can turn it off.
    await db.Gathering.update({ date_stop: new Date(Date.now() + 86400000) }, { where: { id: gathering.id } });
    const suggested = await post(visits[0], '/api/tournaments', { ...settings, name: 'Reporting Cup' });
    const own = async (changes) => (await post(visits[0], '/api/tournaments', { ...settings, name: 'Reporting Cup', id: suggested.id, ...changes })).captains_report;
    assert.deepEqual([await own({}), await own({ captains_report: false }), await own({})], [true, false, false]);
    await post(staff, `/api/admin/tournaments/${suggested.id}/delete`);
    assert.equal(await db.TournamentReporting.count({ where: { tournament_id: suggested.id } }), 0);
});

test('in a boiloff, captains report their own score for staff to save', async () => {
    const { id, admin, signup } = await make({ team_size: 1, kind: 'boiloff', captains_report: true });
    for (const i of [0, 1, 2]) await signup(i);
    const [a, b, c] = (await admin('/start')).teams.map((team) => team.id);
    const report = (i, round, score) => post(visits[i], `/api/tournaments/${id}/report`, { round, score });
    assert.equal((await report(0, 1, 1.5)).status, 400);
    assert.equal((await report(0, 2, 5)).status, 409);
    let data = await report(0, 1, 5);
    assert.deepEqual([data.reports, data.rounds[0].every((entry) => entry.score === null)], [[{ match: 1, team: a, scores: [5] }], true]);
    await report(0, 1, 6);
    assert.equal((await report(1, 1, 7)).reports.length, 1); // only their own
    assert.match((await staff('/admin/tournaments')).text, /2 scores to check/);
    data = await admin('/round', { round: 1, scores: { [a]: 6, [b]: 7, [c]: 1 }, through: [a, b] });
    assert.equal(data.reports.length, 0);
    assert.equal((await report(2, 2, 5)).status, 403); // out
    await report(0, 2, 9);
    assert.equal((await admin('/round/undo', { round: 2 })).reports.length, 0);
    assert.equal((await report(0, 1, 9)).status, 409); // staff saved it
});

test('a visitor suggests a tournament, and runs it once staff approve it', async () => {
    const own = { ...settings, name: 'My Cup', team_size: 1 };
    const suggest = (visit, changes) => post(visit, '/api/tournaments', { ...own, ...changes });
    assert.equal((await suggest(guest)).status, 401);
    assert.equal((await suggest(visits[8])).status, 403); // no ticket
    await db.Gathering.update({ date_stop: new Date(Date.now() + 86400000) }, { where: { id: gathering.id } });
    assert.equal((await suggest(visits[0], { kind: 'x' })).status, 400);
    const { id } = await suggest(visits[0], { visible: true });
    const api = `/api/admin/tournaments/${id}`;
    const run = (path, json, visit = visits[0]) => post(visit, api + path, json);
    const page = async (visit, url) => { const { status, text } = await visit(url); return { status, text }; };

    // Only they and staff see it, and nothing can happen yet.
    assert.equal((await page(guest, `/tournaments/${id}`)).status, 302);
    assert.doesNotMatch((await page(visits[1], '/tournaments')).text, /My Cup/);
    assert.match((await page(visits[0], '/tournaments')).text, /My Cup/);
    assert.equal((await page(visits[1], `/admin/tournaments/${id}`)).status, 302);
    assert.equal((await page(visits[0], `/admin/tournaments/${id}`)).status, 200);
    assert.match((await page(staff, '/admin/tournaments')).text, /Waiting for approval/);
    assert.match((await page(staff, '/schedule')).text, /waiting for a decision">1</);
    assert.equal((await run('/approve')).status, 403);
    assert.equal((await run('/APPROVE')).status, 403);
    assert.equal((await run('/teams', { name: 'X' })).status, 403);
    assert.equal((await run('/start', {}, staff)).status, 409);
    await post(staff, '/api/admin/tournaments', { ...own, id, visible: true }); // can't skip the approval
    assert.equal((await db.Tournament.findByPk(id)).visible, false);
    assert.equal((await suggest(visits[0], { id, name: 'Our Cup' })).name, 'Our Cup');
    assert.equal((await suggest(visits[1], { id, name: 'Stolen' })).status, 403);

    assert.equal((await run('/approve', {}, staff)).run.approved, true);
    const { text } = await page(guest, `/tournaments/${id}`);
    assert.match(text, /not an official tournament.*P0 runs it/);
    assert.match(JSON.stringify(JSON.parse((await guest('/api/schedule')).text).items.find((item) => item.tournament === id)), /Unofficial, run by P0/);
    const renamed = await suggest(visits[0], { id, name: 'Rude Name', description: 'Rude', team_size: 1, signups_open: true });
    assert.deepEqual([renamed.name, renamed.description], ['Our Cup', '']);

    // They run it, but don't see who has a ticket, and can't add people who didn't sign up.
    for (const i of [0, 1, 2]) await post(visits[i], `/api/tournaments/${id}/signup`);
    const data = await run('/start');
    assert.deepEqual([data.started, data.free, data.role], [true, [], 'runner']);
    assert.equal((await run('/move', { user_id: people[5].id, team_id: data.teams[0].id })).status, 403);
    const match = data.matches.find((entry) => entry.number && entry.teams.every((team) => team && team !== 'bye'));
    assert.deepEqual((await run(`/matches/${match.id}`, { teams: match.teams, scores: [1, 0] })).matches.find((entry) => entry.id === match.id).scores, [1, 0]);
    assert.equal((await run('/delete')).status, 403);
    const other = (await make({})).id;
    assert.equal((await post(visits[0], `/api/admin/tournaments/${other}/start`)).status, 403);
    assert.equal((await post(visits[0], '/api/admin/tournaments', { ...own, id: other })).status, 403);
    assert.equal((await page(visits[0], '/admin/tournaments')).status, 302);

    // Staff ask for it to be official, and an admin signs off.
    const admin = await app.visitor({ siteUID: people[7].id, isStaff: true, isAdmin: true });
    const official = (visit, action) => run('/official', { action }, visit);
    for (const action of ['ask', 'approve']) assert.equal((await official(visits[0], action)).status, 403);
    assert.equal((await official(staff, 'approve')).status, 403);
    assert.deepEqual([(await official(staff, 'ask')).run.official, (await official(staff, 'x')).status], [false, 409]);
    assert.match((await page(admin, '/schedule')).text, /waiting for a decision">1</);
    assert.doesNotMatch((await page(staff, '/schedule')).text, /waiting for a decision/);
    assert.equal((await official(admin, 'approve')).run.official, true);
    assert.doesNotMatch((await page(guest, `/tournaments/${id}`)).text, /not an official/);
    assert.equal((await official(staff, 'revoke')).status, 403);
    assert.equal((await official(admin, 'revoke')).run.official, false);
    await run('/delete', {}, staff);
    assert.equal(await db.CommunityTournament.count(), 0);

    // There is a limit to how many can wait, and people can take theirs back.
    const ids = [];
    for (let i = 0; i < 3; i++) ids.push((await suggest(visits[0])).id);
    assert.match((await suggest(visits[0])).error, /already have 3/);
    assert.equal((await post(visits[0], `/api/admin/tournaments/${ids[0]}/delete`)).status, 200);
    for (const left of ids.slice(1)) await post(staff, `/api/admin/tournaments/${left}/delete`);
});

test('only staff and whoever runs a tournament see its Manage button', async () => {
    const button = async (visit, id) => (await visit(`/tournaments/${id}`)).text.includes(`href="/admin/tournaments/${id}"`);
    const { id } = await make({});
    assert.deepEqual([await button(guest, id), await button(visits[0], id), await button(staff, id)], [false, false, true]);
    await db.CommunityTournament.create({ tournament_id: id, gathering_id: gathering.id, user_id: people[0].id, approved: true, official: false });
    assert.deepEqual([await button(guest, id), await button(visits[0], id), await button(visits[1], id)], [false, true, false]);
    assert.equal((await guest(`/admin/tournaments/${id}`)).status, 302);
});

test('tournaments of past events can be seen, but not changed', async () => {
    const DAY = 24 * 60 * 60 * 1000;
    const event = (name, days, visible = true) => db.Gathering.create({ name, visible, date_start: new Date(Date.now() + (days - 1) * DAY), date_stop: new Date(Date.now() + days * DAY), createdAt: new Date(0) });
    const events = { old: await event('Old LAN', -400), older: await event('Older LAN', -800, false), planned: await event('Planned LAN', 90, false) };
    const add = async (where, name, changes) => {
        const { id } = await db.Tournament.create({ gathering_id: events[where].id, name, kind: 'single', team_size: 2, date_start: new Date(), signups_open: true, visible: true, started: true, ...changes });
        for (const seed of [0, 1]) {
            const team = await db.TournamentTeam.create({ tournament_id: id, name: `${name} ${seed}`, captain_id: people[seed].id, disabled: false, seed });
            await db.TournamentPlayer.create({ tournament_id: id, team_id: team.id, user_id: people[seed].id });
        }
        return id;
    };
    const won = await add('old', 'Won Cup');
    await db.TournamentResult.create({ tournament_id: won, match: 1, score1: 1, score2: 2 });
    await add('older', 'Stopped Cup');
    const secret = [await add('old', 'Hidden Cup', { visible: false }), await add('old', 'Never Cup', { started: false }), await add('planned', 'Planned Cup')];

    const { text } = await guest('/tournaments/past');
    assert.ok(text.indexOf('Old LAN') > 0 && text.indexOf('Old LAN') < text.indexOf('Older LAN'));
    assert.match(text, /Won Cup[\s\S]*🏆 Won Cup 1[\s\S]*Stopped Cup[\s\S]*Not finished/);
    assert.doesNotMatch(text, /Hidden Cup|Never Cup|Planned Cup|Rocket/);
    assert.match((await guest('/tournaments')).text, /href="\/tournaments\/past"/);

    for (const visit of [guest, visits[0], staff]) {
        const page = await visit(`/tournaments/${won}`);
        assert.equal(page.status, 200);
        assert.match(page.text, /Played at Old LAN/);
        assert.doesNotMatch(page.text, new RegExp(`/admin/tournaments/${won}`));
        for (const id of secret) assert.equal((await visit(`/tournaments/${id}`)).location, '/tournaments');
    }
    assert.equal((await post(visits[0], `/api/tournaments/${won}/rename`, { name: 'X' })).status, 404);
    assert.equal((await post(staff, `/api/admin/tournaments/${won}/delete`)).status, 404);
});

test('seeded teams come first in the draw, in their order', async () => {
    const { id, admin, api } = await make({ team_size: 1 });
    let data;
    for (let i = 0; i < 6; i++) data = await admin('/teams', { name: `T${i}` });
    const ids = Object.fromEntries(data.teams.map((team) => [team.name, team.id]));
    const seed = (name, place) => admin(`/teams/${ids[name]}/seed`, { place });
    const seeds = ({ teams }) => teams.filter((team) => team.seeded).sort((a, b) => a.seeded - b.seeded).map((team) => team.name);
    assert.equal((await post(visits[0], `${api}/teams/${ids.T0}/seed`, { place: 1 })).status, 403);
    for (const wrong of [undefined, 0, -1, 'x']) assert.equal((await seed('T0', wrong)).status, 400, String(wrong));
    await seed('T5', 1);
    await seed('T3', 2);
    await seed('T4', 9); // goes last
    assert.deepEqual(seeds(await seed('T4', 1)), ['T4', 'T5', 'T3']);
    assert.deepEqual(seeds(await seed('T5', null)), ['T4', 'T3']);
    await seed('T0', 2);
    assert.deepEqual(seeds(await admin(`/teams/${ids.T0}`, { disabled: true })), ['T4', 'T3']);
    assert.equal((await seed('T0', 1)).status, 409);
    assert.doesNotMatch((await guest(`/api/tournaments/${id}`)).text, /seeded/);

    const draw = async () => (await db.TournamentTeam.findAll({ where: { tournament_id: id }, order: [['seed', 'ASC']] })).filter((team) => team.seed !== null).map((team) => team.name);
    data = await admin('/start');
    const order = await draw();
    assert.deepEqual([order.slice(0, 2), [...order].sort()], [['T4', 'T3'], ['T1', 'T2', 'T3', 'T4', 'T5']]);
    // The first round: the two seeds are in different halves, and both have a bye.
    const first = data.matches.filter((match) => match.round === 1).map((match) => match.teams);
    assert.deepEqual([first[0], first[2]], [[ids.T4, 'bye'], [ids.T3, 'bye']]);
    assert.equal((await seed('T1', 1)).status, 409);
    assert.deepEqual(seeds(await admin('/reset')), ['T4', 'T3']); // kept for the next start

    await post(staff, '/api/admin/tournaments', { ...settings, id, team_size: 1, kind: 'boiloff' });
    assert.equal((await seed('T1', 1)).status, 409);
    await admin('/delete');
    assert.equal(await db.TournamentSeeding.count({ where: { tournament_id: id } }), 0);
});
