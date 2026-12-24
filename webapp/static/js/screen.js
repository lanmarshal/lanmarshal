// The big screen: slides that run by themselves on a projector or TV. Uses the functions from schedule.js and score.js.
// Everything between slides is drawn as vector shapes, so it is sharp at any size.

const SCREEN_PARTS = { welcome: 'Countdown', schedule: 'Schedule', tournaments: 'Tournaments', sponsors: 'Sponsors', photos: 'Photos' };
const SCREEN_LINES = 5; // schedule items or tournaments on one slide
const SCREEN_BANNERS = 6; // sponsors on one slide
const SCREEN_MATCHES = 8; // matches below each other on one slide
const SCREEN_ROUNDS = 4; // rounds next to each other on one slide

// ---- What to show ----

// The parts in the page's address, such as ?show=schedule,photos. Everything if there are none.
function screenParts(search) {
    const wanted = (new URLSearchParams(search).get('show') || '').split(',').filter((part) => Object.hasOwn(SCREEN_PARTS, part));
    return wanted.length ? wanted : Object.keys(SCREEN_PARTS);
}

const screenPages = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

// What the clock counts down to: the start, then whatever is next on the schedule, then the end.
function screenCountdown({ start, stop, schedule }, now) {
    if (start && new Date(start) > now) return { text: 'Starts in', to: start };
    if (stop && new Date(stop) <= now) return { text: 'Thanks for coming!', to: null };
    const next = schedule.find((item) => scheduleState(item, now) === 'later' && (!stop || new Date(item.date_start) < new Date(stop)));
    if (next) return { text: `${next.title} starts in`, to: next.date_start };
    return stop ? { text: 'Ends in', to: stop } : { text: 'Welcome!', to: null };
}

// The parts of a bracket that fit on a slide, as { title, columns }, each column a list of matches with "y" from 0 to 1.
// Starts at the first round that is still being played, or earlier if there is room.
function screenBrackets({ format, matches }) {
    const double = format === 'double';
    const slides = [];
    for (const [title, brackets] of double ? [['Winners Bracket', ['winners', 'final']], ['Losers Bracket', ['losers']]] : [['', ['winners']]]) {
        const columns = [];
        for (const match of matches) {
            if (!brackets.includes(match.bracket)) continue;
            const key = `${match.bracket} ${match.round}`;
            if (columns.at(-1)?.key !== key) columns.push(Object.assign([], { key }));
            columns.at(-1).push(match);
        }
        const isOpen = (match) => match.number && !match.winner;
        let first = columns.findIndex((column) => column.some(isOpen));
        const third = matches.find((match) => match.bracket === 'third');
        if (first < 0 && third && isOpen(third)) first = columns.length - 1;
        if (first < 0) continue;
        while (first > 0 && columns.length - first < SCREEN_ROUNDS && columns[first - 1].length <= SCREEN_MATCHES) first--;
        const shown = columns.slice(first, first + SCREEN_ROUNDS);

        const groups = screenPages(shown[0], SCREEN_MATCHES);
        groups.forEach((group, i) => {
            const places = new Map(group.map((match, j) => [match.id, (j + 0.5) / group.length]));
            const parts = shown.map((column, c) => column.flatMap((match) => {
                if (c) {
                    // Halfway between the matches the teams come from.
                    const from = match.source.map((source) => places.get(source.win ?? source.lose)).filter((y) => y !== undefined);
                    if (!from.length) return [];
                    places.set(match.id, from.reduce((sum, y) => sum + y, 0) / from.length);
                }
                return places.has(match.id) ? [{ ...match, y: places.get(match.id) }] : [];
            })).filter((column) => column.length);
            if (third && first + SCREEN_ROUNDS >= columns.length && groups.length === 1) parts.at(-1).push({ ...third, y: 0.9 });
            if (groups.length > 1 && !parts.flat().some(isOpen)) return;
            slides.push({ title: [title, groups.length > 1 ? `Part ${i + 1} of ${groups.length}` : ''].filter(Boolean).join(', '), columns: parts });
        });
    }
    return slides;
}

