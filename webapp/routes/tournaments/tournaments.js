const { randomInt } = require('node:crypto');
const express = require('express');
const db = require('../database');
const { scriptJSON, parseDate, positiveInt } = require('../../lib/util');
const { KINDS, MAX_TEAMS, SCORED, CAN_SEED, BYE, resolve } = require('../../lib/bracket');
const { MAX_TRIES, MAX_WAITING: MAX_SHOTS, UNITS, VOTERS, validValue, scoringOf, triesOf, retractVotes, votesFor, saveShot, sendShot, deleteTries } = require('../../lib/scores');
const { isJPEG } = require('../../lib/waiver_files');
const { drawn, outcome, reportsOf, captainsReport, communityOf, listTournaments, pastTournaments } = require('../../lib/tournaments');
const { publicSponsors, sponsorsOf, sponsorChoice, readSponsor, saveSponsor } = require('../../lib/sponsors');
const discordRooms = require('../../lib/discord_rooms');
const { pickedMessage } = require('../../lib/discord_signup');
const { MAX_NAME, refuse, inTurn, clean, ticketHolders, readTeamName, readPassword, checkNameIsFree, needTeam, signUp, joinTeam, fixCaptain, leaveTeam, ownTeam, enter, isOpen, addPlayer, setLooking, lookingFor, pickPlayer } = require('../../lib/signup');
const { buildHeaderMenu } = require('../partials/header_menu');
const { buildFooter } = require('../partials/footer');

const server = module.exports = express.Router();

const MAX_PER_TEAM = 32;
const MAX_WAITING = 3; // suggested tournaments one person can have waiting for approval at an event

function pageData(req, res) {
    return {
        layout: 'main',
        page_title: req.session.gatheringName,
        gatheringName: req.session.gatheringName,
        user_dropdown: buildHeaderMenu(req, res),
        footer: buildFooter(req, res),
        cartID: req.session.orderID,
        cartCount: req.session.orderCount,
        isStaff: req.session.isStaff,
    };
}

// Changes run one after another, also those from Discord.
const change = (action) => (req, res, next) => {
    inTurn(async () => {
        res.send(await action(req));
        const id = positiveInt(req.params.id);
        if (id) discordRooms.sync(id);
    }).catch((error) => {
        if (error.forVisitor) res.status(error.status).send({ error: error.message });
        else next(error);
    });
};

// Whether this visitor suggested the tournament with this ID, so they can run it.
async function runs({ session }, id) {
    return Boolean(session.siteUID && positiveInt(id) && await db.CommunityTournament.count({ where: { tournament_id: positiveInt(id), user_id: session.siteUID, gathering_id: session.gatheringID } }));
}

// A tournament at this event, or null. Only staff and whoever runs it (when "req.runs" is set) can see a hidden one.
function findTournament(req) {
    const { gatheringID, isStaff } = req.session;
    return db.Tournament.findOne({ where: { id: positiveInt(req.params.id), gathering_id: gatheringID, ...!(isStaff || req.runs) && { visible: true } } });
}
async function needTournament(req) {
    const tournament = await findTournament(req);
    if (!tournament) throw refuse(404, 'That tournament is gone. Refresh the page');
    return tournament;
}

// The IDs of the seeded teams that take part, best first.
async function seededTeams(tournament, teams) {
    if (!CAN_SEED.includes(tournament.kind)) return [];
    const taking = new Set(teams.filter((team) => !team.disabled).map((team) => team.id));
    const rows = await db.TournamentSeeding.findAll({ where: { tournament_id: tournament.id }, order: [['place', 'ASC']] });
    return rows.map((row) => row.team_id).filter((id) => taking.has(id));
}

// Everything the pages show. Staff also get who has no ticket, and who could still be put on a team.
async function describe(tournament, forStaff) {
    const where = { tournament_id: tournament.id };
    const teams = await db.TournamentTeam.findAll({ where, order: [['id', 'ASC']] });
    const players = await db.TournamentPlayer.findAll({ where, order: [['id', 'ASC']] });
    const looking = (await lookingFor(tournament)).map((user) => user.id);
    const holders = forStaff ? await ticketHolders(tournament.gathering_id) : new Set();
    const people = new Map((await db.User.findAll({ attributes: ['id', 'name', 'steamAvatar'], where: { id: [...new Set([...holders, ...looking, ...players.map((player) => player.user_id)])] } })).map((user) => [user.id, user]));
    const person = (id) => ({ id, name: people.get(id)?.name || 'Unknown', avatar: people.get(id)?.steamAvatar || null, ...forStaff && { ticket: holders.has(id) } });
    const state = await outcome(tournament, teams);
    const { matches, rounds, standings, podium, scoring, ranking, entries } = state;
    const tries = scoring && tournament.started ? await triesOf(tournament.id) : [];
    const { waiting, agreed } = await reportsOf(tournament, state);
    const seeded = forStaff ? await seededTeams(tournament, teams) : [];
    const playing = new Set(players.map((player) => player.user_id));
    return {
        id: tournament.id,
        name: tournament.name,
        run: (await communityOf(tournament.id)).get(tournament.id) || null,
        sponsor: (await sponsorsOf([tournament])).get(tournament.id) || null,
        game: tournament.game,
        description: tournament.description,
        kind: tournament.kind,
        team_size: tournament.team_size,
        max_teams: tournament.max_teams,
        date_start: tournament.date_start,
        signups_open: tournament.signups_open,
        open: isOpen(tournament) && !scoring?.closed,
        visible: tournament.visible,
        started: tournament.started,
        captains_report: await captainsReport(tournament.id),
        teams: teams.map((team) => ({
            id: team.id,
            name: team.name,
            captain_id: team.captain_id,
            disabled: team.disabled,
            locked: Boolean(team.join_password), // never the password itself
            ...forStaff && { seeded: seeded.indexOf(team.id) + 1 || null },
            players: players.filter((player) => player.team_id === team.id).map((player) => person(player.user_id)),
        })),
        matches: matches.map(({ source, ...match }) => ({ ...match, agreed: agreed.has(match.id) })),
        reports: waiting,
        rounds,
        standings,
        podium,
        ...scoring && {
            scoring, ranking,
            tries: tries.map(({ id, team_id: team, value, title, status, file, reason, won_by, createdAt: date }) => ({ id, team, value, title, status, file, reason, won_by, date })),
            ...entries && { entries },
        },
        looking: looking.map(person),
        // Whoever is looking for a team comes first.
        ...forStaff && {
            free: [...new Set([...holders, ...looking])].filter((id) => !playing.has(id) && people.has(id))
                .map((id) => ({ ...person(id), looking: looking.includes(id) }))
                .sort((a, b) => b.looking - a.looking || a.name.localeCompare(b.name)),
        },
    };
}

// Visitors who run their own tournament need a linked Discord account to add channels, so it is known who they are there. Staff don't.
const canOpenChannels = async ({ isStaff, siteUID }) => Boolean(isStaff || await db.DiscordLink.count({ where: { user_id: siteUID || null } }));

