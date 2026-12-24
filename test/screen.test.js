const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startApp, db } = require('./helpers');
const { resolve } = require('../webapp/lib/bracket');

const HOUR = 3600 * 1000;
const at = (hours) => new Date(Date.now() + hours * HOUR);

let app, gathering, page;
test.before(async () => {
    app = await startApp();
    gathering = await db.Gathering.create({ name: 'LAN', visible: true, date_start: at(-1), date_stop: at(24) });
    page = vm.createContext({ URLSearchParams });
    for (const file of ['schedule.js', 'sponsor_banner.js', 'score.js', 'screen.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../webapp/static/js', file), 'utf8'), page);
});
test.after(() => app.close());

const plain = (value) => JSON.parse(JSON.stringify(value)); // things made in the page's context are never strictly equal

test('the big screen works without logging in, and only shows what is public', async () => {
    const old = await db.Gathering.create({ name: 'Old LAN', visible: false, date_start: at(-200), date_stop: at(-180) });
    const planned = await db.Gathering.create({ name: 'Secret LAN', visible: false, date_start: at(900), date_stop: at(950) });
    await db.GalleryPhoto.bulkCreate([
        { gathering_id: old.id, file: 'old', approved: true },
        { gathering_id: gathering.id, file: 'new', approved: true },
        { gathering_id: gathering.id, file: 'waiting', approved: false },
        { gathering_id: gathering.id, file: 'hidden', approved: false, approved_by: 1 },
        { gathering_id: planned.id, file: 'planned', approved: true },
    ]);
    const item = { kind: 'food', date_start: at(2), gathering_id: gathering.id };
    await db.ScheduleItem.bulkCreate([
        { ...item, title: 'Pizza </script>', visible: true, approved: true },
        { ...item, title: 'Staff only', visible: false, approved: true },
        { ...item, title: 'Suggested', visible: true, approved: false },
    ]);
    const cup = await db.Tournament.create({ gathering_id: gathering.id, name: 'Cup', kind: 'single', team_size: 1, date_start: at(-1), visible: true, started: true });
    await db.Tournament.create({ gathering_id: gathering.id, name: 'Hidden cup', kind: 'single', team_size: 1, date_start: at(-1), visible: false, started: false });
    const teams = [];
    for (const [seed, name] of ['Ann', 'Ben'].entries()) teams.push(await db.TournamentTeam.create({ tournament_id: cup.id, name, seed, disabled: false, join_password: 'secret-hash' }));

    for (const [company, status] of [['Said Yes Inc', 4], ['Maybe Inc', 3]]) {
        const { id } = await db.Sponsors.create({ company, contact: 'Private person', email: 'private@example.test' });
        await db.SponsorsStatus.create({ sponsor_id: id, gathering_id: gathering.id, status });
    }

    // Someone's own suggestions and pictures must not be on it either.
    for (const visit of [await app.visitor(), await app.visitor({ siteUID: 1, isStaff: true })]) {
        const { status, text } = await visit('/api/screen');
        assert.equal(status, 200);
        assert.doesNotMatch(text, /Staff only|Suggested|Hidden cup|secret-hash|Secret LAN|Maybe Inc|[Pp]rivate/);
        const data = JSON.parse(text);
        assert.deepEqual(data.photos.map(({ file, event }) => [file, event]), [['new', 'LAN'], ['old', 'Old LAN']]);
        assert.deepEqual(data.schedule.map((entry) => entry.title), ['Cup', 'Pizza </script>']);
        assert.deepEqual(data.sponsors.map((sponsor) => sponsor.company), ['Said Yes Inc']);
        assert.equal(data.tournaments[0].names[teams[0].id], 'Ann');
        assert.deepEqual(data.tournaments[0].matches[0].teams, teams.map((team) => team.id));
    }
    const { text } = await (await app.visitor())('/screen');
    assert.match(text, /Pizza \\u003c\/script>/);
    const guest = await app.visitor();
    for (const [, url] of text.matchAll(/(?:src|href)="([^"]+)"/g)) assert.equal((await guest(url)).status, 200, url);
});