// All slides in order, each { key, part, type, label }. Made again for every slide, so that changes show right away.
function screenPlaylist(data, parts, now) {
    const slides = [];
    const add = (part, type, key, label, extra) => { if (parts.includes(part)) slides.push({ part, type, key, label, ...extra }); };
    add('welcome', 'welcome', 'welcome', data.name);

    // Tournaments that are being played have their own slides, so they don't have to push away what is next.
    const coming = data.schedule.filter((item) => {
        const state = scheduleState(item, now);
        return state === 'later' || (state === 'now' && !(item.tournament && parts.includes('tournaments')));
    });
    screenPages(coming.slice(0, SCREEN_LINES * 2), SCREEN_LINES).forEach((items, i) => add('schedule', 'schedule', `schedule ${i}`, 'Schedule', { items }));

    screenPages(data.tournaments, SCREEN_LINES).forEach((tournaments, i) => add('tournaments', 'tournaments', `tournaments ${i}`, 'Tournaments', { tournaments }));
    for (const tournament of data.tournaments) {
        if (!tournament.started) continue;
        const key = `tournament ${tournament.id}`;
        const one = (type, name, extra) => add('tournaments', type, `${key} ${name}`, tournament.name, { tournament, ...extra });
        if (tournament.finished) one('champion', 'champion');
        // The screenshots stay after the end.
        if (tournament.ranking && topShots(tournament).length) one('shots', 'shots');
        if (tournament.entries?.length) one('entries', 'entries');
        if (tournament.finished) continue;
        if (tournament.ranking) {
            if (tournament.ranking.length) one('ranking', 'ranking');
        } else if (tournament.format === 'robin') one('robin', 'table');
        else if (tournament.format === 'boiloff') one('boiloff', 'round');
        else screenBrackets(tournament).forEach((bracket, i) => one('bracket', i, { bracket }));
    }

    screenPages(data.sponsors, SCREEN_BANNERS).forEach((sponsors, i) => add('sponsors', 'sponsors', `sponsors ${i}`, 'Our Sponsors', { sponsors }));

    if (!parts.includes('photos') || !data.photos.length) return slides.length ? slides : [{ part: 'welcome', type: 'welcome', key: 'welcome', label: data.name }];
    // Some pictures after every second slide.
    const photos = (i) => ({ part: 'photos', type: 'photos', key: `photos ${i}`, label: '' });
    if (!slides.length) return [photos(0)];
    return slides.flatMap((slide, i) => (i % 2 || i === slides.length - 1 ? [slide, photos(i)] : [slide]));
}

// The slide after the one with this key. If that one is gone, whatever took its place.
function screenFollowing(list, key, index) {
    const at = list.findIndex((slide) => slide.key === key);
    const next = (at < 0 ? index : at + 1) % list.length;
    return { slide: list[next], index: next };
}

// ---- Shapes ----

const screenPoint = (angle, radius, x = 0, y = 0) => `${(x + radius * Math.cos(angle)).toFixed(2)} ${(y + radius * Math.sin(angle)).toFixed(2)}`;

const screenPart = (value) => Math.min(1, Math.max(0, value));

// The ways to cover the screen. Each gives the shape that covers it from "a" to "b", both from 0 to 1: covering goes
// from 0-0 to 0-1, and uncovering from 0-1 to 1-1.
const SCREEN_WIPES = {
    // Three blades that open like a fan.
    trefoil(width, height, a, b) {
        const radius = Math.hypot(width, height) / 2 + 2;
        const [x, y] = [width / 2, height / 2];
        const third = Math.PI * 2 / 3;
        return [0, 1, 2].map((i) => {
            const from = -Math.PI / 2 + (i + a) * third + (a + b) * 0.6;
            const to = from + (b - a) * third;
            return `M${x} ${y}L${screenPoint(from, radius, x, y)}A${radius} ${radius} 0 0 1 ${screenPoint(to, radius, x, y)}Z`;
        }).join('');
    },
    // Slanted bars that slide in from both sides.
    bars(width, height, a, b) {
        const count = 6;
        const tall = height / count;
        const slant = tall * 0.7;
        const at = (value, i) => screenPart(value * 1.5 - 0.5 * i / (count - 1)) * (width + slant);
        return Array.from({ length: count }, (_, i) => {
            const [left, right, top, bottom] = [at(a, i), at(b, i), i * tall, (i + 1) * tall + 1];
            const points = [[left, top], [right, top], [right - slant, bottom], [left - slant, bottom]];
            if (i % 2) points.reverse(); // drawn the same way around once mirrored, or a line shows where two bars overlap
            return `M${points.map(([x, y]) => `${(i % 2 ? width - x : x).toFixed(1)} ${y.toFixed(1)}`).join('L')}Z`;
        }).join('');
    },
    // Diamonds that grow until they touch, from one corner to the other.
    diamonds(width, height, a, b) {
        const step = Math.max(width, height) / 14;
        let shape = '';
        for (let y = 0; y <= height + step; y += step) {
            for (let x = 0; x <= width + step; x += step) {
                const late = (x / width + y / height) / 2;
                const at = (value) => screenPart(value * 2.2 - 1.2 * Math.min(1, late));
                const size = (at(b) - at(a)) * step * 1.03;
                if (size > 0) shape += `M${(x - size).toFixed(1)} ${y.toFixed(1)}L${x.toFixed(1)} ${(y - size).toFixed(1)}L${(x + size).toFixed(1)} ${y.toFixed(1)}L${x.toFixed(1)} ${(y + size).toFixed(1)}Z`;
            }
        }
        return shape;
    },
};