// What the management page shows: everything for staff. Who runs their own tournament only sees who is looking for a team, not all ticket holders.
async function manage({ session }, tournament) {
    const data = await describe(tournament, true);
    if (data.entries) {
        data.votes = await db.TournamentVote.count({ where: { tournament_id: tournament.id } }); // only how many there are
        const names = new Map((await db.User.findAll({ attributes: ['id', 'name'], where: { id: data.tries.map((row) => row.won_by).filter(Boolean) } })).map((user) => [user.id, user.name]));
        for (const row of data.tries) row.won_by = row.won_by && (names.get(row.won_by) || 'Unknown');
    }
    if (!session.isStaff) data.free = data.free.filter((player) => player.looking);
    else data.sponsor_choice = await sponsorChoice(tournament);
    const discord = await discordRooms.stateOf(tournament.id);
    if (discord) discord.can_open = await canOpenChannels(session);
    return { ...data, my_id: session.siteUID || null, discord, can_seed: CAN_SEED.includes(tournament.kind), role: session.isAdmin ? 'admin' : session.isStaff ? 'staff' : 'runner' };
}

// ---- For everyone ----

const listOf = (names) => Object.entries(names).map(([id, name]) => ({ id, name }));
const formData = { kinds: listOf(KINDS), units: listOf(UNITS), voters: listOf(VOTERS), MAX_PER_TEAM, MAX_TRIES };
const isOver = ({ gatheringStop }) => Boolean(gatheringStop && new Date(gatheringStop) < new Date());

server.get('/tournaments', async (req, res) => {
    const { gatheringID: gathering_id, gatheringStart, siteUID, isStaff } = req.session;
    const own = siteUID ? await db.CommunityTournament.findAll({ where: { gathering_id, user_id: siteUID } }) : [];
    res.render('tournaments', {
        ...pageData(req, res),
        ...formData,
        tournaments: await listTournaments({ gathering_id, visible: true }),
        own: own.length ? await listTournaments({ gathering_id, id: own.map((row) => row.tournament_id) }) : [],
        hasPast: await db.Tournament.count({ where: (await pastTournaments(gathering_id)).where }) > 0,
        canSuggest: !isStaff && !isOver(req.session) && await db.hasTicket(req.session),
        startJSON: scriptJSON(gatheringStart),
    });
});

// What was played at earlier events, and who won.
server.get('/tournaments/past', async (req, res) => {
    const { events, where } = await pastTournaments(req.session.gatheringID);
    const list = await listTournaments(where);
    res.render('tournaments_past', {
        ...pageData(req, res),
        events: events.map(({ id, name, date_start }) => ({ name, date_start, tournaments: list.filter((tournament) => tournament.gathering_id === id) }))
            .filter((event) => event.tournaments.length),
    });
});

// Suggests a tournament, or changes your own. Nobody else sees it until staff approve it.
server.post('/api/tournaments', change(async (req) => {
    const { gatheringID: gathering_id, siteUID } = req.session;
    if (!siteUID) throw refuse(401, 'Please log in first');
    const body = req.body || {};
    const values = readSettings(body);
    const scoring = readScoring(body);
    if (!body.id) {
        if (isOver(req.session)) throw refuse(403, 'This event is over');
        if (!await db.hasTicket(req.session)) throw refuse(403, 'You need a ticket for this event to suggest a tournament');
        if (await db.CommunityTournament.count({ where: { gathering_id, user_id: siteUID, approved: false } }) >= MAX_WAITING) {
            throw refuse(400, `You already have ${MAX_WAITING} suggestions waiting. Staff need to look at those first`);
        }
        const { id } = await db.Tournament.create({ ...values, gathering_id, started: false, visible: false });
        await db.CommunityTournament.create({ tournament_id: id, gathering_id, user_id: siteUID, approved: false, official: false, asked_by: null });
        await saveReporting(id, body);
        await saveScoring(id, scoring);
        return { id };
    }
    req.params.id = body.id;
    req.runs = await runs(req, body.id);
    if (!req.runs) throw refuse(403, 'You can only change your own tournaments');
    const tournament = await needTournament(req);
    if (tournament.started && values.kind !== tournament.kind) throw refuse(409, 'The format can only change before the start');
    const { approved } = (await communityOf(tournament.id)).get(tournament.id);
    // Staff approved these, so only staff can change them.
    if (approved) for (const name of ['name', 'game', 'description']) values[name] = tournament[name];
    await saveScoring(tournament.id, scoring);
    await tournament.update(values);
    await saveReporting(tournament.id, body);
    return manage(req, tournament);
}));

// How many votes someone can give, and how many they gave to each of these entries. Votes for one that was taken out are free again.
async function votesOf(tournament, user_id, entries) {
    const { length: most } = await votesFor(tournament, await scoringOf(tournament), user_id);
    const votes = await db.TournamentVote.findAll({ where: { tournament_id: tournament.id, user_id, try_id: entries.map((entry) => entry.id) } });
    const counts = {};
    for (const { try_id } of votes) counts[try_id] = (counts[try_id] || 0) + 1;
    return { most, entries: counts };
}

// What this visitor can do. "team" is the ID of the team they are on.
async function forVisitor(tournament, session) {
    const { siteUID } = session;
    const data = await describe(tournament, false);
    const mine = siteUID ? data.teams.find((team) => team.players.some((player) => player.id === siteUID)) : null;
    // Only the teams in a match see what was reported for it.
    const own = new Set(data.matches.filter((match) => mine && match.teams.includes(mine.id)).map((match) => match.id));
    data.reports = data.reports.filter((report) => (data.kind === 'boiloff' ? report.team === mine?.id : own.has(report.match)));
    // Everyone sees the ranking, but only their own tries.
    if (data.tries) data.tries = data.tries.filter((row) => row.team === mine?.id).map(({ won_by, ...row }) => row);
    if (data.entries) {
        if (data.scoring.phase === 'entries') data.entries = []; // they show once voting opens
        data.my_votes = siteUID ? await votesOf(tournament, siteUID, data.entries) : { most: 0, entries: {} };
    }
    return { ...data, me: { id: siteUID || null, team: mine?.id || null, ticket: await db.hasTicket(session), staff: Boolean(session.isStaff) } };
}

// A tournament from an earlier event, and the name of that event. Nobody can change these any more.
async function findPast(req) {
    const { events, where } = await pastTournaments(req.session.gatheringID);
    const tournament = await db.Tournament.findOne({ where: { ...where, id: positiveInt(req.params.id) } });
    return tournament && { tournament, event: events.find((event) => event.id === tournament.gathering_id).name };
}

server.get('/tournaments/:id', async (req, res) => {
    const current = await findTournament(req);
    const past = current ? null : await findPast(req);
    const tournament = current || past?.tournament;
    if (!tournament) return res.redirect('/tournaments');
    const data = await forVisitor(tournament, req.session);
    if (past) Object.assign(data, { past: true, signups_open: false, open: false, captains_report: false, reports: [], looking: [] });
    const run = (await communityOf(tournament.id)).get(tournament.id);
    res.render('tournament', {
        ...pageData(req, res),
        tournament: tournament.toJSON(),
        kind: KINDS[tournament.kind],
        solo: tournament.team_size === 1,
        boiloff: tournament.kind === 'boiloff',
        scored: SCORED.includes(tournament.kind),
        contest: tournament.kind === 'contest',
        station: tournament.kind === 'station',
        run,
        sponsor: data.sponsor,
        sponsorJSON: scriptJSON(data.sponsor),
        runner: run?.name || 'our staff',
        unofficial: run && !run.official,
        pastEvent: past?.event,
        canManage: !past && Boolean(req.session.isStaff || (req.session.siteUID && run?.id === req.session.siteUID)),
        tournamentJSON: scriptJSON(data),
    });
});