test('it shows the parts from the address, and pictures in between', () => {
    assert.deepEqual(plain(page.screenParts('?show=photos,nonsense,toString')), ['photos']);
    assert.equal(page.screenParts('?show=nonsense').length, 5);
    const now = new Date();
    const later = (i) => ({ id: i, title: `Item ${i}`, kind: 'food', date_start: at(i + 1).toISOString() });
    const playing = { id: 'tournament-1', tournament: 1, state: 'now', date_start: at(-1).toISOString() };
    const data = { name: 'LAN', schedule: [playing, ...Array.from({ length: 20 }, (_, i) => later(i))], tournaments: [], sponsors: [], photos: [{ file: 'a' }] };
    const keys = (parts, changes) => plain(page.screenPlaylist({ ...data, ...changes }, parts, now)).map((slide) => slide.key);
    const all = ['welcome', 'schedule', 'tournaments', 'photos'];
    assert.deepEqual(keys(all), ['welcome', 'schedule 0', 'photos 1', 'schedule 1', 'photos 2']);
    assert.deepEqual(keys(['photos']), ['photos 0']);
    assert.deepEqual(keys(['sponsors'], { sponsors: Array(7).fill({}) }), ['sponsors 0', 'sponsors 1']);
    // Never empty.
    assert.deepEqual(keys(['photos'], { photos: [] }), ['welcome']);
    assert.deepEqual(keys(['schedule'], { schedule: [] }), ['welcome']);
    const first = (parts) => page.screenPlaylist(data, parts, now).find((slide) => slide.type === 'schedule').items[0].id;
    assert.equal(first(all), 0);
    assert.equal(first(['schedule']), 'tournament-1');

    const list = [{ key: 'a' }, { key: 'b' }, { key: 'c' }];
    const following = (key, index) => page.screenFollowing(list, key, index).slide.key;
    assert.deepEqual([following(undefined, 0), following('a', 0), following('c', 2), following('gone', 1), following('gone', 5)], ['a', 'b', 'a', 'b', 'c']);
});

test('high scores have a ranking, and the screenshots of the top three stay after the end', () => {
    const cup = { id: 1, name: 'Cup', format: 'remote', started: true, finished: false, matches: [], scoring: {}, ranking: [{ team: 1, place: 1, value: 5, file: 'a' }] };
    const keys = (changes) => plain(page.screenPlaylist({ name: 'LAN', schedule: [], sponsors: [], photos: [], tournaments: [{ ...cup, ...changes }] }, ['tournaments'], new Date())).slice(1).map((slide) => slide.type);
    assert.deepEqual(keys({}), ['shots', 'ranking']);
    assert.deepEqual(keys({ ranking: [] }), []);
    assert.deepEqual(keys({ ranking: [{ team: 1, file: null }] }), ['ranking']);
    assert.deepEqual(keys({ finished: true }), ['champion', 'shots']);
    // A contest shows its entries while people vote.
    assert.deepEqual(keys({ scoring: { phase: 'voting' }, ranking: [], entries: [{ id: 1, file: 'a' }] }), ['entries']);
    assert.deepEqual(keys({ scoring: { phase: 'closed' }, ranking: [{ team: 1, place: 1, value: 0, file: 'a' }] }), ['ranking']);
});

test('the countdown goes to the start, then to what is next, then to the end', () => {
    const [start, stop] = [at(1).toISOString(), at(10).toISOString()];
    const schedule = [{ title: 'Pizza', date_start: at(2).toISOString() }];
    const to = (hours, items = schedule) => plain(page.screenCountdown({ start, stop, schedule: items }, at(hours)));
    assert.deepEqual(to(0), { text: 'Starts in', to: start });
    assert.deepEqual(to(1.5), { text: 'Pizza starts in', to: schedule[0].date_start });
    assert.deepEqual(to(5), { text: 'Ends in', to: stop });
    assert.deepEqual(to(11), { text: 'Thanks for coming!', to: null });
});

test('every bracket fits, and shows the matches that are being played', () => {
    for (const format of ['single', 'third', 'double']) {
        for (const count of [2, 3, 5, 8, 12, 33, 64]) {
            const teams = Array.from({ length: count }, (_, i) => i + 1);
            const results = new Map();
            for (;;) {
                const matches = resolve(format, teams, results);
                const ready = matches.filter((match) => match.number && !match.winner && match.teams.every(Boolean));
                if (!ready.length) break;
                const slides = page.screenBrackets({ format, matches });
                const shown = new Map(slides.flatMap((slide) => slide.columns.flat()).map((match) => [match.id, match]));
                const name = `${format} ${count}, after ${results.size}`;
                assert.ok(shown.size && ready.some((match) => shown.has(match.id)), name);
                for (const { columns } of slides) {
                    assert.ok(columns.length <= 4, name);
                    for (const column of columns) {
                        assert.ok(column.length <= 9, name);
                        const places = column.map((match) => match.y).sort((a, b) => a - b);
                        assert.ok(places.every((y, i) => y > 0 && y < 1 && (!i || y - places[i - 1] > 0.1)), `${name}: ${places}`);
                    }
                }
                results.set(ready[0].id, [results.size % 2, 1 - results.size % 2]);
            }
            assert.deepEqual(plain(page.screenBrackets({ format, matches: resolve(format, teams, results) })), []);
        }
    }
});

test('the shapes between slides cover the whole screen', () => {
    const wipes = vm.runInContext('SCREEN_WIPES', page);
    for (const [name, shape] of Object.entries(wipes)) {
        for (const [a, b] of [[0, 0], [0, 0.5], [0, 1], [0.5, 1], [1, 1]]) assert.doesNotMatch(shape(1920, 1080, a, b), /NaN|undefined|Infinity/, name);
    }
    assert.equal(wipes.diamonds(1920, 1080, 0, 0), '');
    assert.equal(wipes.diamonds(1920, 1080, 1, 1), '');
});
