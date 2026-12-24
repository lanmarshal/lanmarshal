// Works out who plays whom in a tournament. The matches only depend on the kind of tournament and the number of teams,
// so just the results are saved, and everything else is worked out from those each time.

const KINDS = {
    single: 'Single elimination',
    third: 'Single elimination with a third place match',
    double: 'Double elimination',
    robin: 'Round robin',
    boiloff: 'Boiloff',
    station: 'High score at a station',
    remote: 'High score on your own PC',
    contest: 'Screenshot contest with voting',
};
const MAX_TEAMS = { single: 64, third: 64, double: 64, robin: 16, boiloff: 64, station: 500, remote: 500, contest: 500 };

const SCORED = ['station', 'remote', 'contest']; // no matches: everyone's best score counts. See lib/scores.js

const CAN_SEED = ['single', 'third', 'double']; // where the place in the draw matters

const BYE = 'bye'; // an empty place, so the other team goes through without playing

// The matches, each after the ones it depends on: { id, bracket, round, a, b }.
// Teams come from { seed: number }, { win: match ID } or { lose: match ID }.
function buildMatches(kind, count) {
    const matches = [];
    const add = (bracket, round, a, b, extra) => {
        const match = { id: matches.length + 1, bracket, round, a, b, ...extra };
        matches.push(match);
        return match;
    };
    if (count < 2 || kind === 'boiloff' || SCORED.includes(kind)) return matches;

    if (kind === 'robin') {
        // Everyone sits in a circle and plays the team opposite. Then all but the first move one place.
        let circle = Array.from({ length: count + (count % 2) }, (_, i) => i);
        for (let round = 1; round < circle.length; round++) {
            for (let i = 0; i < circle.length / 2; i++) {
                const [a, b] = [circle[i], circle[circle.length - 1 - i]];
                if (a < count && b < count) add('robin', round, { seed: a }, { seed: b });
            }
            circle = [circle[0], circle.at(-1), ...circle.slice(1, -1)];
        }
        return matches;
    }

    // The usual order, which keeps the first seeds apart and spreads out the byes: 1-8, 4-5, 2-7, 3-6.
    let seeds = [0];
    while (seeds.length < count) seeds = seeds.flatMap((seed) => [seed, seeds.length * 2 - 1 - seed]);

    const rounds = [[]];
    for (let i = 0; i < seeds.length; i += 2) rounds[0].push(add('winners', 1, { seed: seeds[i] }, { seed: seeds[i + 1] }));
    while (rounds.at(-1).length > 1) {
        const last = rounds.at(-1);
        rounds.push(last.filter((_, i) => i % 2 === 0).map((match, i) => add('winners', rounds.length + 1, { win: match.id }, { win: last[i * 2 + 1].id })));
    }
    const top = rounds.at(-1)[0];
    if (kind === 'third' && rounds.length > 1) add('third', 1, ...rounds.at(-2).map((match) => ({ lose: match.id })));
    if (kind !== 'double') return matches;

    // Losers of the first round play each other. After that, the ones left alternately meet the teams that just
    // dropped down, and each other. Every other group drops down in reverse, so the same teams don't meet again soon.
    let left = rounds[0].map((match) => ({ lose: match.id }));
    let round = 0;
    const pair = () => {
        round++;
        left = left.filter((_, i) => i % 2 === 0).map((a, i) => ({ win: add('losers', round, a, left[i * 2 + 1]).id }));
    };
    for (let i = 1; i < rounds.length; i++) {
        pair();
        round++;
        const dropped = rounds[i].map((match) => ({ lose: match.id }));
        if (i % 2) dropped.reverse();
        left = left.map((a, j) => ({ win: add('losers', round, a, dropped[j]).id }));
    }
    const final = add('final', 1, { win: top.id }, left[0]);
    // The team from the winners' side hasn't lost yet, so if it does, they play once more.
    add('final', 2, { win: final.id }, { lose: final.id }, { onlyIfUpset: final.id });
    return matches;
}

// Fills in the teams. "teams" are IDs in the order they were drawn, and "results" is a Map of match ID to [score, score].
// Each match gets: teams (an ID, 'bye', or null when not known yet), winner, loser, scores, number (null for a bye)
// and from (what an unknown team depends on, such as { win: 3 }, by number).
function resolve(kind, teams, results) {
    const matches = new Map();
    let number = 0;
    const source = (from) => {
        if ('seed' in from) return from.seed < teams.length ? teams[from.seed] : BYE;
        const match = matches.get(from.win ?? from.lose);
        if (!match) return null;
        return 'win' in from ? match.winner : match.loser;
    };
    // Looks through byes, to the match that will really be played.
    const describe = (from) => {
        const match = matches.get(from.win ?? from.lose);
        if (!match) return null;
        if (match.number) return 'win' in from ? { win: match.number } : { lose: match.number };
        return describe(match.source[match.teams[0] === BYE ? 1 : 0]);
    };
    for (const { id, bracket, round, a, b, onlyIfUpset } of buildMatches(kind, teams.length)) {
        if (onlyIfUpset) {
            const before = matches.get(onlyIfUpset);
            if (!before.winner || before.winner === before.teams[0]) continue;
        }
        const match = { id, bracket, round, source: [a, b], teams: [source(a), source(b)], winner: null, loser: null, scores: null, number: null };
        const [one, two] = match.teams;
        if (one === BYE || two === BYE) {
            match.winner = one === BYE ? two : one;
            match.loser = BYE;
        } else {
            match.number = ++number;
            match.from = [one ? null : describe(a), two ? null : describe(b)];
            const scores = results.get(id);
            if (one && two && scores) {
                match.scores = scores;
                if (scores[0] !== scores[1]) [match.winner, match.loser] = scores[0] > scores[1] ? [one, two] : [two, one];
            }
        }
        matches.set(id, match);
    }
    return [...matches.values()];
}