// Lets a page that stays open, such as on a big screen at the event, keep up.
server.get('/api/tournaments/:id', async (req, res) => {
    const tournament = await findTournament(req);
    if (!tournament) return res.status(404).send({ error: 'That tournament is gone' });
    res.send(await forVisitor(tournament, req.session));
});

// Saves whether captains can report scores, if the form says so.
async function saveReporting(tournament_id, { captains_report: allowed }) {
    if (typeof allowed === 'boolean') await db.TournamentReporting.upsert({ tournament_id, allowed });
}

// Checks the settings that only high score tournaments have. Null for the others.
function readScoring(body) {
    if (!SCORED.includes(body.kind)) return null;
    const tries = body.tries ? positiveInt(body.tries) : null;
    if (body.tries && !(tries && tries <= MAX_TRIES)) throw refuse(400, `Everyone can have 1 to ${MAX_TRIES} tries. Leave it empty for no limit`);
    const contest = body.kind === 'contest';
    if (!contest && !Object.hasOwn(UNITS, body.unit)) throw refuse(400, 'Choose what is counted');
    let date_stop, vote_stop;
    try {
        date_stop = parseDate(body.scores_stop);
        vote_stop = contest ? parseDate(body.vote_stop) : null;
    } catch (error) {
        throw refuse(400, error.message);
    }
    if (contest) {
        if (!date_stop || !vote_stop) throw refuse(400, 'Choose when voting opens and closes');
        if (vote_stop <= date_stop) throw refuse(400, 'Voting has to close after it opens');
        const voters = body.voters ?? 'ticket';
        if (!Object.hasOwn(VOTERS, voters)) throw refuse(400, 'Choose who can vote');
        return { tries: tries || 1, unit: 'votes', low_wins: false, date_stop, vote_stop, voters };
    }
    return { tries, unit: body.unit, low_wins: body.low_wins === true, date_stop, vote_stop };
}
async function saveScoring(tournament_id, settings) {
    if (!settings) return;
    const { voters, ...values } = settings;
    const row = await db.TournamentScoring.findOne({ where: { tournament_id } });
    if (!row) {
        await db.TournamentScoring.create({ ...values, tournament_id, finished: false });
        if (voters) await db.TournamentVoters.create({ tournament_id, voters });
        return;
    }
    if (row.unit !== values.unit && await db.TournamentTry.count({ where: { tournament_id } })) throw refuse(409, 'There are scores already, so points and time can no longer be changed');
    if (row.finished && row.low_wins !== values.low_wins) throw refuse(409, 'It is finished. Reopen it first');
    if (voters) {
        const known = await db.TournamentVoters.findOne({ where: { tournament_id } });
        const changed = voters !== (known?.voters || 'ticket');
        if (changed && await db.TournamentVote.count({ where: { tournament_id } })) throw refuse(409, 'People have voted already, so who can vote can no longer change');
        const moved = +row.date_stop !== +values.date_stop || +row.vote_stop !== +values.vote_stop;
        if (row.finished && moved) throw refuse(409, 'It is finished. Reopen it first');
        if (values.date_stop > new Date() && await db.TournamentVote.count({ where: { tournament_id } })) throw refuse(409, 'People have voted already, so voting can only close at another time');
        if (changed) await db.TournamentVoters.upsert({ tournament_id, voters });
    }
    await row.update(values);
    if (values.vote_stop > new Date()) {
        // Voting goes on, so what was decided after it closed no longer counts, and tickets may have changed hands.
        await db.TournamentTry.update({ won: null, won_by: null }, { where: { tournament_id } });
        await retractVotes((await db.TournamentVote.findAll({ where: { tournament_id } })).map((vote) => vote.user_id));
    }
}

// Checks what was filled in on the form for a tournament, and returns the values to save.
function readSettings(body) {
    const values = {
        name: clean(body.name),
        game: clean(body.game),
        description: clean(body.description),
        kind: body.kind,
        team_size: positiveInt(body.team_size),
        max_teams: body.max_teams ? positiveInt(body.max_teams) : null,
        signups_open: body.signups_open === true,
    };
    if (!values.name || values.name.length > 100) throw refuse(400, 'Enter a name of up to 100 characters');
    if (values.game.length > 100) throw refuse(400, 'The game can be up to 100 characters');
    if (values.description.length > 5000) throw refuse(400, 'The rules can be up to 5000 characters');
    if (!Object.hasOwn(KINDS, values.kind)) throw refuse(400, 'Choose a format');
    if (SCORED.includes(values.kind)) values.team_size = 1; // everyone plays for themselves
    if (!values.team_size || values.team_size > MAX_PER_TEAM) throw refuse(400, `A team can have 1 to ${MAX_PER_TEAM} players`);
    const limit = MAX_TEAMS[values.kind];
    if (body.max_teams && !(values.max_teams >= 2 && values.max_teams <= limit)) throw refuse(400, `This format needs 2 to ${limit} teams`);
    try {
        values.date_start = parseDate(body.date_start);
    } catch (error) {
        throw refuse(400, error.message);
    }
    if (!values.date_start) throw refuse(400, 'Choose when it starts');
    return values;
}

function needLogin({ session }) {
    if (!session.siteUID) throw refuse(401, 'Please log in first');
    return session.siteUID;
}

server.post('/api/tournaments/:id/signup', change(async (req) => {
    const user_id = needLogin(req);
    const tournament = await needTournament(req);
    await signUp(tournament, user_id, req.body || {});
    return forVisitor(tournament, req.session);
}));

server.post('/api/tournaments/:id/join', change(async (req) => {
    const user_id = needLogin(req);
    const tournament = await needTournament(req);
    await joinTeam(tournament, user_id, req.body || {});
    return forVisitor(tournament, req.session);
}));

// On or off the list of people looking for a team.
server.post('/api/tournaments/:id/looking', change(async (req) => {
    const user_id = needLogin(req);
    const tournament = await needTournament(req);
    await setLooking(tournament, user_id, req.body?.looking === true);
    return forVisitor(tournament, req.session);
}));

// A captain adds someone from that list to their team.
server.post('/api/tournaments/:id/pick', change(async (req) => {
    const captain_id = needLogin(req);
    const tournament = await needTournament(req);
    const team = await pickPlayer(tournament, captain_id, req.body?.user_id);
    discordRooms.tellUser(positiveInt(req.body.user_id), await pickedMessage(tournament, team, captain_id));
    return forVisitor(tournament, req.session);
}));

server.post('/api/tournaments/:id/leave', change(async (req) => {
    const tournament = await needTournament(req);
    await leaveTeam(tournament, req.session.siteUID || null);
    return forVisitor(tournament, req.session);
}));

server.post('/api/tournaments/:id/rename', change(async (req) => {
    const tournament = await needTournament(req);
    const team = await ownTeam(tournament, req.session.siteUID || null);
    const name = readTeamName(req.body?.name);
    await checkNameIsFree(tournament, name, team.id);
    await team.update({ name });
    return forVisitor(tournament, req.session);
}));

// Sets the password for joining the team. An empty one lets anyone join.
server.post('/api/tournaments/:id/password', change(async (req) => {
    const tournament = await needTournament(req);
    const team = await ownTeam(tournament, req.session.siteUID || null);
    await team.update({ join_password: await readPassword(req.body?.password) });
    return forVisitor(tournament, req.session);
}));

