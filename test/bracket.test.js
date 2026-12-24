const test = require('node:test');
const assert = require('node:assert/strict');
const { resolve, standings, podium, boiloff } = require('../webapp/lib/bracket');

const teamsOf = (count) => Array.from({ length: count }, (_, i) => 100 + i);

// Plays a whole tournament. "pick" decides whether the first team wins.
function play(kind, teams, pick) {
    const results = new Map();
    for (;;) {
        const matches = resolve(kind, teams, results);
        const next = matches.find((match) => match.number && !match.scores && match.teams.every(Boolean));
        if (!next) return { matches, results };
        assert.deepEqual(podium(kind, teams, matches), [], 'not over yet');
        results.set(next.id, pick(next) ? [2, 1] : [1, 2]);
    }
}
// The same "random" choices every time.
function dice(seed) {
    return () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 < 0.5; };
}

test('every elimination size plays out, with each team out after the right number of losses', () => {
    for (let count = 2; count <= 33; count++) {
        for (const kind of ['single', 'third', 'double']) {
            for (const pick of [() => true, () => false, dice(count), dice(count * 7)]) {
                const teams = teamsOf(count);
                const { matches } = play(kind, teams, pick);
                const played = matches.filter((match) => match.number);
                const about = `${kind} ${count}`;
                assert.ok(played.every((match) => match.winner), about);
                assert.deepEqual(played.map((match) => match.number), played.map((_, i) => i + 1), about);
                const places = podium(kind, teams, matches);
                assert.equal(places.length, kind === 'single' || count === 2 ? 2 : 3, about);
                assert.equal(new Set(places.map(({ team }) => team)).size, places.length, about);
                const losses = (team) => played.filter((match) => match.bracket !== 'third' && match.loser === team).length;
                for (const team of teams) {
                    const allowed = kind === 'double' ? 2 : 1;
                    if (team === places[0].team) assert.ok(losses(team) < allowed, about);
                    else assert.equal(losses(team), allowed, `${about} team ${team}`);
                }
                if (kind === 'single') assert.equal(played.length, count - 1);
            }
        }
    }
});

test('byes go to the first seeds, who only meet late', () => {
    const matches = resolve('single', teamsOf(5), new Map());
    assert.deepEqual(matches.filter((match) => match.round === 1 && match.number).map((match) => match.teams), [[103, 104]]);
    assert.deepEqual(matches.filter((match) => match.round === 2).map((match) => match.teams), [[100, null], [101, 102]]);
    assert.deepEqual(matches[4].from, [null, { win: 1 }]);
    const { matches: all } = play('single', teamsOf(8), (match) => match.teams[0] < match.teams[1]);
    assert.deepEqual(all.at(-1).teams, [100, 101]);
});

test('the final of a double elimination is only played again after an upset', () => {
    const finals = (pick) => play('double', teamsOf(4), pick).matches.filter((match) => match.bracket === 'final');
    assert.equal(finals(() => true).length, 1);
    const again = finals((match) => match.bracket !== 'final' || match.round === 2);
    assert.equal(again.length, 2);
    assert.equal(again[1].winner, again[0].teams[1]);
});

test('round robin: everyone meets once, and never plays twice in a round', () => {
    for (let count = 2; count <= 16; count++) {
        const teams = teamsOf(count);
        const { matches } = play('robin', teams, dice(count));
        assert.equal(matches.length, count * (count - 1) / 2);
        assert.equal(new Set(matches.map((match) => [...match.teams].sort().join())).size, matches.length);
        for (const round of new Set(matches.map((match) => match.round))) {
            const busy = matches.filter((match) => match.round === round).flatMap((match) => match.teams);
            assert.equal(new Set(busy).size, busy.length);
        }
    }
});

test('round robin standings count points, then the difference in score', () => {
    const teams = [1, 2, 3];
    const matches = [{ teams: [1, 2], scores: [3, 0], winner: 1 }, { teams: [2, 3], scores: [1, 1], winner: null }, { teams: [3, 1], scores: [2, 0], winner: 3 }];
    assert.deepEqual(standings(teams, matches).map(({ team, points }) => [team, points]), [[3, 4], [1, 3], [2, 1]]);
    assert.deepEqual(podium('robin', teams, matches).map(({ team, place }) => [team, place]), [[3, 1], [1, 2], [2, 3]]);
    const level = [{ teams: [1, 2], scores: [1, 1], winner: null }];
    assert.deepEqual(podium('robin', [1, 2], level).map(({ place }) => place), [1, 1]);
});

test('boiloff ranks by rounds survived, then by total score', () => {
    const round = (scores) => Object.entries(scores).map(([team, score]) => ({ team: Number(team), score }));
    const first = round({ 1: 5, 2: 50, 3: 7, 4: 7, 5: null });
    assert.deepEqual(boiloff([first]).podium, []);
    const second = round({ 1: 9, 3: 2 });
    const { standings: list, podium: top } = boiloff([first, second, round({ 1: null })]);
    assert.deepEqual(list.map(({ team, survived, total, place }) => [team, survived, total, place]), [[1, 2, 14, 1], [3, 1, 9, 2], [2, 0, 50, 3], [4, 0, 7, 4], [5, 0, 0, 5]]);
    assert.deepEqual(top.map(({ team }) => team), [1, 3, 2]);
    assert.deepEqual(boiloff([first, round({ 3: 0, 4: 0 }), round({ 3: null })]).podium.map(({ place }) => place), [1, 2, 3]);
});