function screenSVG(width, height, shapes) {
    const make = (tag, values) => {
        const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
        for (const [name, value] of Object.entries(values)) element.setAttribute(name, value);
        return element;
    };
    const svg = make('svg', { viewBox: `0 0 ${width} ${height}`, 'aria-hidden': 'true' });
    svg.append(...shapes.map((values) => make('path', values)));
    return svg;
}
// The shape that the group chose.
let screenShape = '';
function screenSign(className) {
    const svg = screenSVG(200, 200, [{ d: screenShape, transform: 'translate(100 100)' }]);
    svg.setAttribute('class', className);
    return svg;
}

// ---- Slides ----

// Text that flies in, the "order"-th one on the slide.
function screenIn(order, element) {
    element.classList.add('screen-in');
    element.style.setProperty('--i', order);
    return element;
}

// Smaller letters for a longer text. "wide" is how many letters fit at the biggest size.
const screenSize = (text, biggest, wide) => `${Math.max(biggest * 0.4, Math.min(biggest, biggest * wide / Math.max(1, text.length))).toFixed(2)}rem`;

function screenHeading(text, small) {
    const heading = scheduleElement('h1', '', text);
    heading.style.fontSize = screenSize(text, 6, 24);
    const header = scheduleElement('header', 'screen-header', heading);
    if (small) header.append(scheduleElement('p', '', small));
    return screenIn(0, header);
}

// The heading of a slide about one tournament, with its sponsor.
const sponsoredBy = ({ sponsor }) => (sponsor ? `Sponsored by ${sponsor}` : '');
function tournamentHeading(tournament, small) {
    const header = screenHeading(tournament.name, small || sponsoredBy(tournament));
    if (small && tournament.sponsor) header.querySelector('p').append(scheduleElement('span', 'screen-sponsor', sponsoredBy(tournament)));
    return header;
}

// The top three of a high score tournament or contest, with a picture. More with a tie, as many as fit.
const topShots = ({ ranking, scoring }) => ranking.filter((row) => row.file && row.place <= 3 && (!scoring.phase || row.value)).slice(0, 6);

// Loads these pictures, each [file, place, name, score]. Leaves out the ones that can't be shown, such as when it just left the top three.
async function screenShots(list) {
    const shots = await Promise.all(list.map(async ([file, place, name, score]) => {
        const image = new Image();
        image.src = `/tournaments/shot/${file}.jpg`;
        image.alt = '';
        try {
            await image.decode();
        } catch {
            return null;
        }
        return scheduleElement('figure', '', image, scheduleElement('figcaption', '', scheduleElement('b', '', place), scheduleElement('span', '', name), scheduleElement('strong', '', score)));
    }));
    return shots.filter(Boolean);
}