// A match that both teams are known for: { match, before, order, results }. "seen" are the teams they saw, in case it changed.
async function findMatch(tournament, id, seen) {
    const where = { tournament_id: tournament.id };
    const order = drawn(await db.TournamentTeam.findAll({ where }));
    const results = new Map((await db.TournamentResult.findAll({ where })).map((row) => [row.match, [row.score1, row.score2]]));
    const before = tournament.started ? resolve(tournament.kind, order, results) : [];
    const match = before.find((entry) => entry.id === positiveInt(id));
    if (!match || !match.teams.every((team) => team && team !== BYE) || !Array.isArray(seen) || match.teams.some((team, i) => team !== seen[i])) {
        throw refuse(409, 'This match has changed. Refresh the page');
    }
    return { match, before, order, results };
}
function checkScores(tournament, scores) {
    if (!Array.isArray(scores) || scores.length !== 2 || !scores.every((score) => Number.isInteger(score) && score >= 0 && score <= 99999)) throw refuse(400, 'Enter both scores as whole numbers');
    if (scores[0] === scores[1] && tournament.kind !== 'robin') throw refuse(400, 'Someone has to win. If you only know who won, enter 1 and 0');
}

// Makes a score official, or clears it when "scores" is null.
async function saveScores(tournament, id, seen, scores, entered_by) {
    const { match, before, order, results } = await findMatch(tournament, id, seen);
    if (scores === null) {
        results.delete(match.id);
    } else {
        checkScores(tournament, scores);
        results.set(match.id, scores);
    }
    // Matches that were already played must keep the same teams.
    const after = new Map(resolve(tournament.kind, order, results).map((entry) => [entry.id, entry]));
    const broken = before.find((entry) => entry.scores && entry.id !== match.id && entry.teams.some((team, i) => team !== after.get(entry.id)?.teams[i]));
    if (broken) throw refuse(409, `Match ${broken.number} was already played by the teams from this one. Clear its score first`);

    const where = { tournament_id: tournament.id, match: match.id };
    await db.TournamentResult.destroy({ where });
    if (scores) await db.TournamentResult.create({ ...where, score1: scores[0], score2: scores[1], entered_by });
}

// The last round of a boiloff: { round, rows }. "seen" is the round they were looking at, in case it changed.
async function lastRound(tournament, seen) {
    const round = await db.TournamentRound.max('round', { where: { tournament_id: tournament.id } });
    if (!round || round !== seen) throw refuse(409, 'This round has changed. Refresh the page');
    return { round, rows: await db.TournamentRound.findAll({ where: { tournament_id: tournament.id, round } }) };
}

const validRoundScore = (score) => Number.isInteger(score) && Math.abs(score) <= 9999999;

// A captain reports the score of their match: { match, teams, scores }. When both captains report the same, it is official.
// In a boiloff they report their own team's score: { round, score }, and staff take it from there.
server.post('/api/tournaments/:id/report', change(async (req) => {
    const { siteUID } = req.session;
    if (!siteUID) throw refuse(401, 'Please log in first');
    const tournament = await needTournament(req);
    if (!await captainsReport(tournament.id)) throw refuse(403, "Captains can't report scores in this tournament. Tell whoever runs it how it went");
    if (!tournament.started) throw refuse(409, "The tournament hasn't started yet");
    const team = await db.TournamentTeam.findOne({ where: { tournament_id: tournament.id, captain_id: siteUID } });
    if (!team) throw refuse(403, 'Only captains can report scores');
    const body = req.body || {};
    const report = async (match, values) => {
        const key = { tournament_id: tournament.id, match, team_id: team.id };
        await db.TournamentReport.destroy({ where: key });
        await db.TournamentReport.create({ ...key, ...values, entered_by: siteUID });
    };

    if (tournament.kind === 'boiloff') {
        const { round, rows } = await lastRound(tournament, body.round);
        const row = rows.length > 1 && rows.find((entry) => entry.team_id === team.id);
        if (!row) throw refuse(403, 'Your team is not playing in this round');
        if (row.score !== null) throw refuse(409, 'Your score was already entered. If it is wrong, ask whoever runs the tournament');
        if (!validRoundScore(body.score)) throw refuse(400, 'The score must be a whole number');
        await report(round, { score1: body.score });
        return forVisitor(tournament, req.session);
    }

    const { match } = await findMatch(tournament, body.match, body.teams);
    if (!match.teams.includes(team.id)) throw refuse(403, 'Your team is not in this match');
    if (match.scores) throw refuse(409, 'This match already has a score. If it is wrong, ask whoever runs the tournament');
    checkScores(tournament, body.scores);
    const [team1, team2] = match.teams;
    const [score1, score2] = body.scores;
    await report(match.id, { team1, team2, score1, score2 });
    const same = await db.TournamentReport.count({ where: { tournament_id: tournament.id, match: match.id, team_id: match.teams, team1, team2, score1, score2 } });
    if (same === 2) await saveScores(tournament, match.id, match.teams, body.scores, siteUID);
    return forVisitor(tournament, req.session);
}));

// ---- High scores ----

// The settings of a tournament that is taking scores.
async function needScoring(tournament, kinds) {
    if (!kinds.includes(tournament.kind)) throw refuse(409, 'That has changed. Refresh the page');
    if (!tournament.started) throw refuse(409, "The tournament hasn't started yet");
    const scoring = await scoringOf(tournament);
    if (scoring.finished) throw refuse(409, 'The tournament is finished');
    return scoring;
}
function checkValue(scoring, value) {
    if (!validValue(scoring.unit, value)) throw refuse(400, scoring.unit === 'time' ? 'Enter a time, such as 1:23.45' : 'The score must be a whole number');
}
// Whether this player can have another score. Rejected ones don't count.
async function checkCanTry(tournament, scoring, team) {
    if (scoring.closed) throw refuse(409, scoring.phase ? 'Voting has started. No new entries are taken' : 'The time is up. No new scores are taken');
    if (team.disabled) throw refuse(409, `${team.name} is not taking part`);
    const used = await db.TournamentTry.count({ where: { team_id: team.id, status: ['waiting', 'counted'] } });
    if (scoring.tries && used >= scoring.tries) throw refuse(409, scoring.phase ? (scoring.tries === 1 ? 'You already have an entry' : `You already have ${scoring.tries} entries`) : `All ${scoring.tries} tries are used`);
}
// Staff and whoever runs it can play along, but someone else has to enter and check their scores.
async function checkNotOwn(req, team_id) {
    if (await db.TournamentPlayer.count({ where: { team_id, user_id: req.session.siteUID || null } })) throw refuse(403, "You can't enter or check your own score. Ask someone else");
}

