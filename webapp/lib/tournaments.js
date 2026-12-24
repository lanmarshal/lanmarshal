// Reads tournaments from the database, for their own pages and for the schedule.
const { Op } = require('sequelize');
const db = require('../routes/database');
const { KINDS, SCORED, resolve, standings, podium, boiloff, ranking, voteRanking } = require('./bracket');
const { scoringOf, triesOf } = require('./scores');
const { sponsorsOf } = require('./sponsors');

// The teams that play, in the order they were drawn.
const drawn = (teams) => teams.filter((team) => team.seed !== null).sort((a, b) => a.seed - b.seed).map((team) => team.id);

// How a tournament stands: { matches, rounds, standings, podium }. "rounds" are only for a boiloff, "matches" for the rest.
// High score tournaments have "scoring" with their settings, and a "ranking" instead. A contest also has its approved
// "entries", with their votes once voting has closed. Until then nobody gets to see those.
async function outcome(tournament, teams) {
    if (SCORED.includes(tournament.kind)) {
        const scoring = await scoringOf(tournament);
        const taking = new Set(teams.filter((team) => !team.disabled).map((team) => team.id));
        const tries = tournament.started ? (await triesOf(tournament.id, { status: 'counted' })).filter((row) => taking.has(row.team_id)) : [];
        if (tournament.kind === 'contest') {
            const closed = scoring.phase === 'closed';
            const votes = Map.groupBy(closed && tries.length ? await db.TournamentVote.findAll({ where: { tournament_id: tournament.id } }) : [], (vote) => vote.try_id);
            const entries = tries.map(({ id, team_id, title, file, won }) => ({ id, team_id, title, file, won, votes: votes.get(id)?.length || 0 }));
            const list = closed ? voteRanking(entries) : [];
            return {
                matches: [], rounds: [], standings: null, scoring, ranking: list,
                entries: entries.map(({ id, team_id: team, title, file, votes: count }) => ({ id, team, title, file, votes: closed ? count : null })),
                podium: scoring.finished ? list.filter((row) => row.place <= 3 && row.value > 0).map(({ team, place }) => ({ team, place })) : [],
            };
        }
        const list = ranking(tries, scoring.low_wins);
        return { matches: [], rounds: [], standings: null, scoring, ranking: list, podium: scoring.finished ? list.slice(0, 3).map(({ team, place }) => ({ team, place })) : [] };
    }
    if (!tournament.started) return { matches: [], rounds: [], standings: null, podium: [] };
    const where = { tournament_id: tournament.id };
    if (tournament.kind === 'boiloff') {
        const rounds = [];
        for (const row of await db.TournamentRound.findAll({ where, order: [['round', 'ASC'], ['id', 'ASC']] })) {
            (rounds[row.round - 1] ||= []).push({ team: row.team_id, score: row.score });
        }
        return { matches: [], rounds, ...boiloff(rounds) };
    }
    const results = new Map((await db.TournamentResult.findAll({ where })).map((row) => [row.match, [row.score1, row.score2]]));
    const order = drawn(teams);
    const matches = resolve(tournament.kind, order, results);
    return { matches, rounds: [], standings: tournament.kind === 'robin' ? standings(order, matches) : null, podium: podium(tournament.kind, order, matches) };
}

// Whether captains can report the scores of their matches.
async function captainsReport(tournament_id) {
    const choice = await db.TournamentReporting.findOne({ where: { tournament_id } });
    return choice ? choice.allowed : await db.CommunityTournament.count({ where: { tournament_id } }) > 0;
}

// What captains reported: { waiting, agreed }. "waiting" has the reports for matches without a score, as { match, team, scores }.
// In a boiloff, "match" is the round. "agreed" has the IDs of matches that got their score because both captains reported it.
// Nothing is waiting while captains can't report scores.
async function reportsOf(tournament, { matches, rounds, podium: places }) {
    if (SCORED.includes(tournament.kind)) return { waiting: [], agreed: new Set() }; // those have tries instead
    const waiting = [];
    const agreed = new Set();
    const allowed = await captainsReport(tournament.id);
    const rows = tournament.started ? await db.TournamentReport.findAll({ where: { tournament_id: tournament.id }, order: [['id', 'ASC']] }) : [];
    if (tournament.kind === 'boiloff') {
        for (const row of rows) {
            if (places.length || row.match !== rounds.length) continue;
            if (rounds.at(-1).some((entry) => entry.team === row.team_id && entry.score === null)) waiting.push({ match: row.match, team: row.team_id, scores: [row.score1] });
        }
        return { waiting: allowed ? waiting : [], agreed };
    }
    for (const match of matches) {
        const reports = rows.filter((row) => row.match === match.id && row.team1 === match.teams[0] && row.team2 === match.teams[1]);
        if (!match.scores) waiting.push(...reports.map((row) => ({ match: match.id, team: row.team_id, scores: [row.score1, row.score2] })));
        else if (reports.length === 2 && reports.every((row) => row.score1 === match.scores[0] && row.score2 === match.scores[1])) agreed.add(match.id);
    }
    return { waiting: allowed ? waiting : [], agreed };
}