// Each makes { element, seconds } and possibly "ready", a promise, and "start", which runs when the slide shows and
// returns what to do when it goes away.
const SCREEN_SLIDES = {
    welcome(slide, getData) {
        const { name, place, start, stop } = getData();
        const title = scheduleElement('h1', 'screen-name', name);
        title.style.fontSize = screenSize(name, 13, 11);
        const day = (moment) => new Date(moment).toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
        const dates = start && stop ? [...new Set([day(start), day(stop)])].join(' to ') : '';
        const text = scheduleElement('p', 'screen-until');
        const digits = scheduleElement('div', 'screen-digits');
        const element = scheduleElement('section', 'bright', screenSign('screen-back'), scheduleElement('div', 'screen-welcome',
            screenIn(0, title), screenIn(1, scheduleElement('p', 'screen-place', [place, dates].filter(Boolean).join(', '))),
            screenIn(3, scheduleElement('div', '', text, digits))));
        function tick() {
            const until = screenCountdown(getData(), new Date());
            text.textContent = until.text;
            digits.hidden = !until.to;
            if (!until.to) return;
            const left = Math.max(0, Math.ceil((new Date(until.to) - Date.now()) / 1000));
            const units = [['days', Math.floor(left / 86400)], ['hours', Math.floor(left / 3600) % 24], ['minutes', Math.floor(left / 60) % 60], ['seconds', left % 60]];
            if (!units[0][1]) units.shift();
            digits.replaceChildren(...units.map(([unit, value]) => scheduleElement('div', '', scheduleElement('b', '', String(value).padStart(2, '0')), value === 1 ? unit.slice(0, -1) : unit)));
        }
        tick();
        return { element, seconds: 14, start: () => { const timer = setInterval(tick, 250); return () => clearInterval(timer); } };
    },

    schedule({ items }) {
        const now = new Date();
        const rows = items.map((item, i) => {
            const state = scheduleState(item, now);
            const today = new Date(item.date_start).toDateString() === now.toDateString();
            const time = scheduleElement('div', 'screen-time', state === 'now' ? 'Now' : scheduleTime(item.date_start));
            if (!today && state !== 'now') time.prepend(scheduleElement('small', '', new Date(item.date_start).toLocaleDateString('en-US', { weekday: 'short' })));
            const row = scheduleElement('li', `kind-${item.kind} ${state}`, time, scheduleElement('div', 'screen-title', item.title), scheduleElement('div', 'screen-side', item.location || ''));
            return screenIn(i + 1, row);
        });
        const first = items.find((item) => scheduleState(item, now) === 'later');
        return { element: scheduleElement('section', '', screenSign('screen-back'), screenHeading('Schedule', first ? scheduleDay(first.date_start) : ''), scheduleElement('ol', 'screen-list', ...rows)), seconds: 14 };
    },

    tournaments({ tournaments }) {
        const now = new Date();
        const rows = tournaments.map((tournament, i) => {
            const { name, game, solo, teams, max_teams, winner, started, open, status, date_start } = tournament;
            const start = new Date(date_start);
            const when = `${start.toDateString() === now.toDateString() ? '' : `${start.toLocaleDateString('en-US', { weekday: 'short' })} `}${scheduleTime(start)}`;
            const count = `${teams}${max_teams ? ` of ${max_teams}` : ''} ${solo ? 'player' : 'team'}${(max_teams || teams) === 1 ? '' : 's'}`;
            const state = scheduleElement('div', 'screen-side', scheduleElement('strong', '', winner ? `Winner: ${winner}` : started ? status : when),
                winner || started ? count : `${status}, ${count}`);
            const title = scheduleElement('div', 'screen-title', name);
            if (game && game !== name) title.append(scheduleElement('small', '', game));
            if (tournament.sponsor) title.append(scheduleElement('span', 'screen-sponsor', sponsoredBy(tournament)));
            return screenIn(i + 1, scheduleElement('li', `kind-tournament ${started && !winner ? 'now' : ''} ${open ? 'open' : ''}`, title, state));
        });
        return { element: scheduleElement('section', 'screen-tournaments', screenSign('screen-back'), screenHeading('Tournaments'), scheduleElement('ol', 'screen-list', ...rows)), seconds: 13 };
    },

    bracket({ tournament, bracket }) {
        const board = scheduleElement('div', 'screen-bracket');
        const element = scheduleElement('section', '', tournamentHeading(tournament, bracket.title || (tournament.game === tournament.name ? '' : tournament.game)), board);
        const nameOf = (match, i) => {
            const from = match.from?.[i];
            return match.teams[i] ? tournament.names[match.teams[i]] || 'Unknown' : from ? `${'win' in from ? 'Winner' : 'Loser'} of ${from.win ?? from.lose}` : 'To be decided';
        };
        // Needs to know how big the board is, so it is drawn once the slide is on the page.
        function draw() {
            const { clientWidth: width, clientHeight: height } = board;
            const { columns } = bracket;
            const gap = width * 0.04;
            const wide = Math.min((width - gap * (columns.length - 1)) / columns.length, width * 0.38);
            const rows = Math.max(...columns.map((column) => column.length));
            const tall = Math.min(height / Math.max(rows, 2) * 0.88, height * 0.22);
            const spots = new Map();
            const lines = [];
            const boxes = columns.flatMap((column, c) => column.map((match) => {
                const x = c * (wide + gap);
                const y = match.y * height;
                for (const source of match.bracket === 'third' ? [] : match.source) {
                    const from = spots.get(source.win);
                    if (from) lines.push({ d: `M${from.x + wide} ${from.y}H${x - gap / 2}V${y}H${x}`, pathLength: 1, class: from.won ? 'won' : '', style: `--i:${c}` });
                }
                if (!match.number) return null; // nobody plays here
                spots.set(match.id, { x, y, won: match.winner });
                const ready = match.teams.every(Boolean) && !match.scores;
                const box = scheduleElement('div', `screen-match ${ready ? 'ready' : ''}`, scheduleElement('span', 'screen-number', match.number),
                    ...[0, 1].map((i) => {
                        const line = scheduleElement('div', `${match.teams[i] ? '' : 'unknown'} ${match.winner ? (match.winner === match.teams[i] ? 'won' : 'lost') : ''}`, scheduleElement('span', '', nameOf(match, i)));
                        if (match.scores) line.append(scheduleElement('b', '', match.scores[i]));
                        return line;
                    }));
                if (match.bracket === 'third') box.append(scheduleElement('em', '', 'Third place'));
                Object.assign(box.style, { left: `${x}px`, top: `${y - tall / 2}px`, width: `${wide}px`, height: `${tall}px`, fontSize: `${Math.min(tall * 0.35, wide / 11)}px` });
                return screenIn(c * 2 + 1, box);
            }));
            const svg = screenSVG(width, height, lines);
            board.replaceChildren(svg, ...boxes.filter(Boolean));
        }
        return { element, seconds: 16, placed: draw };
    },

    robin({ tournament }) {
        const rows = tournament.standings.slice(0, 8).map((row, i) => screenIn(i + 1, scheduleElement('li', '', scheduleElement('div', 'screen-rank', i + 1),
            scheduleElement('div', 'screen-title', tournament.names[row.team] || 'Unknown'),
            scheduleElement('div', 'screen-side', scheduleElement('strong', '', `${row.points} ${row.points === 1 ? 'point' : 'points'}`), `${row.won} won, ${row.drawn} drawn, ${row.lost} lost`))));
        const left = tournament.matches.filter((match) => !match.scores).length;
        return { element: scheduleElement('section', 'screen-table', screenSign('screen-back'), tournamentHeading(tournament, `${left} ${left === 1 ? 'match' : 'matches'} to go`), scheduleElement('ol', 'screen-list dense', ...rows)), seconds: 14 };
    },

    boiloff({ tournament }) {
        const { rounds, names } = tournament;
        const playing = [...rounds.at(-1) || []].sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity) || 0);
        const chips = playing.map(({ team, score }, i) => {
            const chip = scheduleElement('li', '', scheduleElement('span', '', names[team] || 'Unknown'));
            if (score !== null) chip.append(scheduleElement('b', '', score));
            return screenIn(1 + i / 3, chip);
        });
        const list = scheduleElement('ol', 'screen-chips', ...chips);
        list.style.setProperty('--columns', playing.length > 32 ? 5 : playing.length > 18 ? 4 : playing.length > 8 ? 3 : 2);
        list.classList.toggle('dense', playing.length > 24);
        return { element: scheduleElement('section', '', screenSign('screen-back'), tournamentHeading(tournament, `Round ${rounds.length}, ${playing.length} still in`), list), seconds: 13 };
    },

    ranking({ tournament }) {
        const { names, scoring, ranking } = tournament;
        const rows = ranking.slice(0, 8).map((row, i) => screenIn(i + 1, scheduleElement('li', '', scheduleElement('div', 'screen-rank', row.place),
            scheduleElement('div', 'screen-title', names[row.team] || 'Unknown'),
            scheduleElement('div', 'screen-side', scheduleElement('strong', '', formatScore(scoring.unit, row.value)), scoring.phase ? (row.won ? 'Won rock paper scissors' : '') : `${row.tries} ${row.tries === 1 ? 'try' : 'tries'}`))));
        const text = scoring.phase ? 'Voting has closed' : scoring.closed ? 'Time is up' : `${scoring.unit === 'time' ? 'Best times' : 'Best scores'} so far`;
        return { element: scheduleElement('section', 'screen-table', screenSign('screen-back'), tournamentHeading(tournament, text), scheduleElement('ol', 'screen-list dense', ...rows)), seconds: 14 };
    },

    // The screenshots of the top three. Waits until they are loaded.
    async shots({ tournament }) {
        const { names, scoring, ranking, finished } = tournament;
        const shots = await screenShots(topShots(tournament).map((row) => [row.file, row.place, names[row.team] || 'Unknown', formatScore(scoring.unit, row.value)]));
        if (!shots.length) return null;
        const board = scheduleElement('div', `screen-shots ${shots.length > 3 ? 'many' : `count-${shots.length}`}`, ...shots.map((shot, i) => screenIn(i * 2 + 1, shot)));
        const text = finished ? 'Final top three' : scoring.phase ? 'Most votes' : 'Top three so far';
        return { element: scheduleElement('section', '', tournamentHeading(tournament, text), board), seconds: 16 };
    },

    // Some entries of a contest while people can vote. Others each time, so all of them get a turn.
    async entries({ tournament }) {
        const { names, scoring } = tournament;
        const some = tournament.entries.map((entry) => [Math.random(), entry]).sort((a, b) => a[0] - b[0]).slice(0, 6).map(([, entry]) => entry);
        const shots = await screenShots(some.map((entry) => [entry.file, '', entry.title || `By ${names[entry.team] || 'Unknown'}`, '']));
        if (!shots.length) return null;
        const board = scheduleElement('div', `screen-shots many ${shots.length < 4 ? 'one-row' : ''}`, ...shots.map((shot, i) => screenIn(i + 1, shot)));
        return { element: scheduleElement('section', '', tournamentHeading(tournament, `Vote on our site until ${scheduleTime(scoring.vote_stop)}`), board), seconds: 16 };
    },

    sponsors({ sponsors }) {
        const cells = sponsors.map((sponsor, i) => screenIn(i + 1, scheduleElement('li', '')));
        const list = scheduleElement('ol', `screen-sponsors ${sponsors.length < 4 ? 'few' : ''}`, ...cells);
        // Only once it is on the page, because the banner measures the name of a sponsor without a picture.
        const placed = () => cells.forEach((cell, i) => cell.append(sponsorBanner(sponsors[i])));
        return { element: scheduleElement('section', '', screenSign('screen-back'), screenHeading('Thank You to Our Sponsors!'), list), seconds: 13, placed };
    },

    champion({ tournament }) {
        const { podium, names, winner, name } = tournament;
        const title = scheduleElement('h1', 'screen-name', winner);
        title.style.fontSize = screenSize(winner, 13, 11);
        const rest = podium.filter((entry) => entry.place > 1).map((entry) => scheduleElement('span', '', scheduleElement('b', '', entry.place === 2 ? '2nd' : '3rd'), names[entry.team] || 'Unknown'));
        return { element: scheduleElement('section', 'bright', screenSign('screen-back'), scheduleElement('div', 'screen-welcome',
            screenIn(0, scheduleElement('p', 'screen-place', `${name}: ${podium.filter((entry) => entry.place === 1).length > 1 ? 'shared first place' : 'the winner is'}`)),
            screenIn(3, title), screenIn(6, scheduleElement('p', 'screen-podium', ...rest)),
            ...tournament.sponsor ? [screenIn(8, scheduleElement('p', 'screen-place', sponsoredBy(tournament)))] : [])), seconds: 10 };
    },
};