// A player sends in a score with a screenshot, which the page has already made a JPEG in two sizes. In a contest it has a title instead.
server.post('/api/tournaments/:id/submit', change(async (req) => {
    const user_id = needLogin(req);
    const tournament = await needTournament(req);
    const scoring = await needScoring(tournament, ['remote', 'contest']);
    const contest = tournament.kind === 'contest';
    const player = await db.TournamentPlayer.findOne({ where: { tournament_id: tournament.id, user_id } });
    if (!player) throw refuse(403, 'Sign up first');
    const team = await needTeam(tournament, player.team_id);
    await checkCanTry(tournament, scoring, team);
    if (await db.TournamentTry.count({ where: { team_id: team.id, status: 'waiting' } }) >= MAX_SHOTS) throw refuse(409, 'Wait until your other scores have been checked');
    const title = contest ? clean(req.body?.title) : null;
    if (title?.length > 100) throw refuse(400, 'The title can be up to 100 characters');
    const value = contest ? 0 : /^-?\d{1,9}$/.test(req.body?.value) ? Number(req.body.value) : null;
    if (!contest) checkValue(scoring, value);
    const { photo, small } = req.files || {};
    if (!await isJPEG(photo) || !await isJPEG(small)) throw refuse(400, contest ? 'Add a screenshot' : 'Add a screenshot that shows your score');
    const file = await saveShot(photo, small);
    // Entries from staff don't have to be approved. In a score tournament, someone else still checks theirs.
    const approved = contest && Boolean(req.session.isStaff);
    await db.TournamentTry.create({ tournament_id: tournament.id, team_id: team.id, value, title: title || null, status: approved ? 'counted' : 'waiting', file, reason: null, entered_by: user_id, checked_by: approved ? user_id : null });
    return forVisitor(tournament, req.session);
}));

// Changes how many votes someone gives to an entry in a contest: { entry, count }. How many they have depends on who can vote.
server.post('/api/tournaments/:id/vote', change(async (req) => {
    const user_id = needLogin(req);
    const tournament = await needTournament(req);
    const scoring = await needScoring(tournament, ['contest']);
    if (scoring.phase !== 'voting') throw refuse(409, scoring.phase === 'closed' ? 'Voting has closed' : "Voting hasn't opened yet");
    const own = await votesFor(tournament, scoring, user_id); // ticket IDs, or a single null
    if (!own.length) throw refuse(403, 'You need a ticket for this event that is paid to vote');
    const { entries } = await outcome(tournament, await db.TournamentTeam.findAll({ where: { tournament_id: tournament.id } }));
    const { entry: try_id, count } = req.body || {};
    const entry = entries.find((row) => row.id === try_id);
    if (!entry) throw refuse(404, 'That entry is gone. Refresh the page');
    if (!Number.isInteger(count) || count < 0) throw refuse(400, 'Choose how many votes');
    if (await db.TournamentPlayer.count({ where: { team_id: entry.team, user_id } })) throw refuse(403, "You can't vote for your own entry");

    const where = { tournament_id: tournament.id };
    const votes = (await db.TournamentVote.findAll({ where: { ...where, user_id } }))
        .filter((vote) => own.includes(vote.ticket_id) && entries.some((row) => row.id === vote.try_id));
    const single = own.length === 1; // a single vote just moves
    const kept = votes.filter((vote) => vote.try_id !== try_id && !(single && count)).map((vote) => vote.ticket_id);
    const mine = votes.filter((vote) => vote.try_id === try_id).map((vote) => vote.ticket_id);
    const free = own.filter((id) => !kept.includes(id)).sort((a, b) => mine.includes(b) - mine.includes(a) || a - b);
    if (count > free.length) throw refuse(409, `You have ${own.length} ${single ? 'vote' : 'votes'}. Take one back from another entry first`);
    await db.sequelize.transaction(async (transaction) => {
        // A free ticket can still have a vote for an entry that was taken out.
        for (const ticket_id of free) await db.TournamentVote.destroy({ where: { ...where, ticket_id, ...ticket_id === null && { user_id } }, transaction });
        await db.TournamentVote.bulkCreate(free.slice(0, count).map((ticket_id) => ({ ...where, ticket_id, user_id, try_id })), { transaction });
    });
    return forVisitor(tournament, req.session);
}));

// A screenshot. Small versions end in _small. Everyone can see the ones of the top three, and all entries in a contest once
// voting opens. The others are for who sent them in, staff, and whoever runs the tournament.
async function isPublicShot(tournament, file) {
    const { scoring, ranking, entries } = await outcome(tournament, await db.TournamentTeam.findAll({ where: { tournament_id: tournament.id } }));
    const list = !entries ? ranking : scoring.phase === 'entries' ? [] : entries;
    return Boolean(list?.some((entry) => entry.file === file));
}
server.get('/tournaments/shot/:name', async (req, res) => {
    const [, file, small] = /^([0-9a-f-]{36})(_small)?\.jpg$/.exec(req.params.name) || [];
    const row = file && await db.TournamentTry.findOne({ where: { file } });
    const tournament = row && await db.Tournament.findByPk(row.tournament_id);
    const { isStaff, siteUID } = req.session;
    const allowed = tournament && (isStaff
        || (siteUID && await db.TournamentPlayer.count({ where: { team_id: row.team_id, user_id: siteUID } }))
        || (siteUID && await db.CommunityTournament.count({ where: { tournament_id: tournament.id, user_id: siteUID } }))
        || (tournament.visible && await isPublicShot(tournament, file)));
    if (!allowed) return res.status(404).send('Not found');
    res.set({ 'Cache-Control': 'private, no-cache', 'X-Content-Type-Options': 'nosniff' }); // it may not stay in the top three
    sendShot(res, file, small);
});

// ---- For staff ----

server.get('/admin/tournaments', async (req, res) => {
    if (!req.session.isStaff) return res.redirect('/');
    const { gatheringID, gatheringStart } = req.session;
    res.render('admin_tournaments', {
        ...pageData(req, res),
        ...formData,
        tournaments: await listTournaments({ gathering_id: gatheringID }),
        sponsors: await publicSponsors(gatheringID),
        startJSON: scriptJSON(gatheringStart),
    });
});

// Also for whoever runs this one.
server.get('/admin/tournaments/:id', async (req, res) => {
    req.runs = await runs(req, req.params.id);
    if (!req.session.isStaff && !req.runs) return res.redirect('/');
    const tournament = await findTournament(req);
    if (!tournament) return res.redirect('/admin/tournaments');
    res.render('admin_tournament', { ...pageData(req, res), ...formData, sponsors: req.session.isStaff ? await publicSponsors(tournament.gathering_id) : [], boiloff: tournament.kind === 'boiloff', scored: SCORED.includes(tournament.kind), remote: tournament.kind === 'remote', contest: tournament.kind === 'contest', tournamentJSON: scriptJSON({ ...await manage(req, tournament), kinds: KINDS }) });
});

// Staff can do everything. Whoever suggested a tournament can run that one, once staff have approved it.
server.use('/api/admin/tournaments', async (req, res, next) => {
    if (req.session.isStaff) return next();
    const [, id, action] = /^\/(\d+)(?:\/([^/]*).*)?$/.exec(req.path) || [];
    if (!id || ['approve', 'official'].includes(action?.toLowerCase()) || !await runs(req, id)) return res.status(403).send({ error: 'Staff only' });
    const { approved } = (await communityOf(positiveInt(id))).get(positiveInt(id));
    if (!approved && req.method !== 'GET' && action?.toLowerCase() !== 'delete') return res.status(403).send({ error: 'Staff have to approve it first' });
    req.runs = true;
    next();
});

server.get('/api/admin/tournaments/:id', async (req, res) => {
    const tournament = await findTournament(req);
    if (!tournament) return res.status(404).send({ error: 'That tournament is gone' });
    res.send(await manage(req, tournament));
});