// The ones among these tournaments that visitors suggested, as a Map by tournament ID: { id, name } of who runs it, and
// approved, official and askedBy (a name, once staff asked an admin to make it official).
async function communityOf(tournament_id) {
    const rows = await db.CommunityTournament.findAll({ where: { tournament_id } });
    const names = new Map((await db.User.findAll({ attributes: ['id', 'name'], where: { id: rows.flatMap((row) => [row.user_id, row.asked_by]).filter(Boolean) } })).map((user) => [user.id, user.name]));
    return new Map(rows.map((row) => [row.tournament_id, {
        id: row.user_id,
        name: names.get(row.user_id) || 'Unknown',
        approved: row.approved,
        official: row.official,
        askedBy: row.asked_by && !row.official ? names.get(row.asked_by) || 'Unknown' : null,
    }]));
}

// The short version, for the lists.
async function summarize(tournaments) {
    const community = await communityOf(tournaments.map((tournament) => tournament.id));
    const sponsors = await sponsorsOf(tournaments);
    return Promise.all(tournaments.map(async (tournament) => {
        const teams = await db.TournamentTeam.findAll({ where: { tournament_id: tournament.id } });
        const state = await outcome(tournament, teams);
        const { waiting } = await reportsOf(tournament, state);
        const open = tournament.signups_open && (state.scoring ? !state.scoring.closed : !tournament.started);
        const toCheck = state.scoring && tournament.started ? await db.TournamentTry.count({ where: { tournament_id: tournament.id, status: 'waiting' } }) : 0;
        const names = state.podium.filter((entry) => entry.place === 1).map((entry) => teams.find((team) => team.id === entry.team)?.name);
        return {
            id: tournament.id,
            gathering_id: tournament.gathering_id,
            name: tournament.name,
            game: tournament.game,
            kind: KINDS[tournament.kind],
            run: community.get(tournament.id) || null,
            unofficial: community.get(tournament.id)?.official === false,
            solo: tournament.team_size === 1,
            team_size: tournament.team_size,
            sponsor: sponsors.get(tournament.id) || null,
            date_start: tournament.date_start,
            visible: tournament.visible,
            teams: teams.filter((team) => !team.disabled).length,
            max_teams: tournament.max_teams,
            winner: names.length > 2 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names.join(' and '),
            status: community.get(tournament.id)?.approved === false ? 'Waiting for approval' : names.length ? 'Finished' : tournament.started ? { voting: 'Voting now', closed: 'Voting has closed' }[state.scoring?.phase] || 'In progress' : tournament.signups_open ? 'Sign-ups open' : 'Sign-ups closed',
            started: tournament.started,
            finished: names.length > 0,
            open,
            reported: state.scoring ? toCheck : tournament.kind === 'boiloff' ? waiting.length : new Set(waiting.map((report) => report.match)).size, // scores for staff to look at
        };
    }));
}
const listTournaments = async (where) => summarize(await db.Tournament.findAll({ where, order: [['date_start', 'ASC'], ['id', 'ASC']] }));

// The tournaments that were played at earlier events, as a filter for the database. "events" are those events, newest first.
async function pastTournaments(currentID) {
    const events = await db.Gathering.findAll({
        attributes: ['id', 'name', 'date_start'],
        where: { id: { [Op.ne]: currentID }, date_stop: { [Op.lt]: new Date() } },
        order: [['date_start', 'DESC'], ['id', 'DESC']],
    });
    return { events, where: { gathering_id: events.map((event) => event.id), visible: true, started: true } };
}

// How it went for a team: { text, won }.
async function resultOf(tournament, team, teams) {
    const scored = SCORED.includes(tournament.kind);
    if (team.disabled || (tournament.started && team.seed === null && !scored)) return { text: "Didn't take part" };
    if (!tournament.started) return { text: 'Signed up' };
    const { podium: places, ranking: list } = await outcome(tournament, teams);
    if (scored && places.length && !list.some((row) => row.team === team.id)) return { text: "Didn't take part" };
    if (!places.length) return { text: 'In progress' };
    const place = places.find((entry) => entry.team === team.id)?.place;
    if (place === 1) return { text: places.filter((entry) => entry.place === 1).length > 1 ? 'Shared first place' : 'Won', won: true };
    return { text: { 2: 'Second place', 3: 'Third place' }[place] || 'Played' };
}

// The tournaments someone is or was on a team in, newest first. Leaves out hidden ones.
async function tournamentsOf(user_id, gathering_id) {
    const teamOf = new Map((await db.TournamentPlayer.findAll({ where: { user_id } })).map((player) => [player.tournament_id, player.team_id]));
    const tournaments = await db.Tournament.findAll({ where: { id: [...teamOf.keys()], gathering_id, visible: true }, order: [['date_start', 'DESC'], ['id', 'DESC']] });
    const community = await communityOf(tournaments.map((tournament) => tournament.id));
    return Promise.all(tournaments.map(async (tournament) => {
        const teams = await db.TournamentTeam.findAll({ where: { tournament_id: tournament.id } });
        const team = teams.find((entry) => entry.id === teamOf.get(tournament.id));
        return {
            id: tournament.id,
            gathering_id: tournament.gathering_id,
            started: tournament.started,
            name: tournament.name,
            unofficial: community.get(tournament.id)?.official === false,
            game: tournament.game,
            date_start: tournament.date_start,
            team: tournament.team_size > 1 ? team.name : null,
            captain: tournament.team_size > 1 && team.captain_id === user_id,
            result: await resultOf(tournament, team, teams),
        };
    }));
}

module.exports = { drawn, outcome, reportsOf, captainsReport, communityOf, listTournaments, pastTournaments, tournamentsOf };