// ---- The page ----

const screenWait = (milliseconds) => new Promise((resolve) => { setTimeout(resolve, milliseconds); });

// Calls draw with 0 to 1 until the time is over.
function screenAnimate(milliseconds, draw) {
    return new Promise((resolve) => {
        let begin;
        const frame = (time) => {
            begin ??= time;
            const part = screenPart((time - begin) / milliseconds);
            draw(part);
            if (part < 1) requestAnimationFrame(frame);
            else resolve();
        };
        requestAnimationFrame(frame);
    });
}

function runScreen(data) {
    screenShape = data.sign;
    const get = (id) => document.getElementById(id);
    const stage = get('screen_stage');
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
    let parts = screenParts(window.location.search);
    const shuffle = sponsorShuffler(); // so nobody is always first
    data.sponsors = shuffle(data.sponsors);
    let current = null; // { key, index, part, label, element, stop }
    let timer = null;
    let busy = false;
    let paused = false;

    // ---- Pictures ----

    let deck = []; // in a random order. Every picture has its turn before any comes back
    const broken = new Set();
    // Loads the next picture that can be shown. Leaves out tiny ones and long strips, which look bad this big.
    async function nextPhoto() {
        for (let tries = 0; tries < 8; tries++) {
            const known = new Set(data.photos.map((photo) => photo.file));
            deck = deck.filter((photo) => known.has(photo.file));
            if (!deck.length) {
                deck = data.photos.filter((photo) => !broken.has(photo.file)).map((photo) => [Math.random(), photo]).sort((a, b) => a[0] - b[0]).map(([, photo]) => photo);
                if (!deck.length) return null;
            }
            const photo = deck.shift();
            const image = new Image();
            image.src = `/gallery/photo/${photo.file}.jpg`;
            image.alt = '';
            try {
                await image.decode();
            } catch {
                continue; // it may work later, such as when the network is back
            }
            const { naturalWidth: width, naturalHeight: height } = image;
            if (Math.max(width, height) < 700 || Math.max(width / height, height / width) > 2.6) {
                broken.add(photo.file);
                continue;
            }
            const shape = width / height;
            const fills = width >= 1200 && shape > 1.3 && shape < 2.2;
            const frame = scheduleElement('figure', fills ? 'fills' : '', image, scheduleElement('figcaption', '', `${photo.by}, ${photo.event}`));
            if (!fills) {
                const back = scheduleElement('div', 'screen-blur');
                back.style.backgroundImage = `url("/gallery/photo/${photo.file}_small.jpg")`;
                frame.prepend(back);
            }
            return { frame, image };
        }
        return null;
    }

    async function photoSlide() {
        const first = await nextPhoto();
        if (!first) return null;
        const element = scheduleElement('section', 'screen-photos', first.frame);
        const each = 7;
        const count = Math.min(3, data.photos.length);
        const zoom = ({ image }) => { if (!calm.matches) image.animate({ transform: ['scale(1)', 'scale(1.06)'] }, { duration: (each + 3) * 1000, fill: 'both' }); };
        function start() {
            let stopped = false;
            zoom(first);
            (async () => {
                for (let i = 1; i < count; i++) {
                    const [photo] = await Promise.all([nextPhoto(), screenWait(each * 1000)]);
                    if (stopped || !photo) return;
                    element.append(photo.frame);
                    zoom(photo);
                    // A slanted edge that moves across, from either side.
                    const from = i % 2 ? ['polygon(0 0, 0 0, -30% 100%, -30% 100%)', 'polygon(0 0, 130% 0, 100% 100%, -30% 100%)']
                        : ['polygon(100% 0, 100% 0, 130% 100%, 130% 100%)', 'polygon(-30% 0, 100% 0, 130% 100%, 0 100%)'];
                    const wipe = photo.frame.animate(calm.matches ? { opacity: [0, 1] } : { clipPath: from }, { duration: 1100, easing: 'cubic-bezier(.7,0,.2,1)' });
                    await wipe.finished.catch(() => {});
                    while (element.children.length > 1) element.firstChild.remove();
                }
            })();
            return () => { stopped = true; };
        }
        return { element, seconds: each * count, start };
    }

    // ---- Changing slides ----

    const wipe = get('screen_wipe');
    const mark = get('screen_mark');
    const layers = [...wipe.querySelectorAll('path')];
    const ways = ['bars', 'diamonds']; // the blades are for slides with a label
    let turn = 0;

    // Covers the screen, runs swap, and uncovers it. With a label, the sign and that text show in between.
    async function transition(label, swap) {
        const [width, height] = [window.innerWidth, window.innerHeight];
        const all = `M0 0H${width}V${height}H0Z`;
        const shape = SCREEN_WIPES[label ? 'trefoil' : ways[turn++ % ways.length]];
        const ease = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2);
        const lag = 0.14;
        const late = (t, steps) => ease(screenPart((t - steps * lag) / (1 - (layers.length - 1) * lag)));
        const cover = (t) => layers.forEach((layer, i) => {
            const b = late(t, i);
            layer.setAttribute('d', b === 1 ? all : shape(width, height, 0, b));
        });
        const uncover = (t) => layers.forEach((layer, i) => {
            const a = late(t, layers.length - 1 - i);
            layer.setAttribute('d', a === 0 ? all : a === 1 ? '' : shape(width, height, a, 1));
        });
        const fade = (from, to) => (t) => { cover(1); wipe.style.opacity = from + (to - from) * t; };

        if (label) {
            const text = scheduleElement('p', '', label);
            text.style.fontSize = screenSize(label, 7, 20);
            mark.replaceChildren(screenSign(''), text);
        }
        await screenAnimate(calm.matches ? 500 : 1000, calm.matches ? fade(0, 1) : cover);
        swap();
        if (label) mark.classList.add('on');
        await screenWait(label ? 1100 : 80);
        mark.classList.remove('on');
        if (label) await screenWait(200);
        await screenAnimate(calm.matches ? 500 : 1000, calm.matches ? fade(1, 0) : uncover);
        layers.forEach((layer) => layer.setAttribute('d', ''));
        wipe.style.opacity = '';
    }

    function plan(seconds) {
        clearTimeout(timer);
        timer = paused ? null : setTimeout(advance, seconds * 1000);
    }

    async function advance() {
        if (busy) return;
        busy = true;
        clearTimeout(timer);
        let seconds = 5;
        try {
            const list = screenPlaylist(data, parts, new Date());
            let { slide, index } = screenFollowing(list, current?.key, current?.index ?? 0);
            let made = null;
            // Goes on to the next one when there is no picture to show.
            for (let tries = 0; tries < list.length && !made; tries++) {
                if (tries) ({ slide, index } = screenFollowing(list, slide.key, index));
                if (slide.type === 'welcome' && slide.key === current?.key) return; // the only slide, and it keeps itself up to date
                made = slide.type === 'photos' ? await photoSlide() : await SCREEN_SLIDES[slide.type](slide, () => data);
            }
            if (!made) return;
            const { element } = made;
            element.classList.add('screen-slide');
            const label = slide.label && slide.label !== current?.label ? slide.label : '';
            await transition(label, () => {
                current?.stop?.();
                stage.replaceChildren(element);
                made.placed?.();
                current = { key: slide.key, index, label: slide.label };
                // The slide starts while it is being uncovered.
                setTimeout(() => element.classList.add('on'), label ? 1500 : 250);
            });
            current.stop = made.start?.();
            seconds = made.seconds;
        } catch (error) {
            console.error(error); // one bad slide must not stop the rest
            if (current) current.index++;
        } finally {
            busy = false;
            plan(seconds);
        }
    }

    // ---- The bar at the bottom ----

    function drawBar() {
        const now = new Date();
        get('screen_clock').textContent = scheduleTime(now);
        const next = data.schedule.find((item) => scheduleState(item, now) === 'later');
        const soon = next && new Date(next.date_start) - now < 12 * 60 * 60 * 1000;
        const text = soon ? `Up next: ${next.title} at ${scheduleTime(next.date_start)}` : '';
        if (get('screen_next').textContent !== text) get('screen_next').textContent = text;
        if (get('screen_event').textContent !== data.name) get('screen_event').replaceChildren(screenSign(''), scheduleElement('span', '', data.name));
    }
    drawBar();
    setInterval(drawBar, 1000);

    setInterval(async () => {
        try {
            const response = await fetch('/api/screen');
            if (!response.ok) return;
            const latest = await response.json();
            latest.sponsors = shuffle(latest.sponsors);
            data = latest;
            screenShape = data.sign;
        } catch { /* offline: keep showing what we have */ }
    }, 30 * 1000);

    // ---- Controls, which show when the mouse moves ----

    const controls = get('screen_controls');
    let hide = null;
    function wake() {
        document.body.classList.add('awake');
        clearTimeout(hide);
        hide = setTimeout(() => {
            if (controls.matches(':hover') || controls.contains(document.activeElement)) return wake();
            document.body.classList.remove('awake');
        }, 3000);
    }
    for (const event of ['pointermove', 'pointerdown', 'focusin']) document.addEventListener(event, wake);
    // Otherwise a clicked button keeps the controls open.
    controls.addEventListener('pointerup', () => setTimeout(() => document.activeElement?.blur()));

    const full = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {});
    const pause = () => {
        paused = !paused;
        get('screen_pause').textContent = paused ? 'Continue' : 'Pause';
        if (paused) clearTimeout(timer);
        else advance();
    };
    get('screen_full').addEventListener('click', full);
    get('screen_pause').addEventListener('click', pause);
    get('screen_skip').addEventListener('click', advance);
    document.addEventListener('fullscreenchange', () => { get('screen_full').textContent = document.fullscreenElement ? 'Leave Full Screen' : 'Full Screen'; });
    document.addEventListener('keydown', (event) => {
        if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
        const action = { f: full, F: full, ArrowRight: advance, ...!controls.contains(event.target) && { ' ': pause } }[event.key];
        if (!action) return;
        event.preventDefault();
        action();
    });

    const boxes = Object.entries(SCREEN_PARTS).filter(([part]) => !data.off.includes(part)).map(([part, name]) => {
        const box = Object.assign(document.createElement('input'), { type: 'checkbox', value: part, checked: parts.includes(part) });
        get('screen_parts').append(scheduleElement('label', '', box, name));
        return box;
    });
    get('screen_parts').addEventListener('change', (event) => {
        const wanted = boxes.filter((box) => box.checked).map((box) => box.value);
        if (!wanted.length) { // something has to show
            event.target.checked = true;
            return;
        }
        parts = wanted;
        window.history.replaceState(null, '', wanted.length === boxes.length ? '/screen' : `/screen?show=${wanted.join(',')}`);
    });

    // Keeps the display from going to sleep. Browsers only allow this over HTTPS, and stop it when the page is hidden.
    const stayAwake = () => { if (!document.hidden) navigator.wakeLock?.request('screen').catch(() => {}); };
    document.addEventListener('visibilitychange', stayAwake);
    stayAwake();

    document.fonts.ready.then(advance);
}