// Adds a tournament, or changes the one with this ID.
server.post('/api/admin/tournaments', change(async (req) => {
    const body = req.body || {};
    const values = { ...readSettings(body), visible: body.visible === true };
    const scoring = readScoring(body);
    if (!body.id) {
        const sponsor = await readSponsor(body, req.session.gatheringID);
        const { id } = await db.Tournament.create({ ...values, gathering_id: req.session.gatheringID, started: false });
        await saveReporting(id, body);
        await saveScoring(id, scoring);
        await saveSponsor(id, sponsor);
        return { id };
    }
    req.params.id = body.id;
    const tournament = await needTournament(req);
    if (tournament.started && values.kind !== tournament.kind) throw refuse(409, 'The format can only change before the start');
    if (await db.CommunityTournament.count({ where: { tournament_id: tournament.id, approved: false } })) values.visible = false; // until it is approved
    const sponsor = await readSponsor(body, tournament.gathering_id, tournament);
    await saveScoring(tournament.id, scoring);
    await saveSponsor(tournament.id, sponsor);
    await tournament.update(values);
    await saveReporting(tournament.id, body);
    return manage(req, tournament);
}));

// Shows a suggested tournament to everyone, and lets whoever suggested it run it.
server.post('/api/admin/tournaments/:id/approve', change(async (req) => {
    const tournament = await needTournament(req);
    const [changed] = await db.CommunityTournament.update({ approved: true }, { where: { tournament_id: tournament.id, approved: false } });
    if (changed) await tournament.update({ visible: true });
    return manage(req, tournament);
}));

// Makes a suggested tournament official. Any staff can "ask" for it or "cancel" that, but only an admin can "approve" or "revoke" it.
server.post('/api/admin/tournaments/:id/official', change(async (req) => {
    const { siteUID, isAdmin } = req.session;
    const tournament = await needTournament(req);
    const row = await db.CommunityTournament.findOne({ where: { tournament_id: tournament.id, approved: true } });
    if (!row) throw refuse(409, 'Approve this tournament first');
    const action = req.body?.action;
    if (['approve', 'revoke'].includes(action) && !isAdmin) throw refuse(403, 'An admin has to sign off on this');
    if (action === 'ask' && !row.official) await row.update({ asked_by: siteUID });
    else if (action === 'cancel' && !row.official) await row.update({ asked_by: null });
    else if (action === 'approve') await row.update({ official: true });
    else if (action === 'revoke') await row.update({ official: false, asked_by: null });
    else throw refuse(409, 'That has changed. Refresh the page');
    return manage(req, tournament);
}));

// Where the section can go. Only for staff, because the names of private sections are in it.
server.get('/api/admin/tournaments/:id/discord/places', async (req, res) => {
    if (!req.session.isStaff) return res.status(403).send({ error: 'Staff only' });
    if (!discordRooms.available()) return res.status(409).send({ error: 'The Discord bot is not set up' });
    try {
        res.send(await discordRooms.places());
    } catch (error) {
        console.error(`Discord: could not list the sections: ${error.message}`);
        res.status(502).send({ error: 'Discord did not say which sections there are' });
    }
});

// Makes the tournament's section in Discord, or removes it.
server.post('/api/admin/tournaments/:id/discord', async (req, res) => {
    const tournament = await findTournament(req);
    if (!tournament) return res.status(404).send({ error: 'That tournament is gone. Refresh the page' });
    if (!discordRooms.available()) return res.status(409).send({ error: 'The Discord bot is not set up' });
    let problem = null;
    if (req.body?.action === 'close') {
        await discordRooms.close(tournament.id);
    } else if (!await canOpenChannels(req.session)) {
        return res.status(403).send({ error: 'Link your Discord account on your profile page first' });
    } else {
        try {
            // Others who run a tournament get the place that staff chose last.
            const place = req.session.isStaff && /^(top|bottom|\d{15,21})$/.test(req.body?.place) ? req.body.place : null;
            problem = await discordRooms.open(tournament, place);
        } catch (error) {
            if (!error.forStaff) throw error;
            return res.status(502).send({ error: error.message });
        }
    }
    const data = await manage(req, tournament);
    if (problem) data.discord.problem = problem;
    res.send(data);
});

server.post('/api/admin/tournaments/:id/delete', change(async (req) => {
    const tournament = await needTournament(req);
    if (!req.session.isStaff && tournament.started) throw refuse(403, 'It has started, so only staff can delete it now');
    const deleteFiles = await deleteTries({ tournament_id: tournament.id });
    for (const model of [db.TournamentVote, db.TournamentVoters, db.TournamentSponsor, db.TournamentScoring, db.CommunityTournament, db.TournamentReporting, db.TournamentResult, db.TournamentReport, db.TournamentRound, db.TournamentLooking, db.TournamentSeeding, db.TournamentPlayer, db.TournamentTeam]) await model.destroy({ where: { tournament_id: tournament.id } });
    await tournament.destroy();
    await deleteFiles();
    return {};
}));

// Players can come and go in a high score tournament until it is finished. In the others, the draw can't change.
async function beforeStart(tournament) {
    if (SCORED.includes(tournament.kind)) {
        if ((await scoringOf(tournament)).finished) throw refuse(409, 'The tournament is finished. Reopen it first');
        return;
    }
    if (tournament.started) throw refuse(409, 'The tournament has already started');
}
server.post('/api/admin/tournaments/:id/teams', change(async (req) => {
    const tournament = await needTournament(req);
    await beforeStart(tournament);
    const name = readTeamName(req.body?.name);
    await checkNameIsFree(tournament, name);
    await db.TournamentTeam.create({ tournament_id: tournament.id, name, captain_id: null, disabled: false, seed: null });
    return manage(req, tournament);
}));

// Changes a team's name, captain, or whether it takes part.
server.post('/api/admin/tournaments/:id/teams/:teamID', change(async (req) => {
    const tournament = await needTournament(req);
    const team = await needTeam(tournament, req.params.teamID);
    const { name, captain_id, disabled } = req.body || {};
    if (name !== undefined) {
        const wanted = readTeamName(name);
        await checkNameIsFree(tournament, wanted, team.id);
        team.name = wanted;
    }
    if (captain_id !== undefined) {
        if (!await db.TournamentPlayer.count({ where: { team_id: team.id, user_id: positiveInt(captain_id) } })) throw refuse(409, 'The captain must be on the team');
        team.captain_id = positiveInt(captain_id);
    }
    if (disabled !== undefined) {
        await beforeStart(tournament);
        team.disabled = disabled === true;
    }
    await team.save();
    return manage(req, tournament);
}));

// Seeds a team, which moves the ones from that place on down by one. Without a "place", it is drawn at random again.
server.post('/api/admin/tournaments/:id/teams/:teamID/seed', change(async (req) => {
    const tournament = await needTournament(req);
    await beforeStart(tournament);
    const team = await needTeam(tournament, req.params.teamID);
    const place = req.body?.place === null ? null : positiveInt(req.body?.place);
    if (place === null && req.body?.place !== null) throw refuse(400, 'Choose a seed');
    if (!CAN_SEED.includes(tournament.kind)) throw refuse(409, "Seeds don't make a difference in this format");
    if (team.disabled && place) throw refuse(409, 'This team is disabled');
    const where = { tournament_id: tournament.id };
    const order = (await seededTeams(tournament, await db.TournamentTeam.findAll({ where }))).filter((id) => id !== team.id);
    if (place) order.splice(place - 1, 0, team.id);
    await db.sequelize.transaction(async (transaction) => {
        await db.TournamentSeeding.destroy({ where, transaction });
        await db.TournamentSeeding.bulkCreate(order.map((team_id, i) => ({ ...where, team_id, place: i + 1 })), { transaction });
    });
    return manage(req, tournament);
}));