// Round robin: 3 points for a win and 1 for a draw. Teams level on points go by the difference in score, then by score.
function standings(teams, matches) {
    const rows = new Map(teams.map((team) => [team, { team, played: 0, won: 0, drawn: 0, lost: 0, scored: 0, against: 0, points: 0 }]));
    for (const { teams: pair, scores, winner } of matches) {
        if (!scores) continue;
        pair.forEach((team, i) => {
            const row = rows.get(team);
            row.played++;
            row.scored += scores[i];
            row.against += scores[1 - i];
            if (!winner) row.drawn++;
            else if (winner === team) row.won++;
            else row.lost++;
            row.points = row.won * 3 + row.drawn;
        });
    }
    return [...rows.values()].sort((a, b) => b.points - a.points || (b.scored - b.against) - (a.scored - a.against) || b.scored - a.scored);
}

// The teams in first, second and third place, as far as they are known. Empty until it is over.
// Teams that are exactly level at the top of a round robin share first place.
function podium(kind, teams, matches) {
    if (!matches.length) return [];
    if (kind === 'robin') {
        if (matches.some((match) => !match.scores)) return [];
        const table = standings(teams, matches);
        const level = (a, b) => a.points === b.points && a.scored - a.against === b.scored - b.against && a.scored === b.scored;
        return table.slice(0, 3).map((row) => ({ team: row.team, place: table.findIndex((other) => level(other, row)) + 1 }));
    }
    const third = matches.find((match) => match.bracket === 'third');
    const last = matches.findLast((match) => match.bracket !== 'third' && match.bracket !== 'losers');
    if (!last.winner || (third && third.number && !third.winner)) return [];
    const list = [{ team: last.winner, place: 1 }, { team: last.loser, place: 2 }];
    const next = third ? third.winner : kind === 'double' ? matches.findLast((match) => match.bracket === 'losers')?.loser : null;
    if (next && next !== BYE) list.push({ team: next, place: 3 });
    return list;
}

// Boiloff: everyone plays at once, and staff choose who goes through to the next round. When that is a single team, it
// has won. Takes the rounds in order, each a list of { team, score }, and ranks the teams by how many rounds they
// survived, then by all their scores together.
function boiloff(rounds) {
    const rows = new Map();
    rounds.forEach((round, i) => {
        for (const { team, score } of round) {
            const row = rows.get(team) || { team, survived: 0, total: 0 };
            rows.set(team, { team, survived: i, total: row.total + (score ?? 0) });
        }
    });
    const list = [...rows.values()].sort((a, b) => b.survived - a.survived || b.total - a.total);
    for (const row of list) row.place = list.findIndex((other) => other.survived === row.survived && other.total === row.total) + 1;
    const finished = rounds.length > 1 && rounds.at(-1).length === 1;
    return { standings: list, podium: finished ? list.slice(0, 3).map(({ team, place }) => ({ team, place })) : [] };
}

// High scores: everyone's best try, best first. Takes the tries that count, in the order they came in: { team_id, value, file }.
// With the same score, whoever had it first goes first.
function ranking(tries, lowWins) {
    const rows = new Map();
    const better = (a, b) => (lowWins ? a < b : a > b);
    tries.forEach(({ team_id: team, value, file }, i) => {
        const row = rows.get(team);
        if (!row) rows.set(team, { team, value, file, at: i, tries: 1 });
        else Object.assign(row, { tries: row.tries + 1 }, better(value, row.value) && { value, file, at: i });
    });
    return [...rows.values()].sort((a, b) => (lowWins ? a.value - b.value : b.value - a.value) || a.at - b.at)
        // Only the screenshots of the top three are for everyone.
        .map(({ at, file, ...row }, i) => ({ place: i + 1, ...row, file: i < 3 ? file : null }));
}

// A contest: everyone's entry with the most votes, best first. Takes { id, team_id, file, votes, won }, where "won" is set
// for entries that won a tie with rock paper scissors. Others with the same votes share a place, and are "tied".
function voteRanking(entries) {
    const order = (a, b) => b.votes - a.votes || (a.won ?? Infinity) - (b.won ?? Infinity) || 0;
    const level = (a, b) => order(a, b) === 0;
    const best = new Map();
    for (const entry of entries) if (!best.has(entry.team_id) || order(entry, best.get(entry.team_id)) < 0) best.set(entry.team_id, entry);
    const list = [...best.values()].sort((a, b) => order(a, b) || a.id - b.id);
    return list.map((entry) => ({
        place: list.findIndex((other) => level(other, entry)) + 1,
        entry: entry.id,
        team: entry.team_id,
        value: entry.votes,
        file: entry.file,
        tied: entry.votes > 0 && list.filter((other) => level(other, entry)).length > 1,
        won: entry.won !== null,
    }));
}

module.exports = { KINDS, MAX_TEAMS, SCORED, CAN_SEED, BYE, buildMatches, resolve, standings, podium, boiloff, ranking, voteRanking };