server.post('/api/admin/tournaments/:id/teams/:teamID/delete', change(async (req) => {
    const tournament = await needTournament(req);
    await beforeStart(tournament);
    const team = await needTeam(tournament, req.params.teamID);
    if (await db.TournamentTry.count({ where: { team_id: team.id } })) throw refuse(409, 'They have a score. Disable them instead');
    await db.TournamentPlayer.destroy({ where: { team_id: team.id } });
    await team.destroy();
    return manage(req, tournament);
}));

// Puts someone on a team, on a "new" one, on none (null), or on the list of people "looking" for one. They need a ticket, unless they are already on a team
// or looking for one.
server.post('/api/admin/tournaments/:id/move', change(async (req) => {
    const tournament = await needTournament(req);
    const user = await db.User.findByPk(positiveInt(req.body?.user_id));
    if (!user) throw refuse(404, 'That person does not exist');
    const wanted = req.body.team_id;
    const where = { tournament_id: tournament.id, user_id: user.id };
    const player = await db.TournamentPlayer.findOne({ where });
    const asked = player || await db.TournamentLooking.count({ where });
    if (!asked && !req.session.isStaff) throw refuse(403, 'People have to join a team themselves');
    if (!asked && !(await ticketHolders(tournament.gathering_id)).has(user.id)) throw refuse(409, 'They have no ticket for this event');

    let team = null;
    if (wanted === 'new') {
        await beforeStart(tournament);
        const teams = new Set((await db.TournamentTeam.findAll({ where: { tournament_id: tournament.id } })).map((row) => row.name.toLowerCase()));
        const base = (tournament.team_size === 1 ? user.name || 'Unknown' : `Team ${user.name || 'Unknown'}`).slice(0, MAX_NAME - 4);
        let name = base;
        for (let i = 2; teams.has(name.toLowerCase()); i++) name = `${base} ${i}`;
        team = await db.TournamentTeam.create({ tournament_id: tournament.id, name, captain_id: user.id, disabled: false, seed: null });
    } else if (wanted === 'looking') {
        await beforeStart(tournament);
        if (tournament.team_size === 1) throw refuse(409, 'There are no teams in this tournament');
    } else if (wanted !== null) {
        if (SCORED.includes(tournament.kind)) throw refuse(409, 'Everyone plays for themselves in this tournament');
        team = await needTeam(tournament, wanted);
    }
    const before = player?.team_id;
    if (before !== undefined && before === team?.id) return manage(req, tournament);
    // A new row each time, so the captain is replaced by whoever has been on the team longest.
    if (player) await player.destroy();
    if (team) await addPlayer(tournament, team.id, user.id);
    else if (wanted === 'looking') await db.TournamentLooking.findOrCreate({ where });
    else await db.TournamentLooking.destroy({ where });
    await fixCaptain(before);
    await fixCaptain(team?.id);
    return manage(req, tournament);
}));

// Disables every team that doesn't have enough players, or whose captain has no ticket.
server.post('/api/admin/tournaments/:id/disable-incomplete', change(async (req) => {
    const tournament = await needTournament(req);
    await beforeStart(tournament);
    const { teams } = await describe(tournament, true);
    const ids = teams.filter((team) => team.players.length < tournament.team_size || !team.players.some((player) => player.id === team.captain_id && player.ticket)).map((team) => team.id);
    await db.TournamentTeam.update({ disabled: true }, { where: { id: ids } });
    return manage(req, tournament);
}));

// Draws the teams that take part in a random order, which decides who plays whom.
server.post('/api/admin/tournaments/:id/start', change(async (req) => {
    const tournament = await needTournament(req);
    if (tournament.started) throw refuse(409, 'The tournament has already started');
    if (await db.CommunityTournament.count({ where: { tournament_id: tournament.id, approved: false } })) throw refuse(409, 'Approve this tournament first');
    const teams = await db.TournamentTeam.findAll({ where: { tournament_id: tournament.id, disabled: false } });
    const limit = MAX_TEAMS[tournament.kind];
    if ((teams.length < 2 && !SCORED.includes(tournament.kind)) || teams.length > limit) throw refuse(409, `This format needs 2 to ${limit} teams. There are ${teams.length}`);
    for (let i = teams.length - 1; i > 0; i--) {
        const j = randomInt(i + 1);
        [teams[i], teams[j]] = [teams[j], teams[i]];
    }
    // Seeded teams come first, in their order.
    const seeded = await seededTeams(tournament, teams);
    const placeOf = (team) => (seeded.includes(team.id) ? seeded.indexOf(team.id) : seeded.length);
    teams.sort((a, b) => placeOf(a) - placeOf(b));
    await db.sequelize.transaction(async (transaction) => {
        for (const [seed, team] of teams.entries()) await team.update({ seed }, { transaction });
        if (tournament.kind === 'boiloff') {
            await db.TournamentRound.bulkCreate(teams.map((team) => ({ tournament_id: tournament.id, round: 1, team_id: team.id, score: null })), { transaction });
        }
        await tournament.update({ started: true }, { transaction });
    });
    return manage(req, tournament);
}));

// Stops a tournament, as if it never started. All scores are lost, and the next start draws the teams again.
server.post('/api/admin/tournaments/:id/reset', change(async (req) => {
    const tournament = await needTournament(req);
    const where = { tournament_id: tournament.id };
    let deleteFiles;
    await db.sequelize.transaction(async (transaction) => {
        deleteFiles = await deleteTries(where, transaction);
        await db.TournamentVote.destroy({ where, transaction });
        await db.TournamentScoring.update({ finished: false }, { where, transaction });
        await db.TournamentResult.destroy({ where, transaction });
        await db.TournamentReport.destroy({ where, transaction });
        await db.TournamentRound.destroy({ where, transaction });
        await db.TournamentTeam.update({ seed: null }, { where, transaction });
        await tournament.update({ started: false }, { transaction });
    });
    await deleteFiles();
    return manage(req, tournament);
}));

// Saves the score of a match, or clears it when "scores" is null. "teams" are the ones staff saw, in case it changed.
server.post('/api/admin/tournaments/:id/matches/:match', change(async (req) => {
    const tournament = await needTournament(req);
    const { scores, teams } = req.body || {};
    await saveScores(tournament, req.params.match, teams, scores, req.session.siteUID);
    // Both captains start over, or their old reports would count again.
    if (scores === null) await db.TournamentReport.destroy({ where: { tournament_id: tournament.id, match: positiveInt(req.params.match) } });
    return manage(req, tournament);
}));

// Saves the scores of a boiloff's last round: { round, scores: { teamID: score or null } }. With "through", a list of
// team IDs, those also go on to the next round. A single one has won.
server.post('/api/admin/tournaments/:id/round', change(async (req) => {
    const tournament = await needTournament(req);
    const { round: seen, scores, through } = req.body || {};
    const { round, rows } = await lastRound(tournament, seen);
    if (rows.length < 2) throw refuse(409, 'It is over. Undo the last round to change something');
    const valid = (score) => score === null || validRoundScore(score);
    if (!scores || typeof scores !== 'object' || !rows.every((row) => valid(scores[row.team_id]))) throw refuse(400, 'Scores must be whole numbers');
    if (through !== undefined) {
        const ids = new Set(rows.map((row) => row.team_id));
        if (!Array.isArray(through) || !through.length || new Set(through).size !== through.length || !through.every((id) => ids.has(id))) throw refuse(400, 'Choose who goes through');
    }
    await db.sequelize.transaction(async (transaction) => {
        for (const row of rows) await row.update({ score: scores[row.team_id] }, { transaction });
        if (through) await db.TournamentRound.bulkCreate(through.map((team_id) => ({ tournament_id: tournament.id, round: round + 1, team_id, score: null })), { transaction });
    });
    return manage(req, tournament);
}));

// Goes back to the round before, which keeps its scores.
server.post('/api/admin/tournaments/:id/round/undo', change(async (req) => {
    const tournament = await needTournament(req);
    const { round } = await lastRound(tournament, req.body?.round);
    if (round === 1) throw refuse(409, 'This is the first round');
    await db.TournamentRound.destroy({ where: { tournament_id: tournament.id, round } });
    await db.TournamentReport.destroy({ where: { tournament_id: tournament.id, match: round } });
    return manage(req, tournament);
}));

// Enters a score at a station: { value } with the player's "team_id", or a "user_id" to sign them up as well.
server.post('/api/admin/tournaments/:id/tries', change(async (req) => {
    const tournament = await needTournament(req);
    const scoring = await needScoring(tournament, ['station']);
    const { value } = req.body || {};
    checkValue(scoring, value);
    const user_id = positiveInt(req.body.user_id);
    let team;
    if (user_id) {
        if (user_id === req.session.siteUID) throw refuse(403, "You can't enter or check your own score. Ask someone else");
        if (scoring.closed) throw refuse(409, 'The time is up. No new scores are taken');
        const player = await db.TournamentPlayer.findOne({ where: { tournament_id: tournament.id, user_id } });
        if (!player && !req.session.isStaff) throw refuse(403, 'People have to sign up themselves');
        if (!player && !(await ticketHolders(tournament.gathering_id)).has(user_id)) throw refuse(409, 'They have no ticket for this event');
        team = player ? await needTeam(tournament, player.team_id) : await enter(tournament, user_id);
    } else {
        team = await needTeam(tournament, req.body.team_id);
        await checkNotOwn(req, team.id);
    }
    await checkCanTry(tournament, scoring, team);
    await db.TournamentTry.create({ tournament_id: tournament.id, team_id: team.id, value, status: 'counted', file: null, reason: null, entered_by: req.session.siteUID, checked_by: null });
    return manage(req, tournament);
}));

// Checks or corrects a score. "action" is approve (with a "value" that may be corrected), reject (with a "reason") or delete.
// "status" is what they saw, in case someone else was faster.
server.post('/api/admin/tournaments/:id/tries/:tryID', change(async (req) => {
    const tournament = await needTournament(req);
    const scoring = await needScoring(tournament, SCORED);
    const row = await db.TournamentTry.findOne({ where: { id: positiveInt(req.params.tryID), tournament_id: tournament.id } });
    const { action, value, status } = req.body || {};
    if (!row || row.status !== status) throw refuse(409, 'Someone else has already changed this score. Refresh the page');
    await checkNotOwn(req, row.team_id);
    const checked_by = req.session.siteUID;
    if (action === 'approve' && scoring.phase) {
        if (scoring.phase === 'closed') throw refuse(409, 'Voting has closed, so nobody could vote for it any more');
        await row.update({ status: 'counted', reason: null, checked_by });
    } else if (action === 'approve') {
        checkValue(scoring, value);
        await row.update({ value, status: 'counted', reason: null, checked_by });
    } else if (action === 'reject' && row.file) {
        const reason = clean(req.body.reason);
        if (!reason || reason.length > 200) throw refuse(400, 'Say why in up to 200 characters');
        await row.update({ status: 'rejected', reason, checked_by, won: null, won_by: null });
        await db.TournamentVote.destroy({ where: { try_id: row.id } }); // people can use those for another entry
    } else if (action === 'delete' && !row.file) {
        await row.destroy();
    } else {
        throw refuse(400, 'Unknown action');
    }
    return manage(req, tournament);
}));

// Ends a high score tournament, which makes the ranking final. Without "finished", it goes on again.
server.post('/api/admin/tournaments/:id/finish', change(async (req) => {
    const tournament = await needTournament(req);
    if (!SCORED.includes(tournament.kind) || !tournament.started) throw refuse(409, 'That has changed. Refresh the page');
    const finished = req.body?.finished === true;
    const where = { tournament_id: tournament.id };
    if (finished) {
        const { phase } = await scoringOf(tournament);
        if (phase && phase !== 'closed') throw refuse(409, "Voting hasn't closed yet");
        if (await db.TournamentTry.count({ where: { ...where, status: 'waiting' } })) throw refuse(409, `Check the ${phase ? 'entries' : 'scores'} that are waiting first`);
        const { ranking } = await outcome(tournament, await db.TournamentTeam.findAll({ where }));
        if (!ranking.length) throw refuse(409, phase ? 'There are no entries' : 'Nobody has a score yet');
        if (phase && !ranking[0].value) throw refuse(409, 'Nobody has voted');
    }
    await db.TournamentScoring.update({ finished }, { where });
    await tournament.update({ signups_open: !finished });
    return manage(req, tournament);
}));

// Settles a tie in a contest with rock paper scissors: { entry } won it, and "tied" has all entries they saw in the tie. The
// others stay level until one of them wins too. With "undo", everyone with as many votes as that entry is level again.
server.post('/api/admin/tournaments/:id/tiebreak', change(async (req) => {
    const tournament = await needTournament(req);
    const scoring = await needScoring(tournament, ['contest']);
    if (scoring.phase !== 'closed') throw refuse(409, "Voting hasn't closed yet");
    const { ranking } = await outcome(tournament, await db.TournamentTeam.findAll({ where: { tournament_id: tournament.id } }));
    const { entry, tied, undo } = req.body || {};
    const row = ranking.find((other) => other.entry === entry);
    const group = !row ? [] : ranking.filter((other) => (undo ? other.value === row.value : other.place === row.place));
    if (undo ? !group.some((other) => other.won) : !row?.tied || row.place > 3 || !Array.isArray(tied) || tied.length !== group.length || !group.every((other) => tied.includes(other.entry))) {
        throw refuse(409, 'This tie has changed. Refresh the page');
    }
    const user_id = req.session.siteUID;
    if (await db.TournamentPlayer.count({ where: { team_id: group.map((other) => other.team), user_id: user_id || null } })) throw refuse(403, "You are in this tie yourself. Ask someone else to record it");
    if (undo) {
        await db.TournamentTry.update({ won: null, won_by: null }, { where: { id: group.map((other) => other.entry) } });
    } else {
        const last = await db.TournamentTry.max('won', { where: { tournament_id: tournament.id } });
        await db.TournamentTry.update({ won: (last || 0) + 1, won_by: user_id }, { where: { id: entry } });
    }
    return manage(req, tournament);
}));
