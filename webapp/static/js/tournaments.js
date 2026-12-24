// Tournaments, for visitors and for staff. Uses make() from people.js, send.js and score.js.

const teamName = (data, id) => data.teams.find((team) => team.id === id)?.name || 'Unknown';

// What a round is called. "last" is the number of the last round in the same part of the bracket.
function roundName(bracket, round, last, double) {
    if (bracket === 'final') return round === 1 ? 'Grand Final' : 'Deciding Match';
    if (bracket === 'third') return 'Third Place';
    if (bracket === 'winners') {
        if (round === last) return double ? "Winners' Final" : 'Final';
        if (round === last - 1 && !double) return 'Semifinals';
        if (round === last - 2 && !double) return 'Quarterfinals';
    }
    return `Round ${round}`;
}

// What staff should know about a match, or null: what captains reported, and whether that made it official.
function reportState(data, match) {
    if (match.agreed) return { text: 'Captains agreed', style: 'text-bg-success' };
    const reports = data.reports.filter((report) => report.match === match.id);
    if (!reports.length) return null;
    return reports.length > 1 ? { text: 'Captains disagree', style: 'text-bg-danger' } : { text: 'Reported', style: 'text-bg-warning' };
}

// One match. With onClick, matches with two known teams are buttons.
function matchBox(data, match, onClick) {
    const known = match.teams.every((team) => team && team !== 'bye');
    const box = make(onClick && known ? 'button' : 'div', `match ${match.number ? '' : 'bye'} ${known && !match.scores ? 'ready' : ''}`);
    if (!match.number) {
        box.setAttribute('aria-hidden', 'true');
        box.append(make('div', 'match-number', '-'), make('div', 'match-team', '-'), make('div', 'match-team', '-'));
        return box;
    }
    const title = make('div', 'match-number d-flex justify-content-between gap-2');
    title.append(make('span', '', `Match ${match.number}`));
    const reported = onClick && reportState(data, match);
    if (reported) title.append(make('span', `badge ${reported.style}`, reported.text));
    box.append(title);
    match.teams.forEach((team, i) => {
        const from = match.from[i];
        const text = team ? teamName(data, team) : from ? ('win' in from ? `Winner of match ${from.win}` : `Loser of match ${from.lose}`) : 'To be decided';
        const row = make('div', `match-team ${team ? '' : 'unknown'} ${team && match.winner === team ? 'won' : ''} ${team && team === data.me?.team ? 'mine' : ''}`);
        const name = make('span', 'name', text);
        name.title = text;
        row.append(name);
        if (match.scores) row.append(make('span', '', match.scores[i]));
        box.append(row);
    });
    if (box.tagName === 'BUTTON') {
        box.type = 'button';
        box.addEventListener('click', () => onClick(match));
    }
    return box;
}

function simpleTable(titles, rows) {
    const table = make('table', 'table align-middle mb-0');
    const head = make('tr');
    titles.forEach((title, i) => head.append(make('th', i === 1 ? '' : 'text-end', title)));
    const thead = make('thead');
    thead.append(head);
    const body = make('tbody');
    body.append(...rows);
    table.append(thead, body);
    const wrapper = make('div', 'table-responsive mb-4');
    wrapper.append(table);
    return wrapper;
}

// A boiloff: how everyone stands, and each round with the latest first.
function drawRounds(place, data) {
    const mine = (team) => (team === data.me?.team ? 'table-active' : '');
    const finished = data.podium.length > 0;
    place.append(make('h4', '', 'Standings'), simpleTable(['#', 'Team', 'Rounds survived', 'Total score'], data.standings.map((row) => {
        const line = make('tr', mine(row.team));
        line.append(make('td', 'text-end', row.place), make('td', 'fw-semibold text-break', teamName(data, row.team)), make('td', 'text-end', row.survived), make('td', 'text-end', row.total));
        return line;
    })));
    data.rounds.forEach((round, i) => {
        if (finished && i === data.rounds.length - 1) return; // only the winner is left
        const next = data.rounds[i + 1];
        const list = [...round].sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity) || 0);
        const box = make('section');
        box.append(make('h4', '', `Round ${i + 1}${next ? '' : ' (now playing)'}`), simpleTable(['Score', 'Team', ''], list.map(({ team, score }) => {
            const line = make('tr', mine(team));
            const status = make('td', 'text-end');
            if (next) {
                const through = next.some((entry) => entry.team === team);
                status.append(make('span', `badge ${through ? 'text-bg-success' : 'text-bg-secondary'}`, !through ? 'Out' : next.length === 1 ? 'Winner' : 'Through'));
            }
            line.append(make('td', 'text-end', score ?? '–'), make('td', 'text-break', teamName(data, team)), status);
            return line;
        })));
        place.querySelector('section') ? place.insertBefore(box, place.querySelector('section')) : place.append(box);
    });
}

// ---- High scores ----

const shotAddress = (file, small) => `/tournaments/shot/${file}${small ? '_small' : ''}.jpg`;
const TRY_STATES = { waiting: ['Waiting to be checked', 'text-bg-warning'], counted: ['Counts', 'text-bg-success'], approved: ['Approved', 'text-bg-success'], rejected: ['Not accepted', 'text-bg-danger'] };

// How many tries a team has used. Rejected ones don't count.
const triesUsed = (data, team) => data.tries.filter((row) => row.team === team && row.status !== 'rejected').length;

// A picture that opens in full in a new tab.
function shotLink(file, about, small) {
    const link = make('a');
    Object.assign(link, { href: shotAddress(file), target: '_blank', rel: 'noopener' });
    const image = make('img');
    Object.assign(image, { src: shotAddress(file, small), alt: about, loading: 'lazy' });
    link.append(image);
    return link;
}

// One try in a list. "extra" goes at the end, such as buttons.
function tryRow(data, row, name, extra = []) {
    const contest = data.kind === 'contest';
    const [state, style] = TRY_STATES[contest && row.status === 'counted' ? 'approved' : row.status];
    const line = make('div', 'try');
    if (name) line.append(make('span', 'fw-semibold text-break', name));
    line.append(contest ? make('span', 'text-break', row.title || 'No title') : make('span', 'score fw-bold', formatScore(data.scoring.unit, row.value)), make('span', `badge ${style}`, state));
    if (row.reason) line.append(make('span', 'text-break', row.reason));
    if (row.file) {
        const link = make('a', '', 'Screenshot');
        Object.assign(link, { href: shotAddress(row.file), target: '_blank', rel: 'noopener' });
        line.append(link);
    }
    line.append(...extra);
    return line;
}

// Who can vote in a contest, for in a sentence.
const VOTERS = { ticket: ['everyone with a ticket', 'Each ticket is one vote'], holder: ['everyone with a ticket', 'Everyone with a ticket has one vote'], anyone: ['everyone', "Everyone has one vote, and you don't need a ticket"] };

// The rules of a high score tournament in a few words.
function scoringText({ voters, tries, low_wins, unit, date_stop, vote_stop, finished, closed, phase }) {
    if (phase === 'entries') return `Send in ${tries === 1 ? 'a screenshot' : `up to ${tries} screenshots`} until ${formatDateTime(date_stop)}. Then ${VOTERS[voters][0]} can vote until ${formatDateTime(vote_stop)}. ${VOTERS[voters][1]}.`;
    if (phase === 'voting') return `Vote for your favorite until ${formatDateTime(vote_stop)}! ${VOTERS[voters][1]}. You can change your mind until then. Nobody sees the counts before that.`;
    if (phase) return finished ? 'The most votes won.' : 'Voting has closed. The winners become final once this is finished.';
    const best = unit === 'time' ? (low_wins ? 'The fastest time wins' : 'The longest time wins') : (low_wins ? 'The lowest score wins' : 'The highest score wins');
    const stop = finished ? '' : closed ? ' No new scores are taken.' : date_stop ? ` Scores are taken until ${formatDateTime(date_stop)}.` : '';
    return `${best}. ${tries === 1 ? 'Everyone has one try.' : `${tries ? `Everyone has ${tries} tries` : 'Try as often as you like'}, and your best one counts.`}${stop}`;
}

// All entries of a contest, in a random order that stays the same while the page is open. With onVote, people can vote.
const entryPlaces = new Map();
function entryGallery(data, onVote) {
    const placeOf = ({ id }) => {
        if (!entryPlaces.has(id)) entryPlaces.set(id, Math.random());
        return entryPlaces.get(id);
    };
    const { most = 0, entries: mine = {} } = data.my_votes || {};
    const used = Object.values(mine).reduce((sum, count) => sum + count, 0);
    const box = make('div', 'entries');
    box.append(...data.entries.toSorted((a, b) => b.votes - a.votes || placeOf(a) - placeOf(b)).map((entry) => {
        const count = mine[entry.id] || 0;
        const name = teamName(data, entry.team);
        const title = entry.title || `Entry by ${name}`;
        const figure = make('figure', `shot ${count ? 'chosen' : ''}`);
        const caption = make('figcaption');
        const text = make('span');
        text.append(make('strong', '', title));
        if (entry.title) text.append(make('div', 'small text-body-secondary', name));
        caption.append(text);
        const vote = (label, about, votes, style, disabled = false) => {
            const button = make('button', `btn btn-sm ${style}`, label);
            Object.assign(button, { type: 'button', disabled });
            button.setAttribute('aria-label', about);
            button.addEventListener('click', () => onVote(entry.id, votes));
            return button;
        };
        if (entry.votes !== null) caption.append(make('b', '', formatScore('votes', entry.votes)));
        else if (entry.team === data.me?.team) caption.append(make('small', 'text-body-secondary', 'Your entry'));
        else if (onVote && most === 1) {
            caption.append(count ? vote('✓ Your Vote', `Take back your vote for ${title}`, 0, 'btn-success') : vote('Vote', `Vote for ${title}`, 1, 'btn-outline-primary'));
        } else if (onVote && most > 1) {
            if (count) caption.append(vote('−', `One vote less for ${title}`, count - 1, 'btn-outline-light'), make('b', '', formatScore('votes', count)));
            caption.append(vote(count ? '+' : 'Vote', `One vote more for ${title}`, count + 1, 'btn-outline-primary', used >= most));
        }
        figure.append(shotLink(entry.file, `${title}, by ${name}`, true), caption);
        return figure;
    }));
    return box;
}

// What someone should know about their votes.
function votesText({ me, my_votes: votes, scoring }) {
    if (!me?.id) return scoring.voters === 'anyone' ? "Log in with Steam to vote. You don't need a ticket." : 'Log in with Steam to vote.';
    if (!votes.most) return me.ticket ? 'You can vote once your ticket is paid.' : 'You need a ticket for this event to vote.';
    const left = votes.most - Object.values(votes.entries).reduce((sum, count) => sum + count, 0);
    if (votes.most === 1) return left ? 'You have one vote.' : 'You have voted. Click another entry to change your vote.';
    return `You have ${votes.most} votes, one for each ticket. ${left ? `${left} left.` : 'You have used them all.'}`;
}

// The screenshots of the top three, and the ranking. onVote is for contests.
function drawRanking(place, data, onVote) {
    const { scoring, ranking, entries } = data;
    place.append(make('p', '', scoringText(scoring)));
    if (entries && scoring.phase !== 'closed') {
        if (scoring.phase === 'entries' && !entries.length) return;
        if (scoring.phase === 'voting' && onVote) {
            place.append(make('p', 'fw-bold', votesText(data)));
            if (!data.me.id) {
                const login = make('a', 'btn btn-primary mb-3', 'Log In to Vote');
                login.href = '/auth/steam';
                place.append(login);
            }
        }
        place.append(make('h4', '', 'Entries'), entries.length ? entryGallery(data, scoring.phase === 'voting' ? onVote : null) : make('p', 'text-body-secondary', 'There are no entries.'));
        return;
    }
    const shots = ranking.filter((row) => row.file && row.place <= 3 && (!entries || row.value));
    if (shots.length) {
        const box = make('div', `shots ${shots.length === 3 ? 'three' : ''}`);
        box.append(...shots.map((row) => {
            const [name, score] = [teamName(data, row.team), formatScore(scoring.unit, row.value)];
            const figure = make('figure', 'shot');
            const caption = make('figcaption');
            caption.append(make('b', '', `#${row.place}`), make('span', '', name), make('strong', '', score));
            figure.append(shotLink(row.file, `Screenshot of ${name} with ${score}`), caption);
            return figure;
        }));
        place.append(box);
    }
    place.append(make('h4', '', 'Ranking'));
    if (!ranking.length) return place.append(make('p', 'text-body-secondary', entries ? 'There are no entries.' : 'No scores yet. Be the first!'));
    place.append(simpleTable(['#', 'Player', entries ? 'Votes' : scoring.unit === 'time' ? 'Best time' : 'Best score', entries ? '' : 'Tries'], ranking.map((row) => {
        const line = make('tr', row.team === data.me?.team ? 'table-active' : '');
        line.append(make('td', 'text-end', row.place), make('td', 'fw-semibold text-break', teamName(data, row.team)), make('td', 'text-end score fw-bold', entries ? row.value : formatScore(scoring.unit, row.value)), make('td', 'text-end', entries ? (row.won ? 'Won rock paper scissors' : row.tied ? 'Tied' : '') : row.tries));
        return line;
    })));
    if (entries) place.append(make('h4', '', 'All Entries'), entryGallery(data));
}

// The label above a box for a score, and the keys a phone shows for it.
function scoreField(input, label, { unit }) {
    label.textContent = { time: 'Time, such as 1:23.45', votes: 'Title (optional)' }[unit] || 'Score';
    input.inputMode = unit === 'points' ? 'numeric' : 'text';
}
const SCORE_PROBLEM = { time: 'Enter a time, such as 1:23.45', points: 'Enter the score as a whole number' };

// Everything about the matches: who won, the round robin table and the bracket.
function drawMatches(place, data, onClick, onVote) {
    const scrolled = [...place.querySelectorAll('.bracket')].map((element) => element.scrollLeft);
    place.replaceChildren();
    if (!data.started) {
        if (data.scoring) place.append(make('p', '', scoringText(data.scoring)));
        return;
    }

    if (data.podium.length) {
        const box = make('div', 'alert alert-warning text-center');
        const winners = data.podium.filter((entry) => entry.place === 1).map((entry) => teamName(data, entry.team));
        box.append(make('div', 'fs-4 fw-bold text-break', `🏆 ${winners.join(' and ')}`));
        const rest = data.podium.filter((entry) => entry.place > 1).map((entry) => `${entry.place === 2 ? '2nd' : '3rd'}: ${teamName(data, entry.team)}`);
        if (rest.length) box.append(make('div', 'text-break', rest.join(' · ')));
        place.append(box);
    }

    if (data.scoring) return drawRanking(place, data, onVote);
    if (data.kind === 'boiloff') return drawRounds(place, data);
    if (data.standings) {
        const table = make('table', 'table align-middle');
        const head = make('tr');
        for (const title of ['#', 'Team', 'Played', 'Won', 'Drawn', 'Lost', 'Score', 'Points']) head.append(make('th', title === 'Team' ? '' : 'text-end', title));
        const thead = make('thead');
        thead.append(head);
        const body = make('tbody');
        data.standings.forEach((row, i) => {
            const line = make('tr', row.team === data.me?.team ? 'table-active' : '');
            line.append(make('td', 'text-end', i + 1), make('td', 'fw-semibold text-break', teamName(data, row.team)));
            for (const value of [row.played, row.won, row.drawn, row.lost, `${row.scored}–${row.against}`, row.points]) line.append(make('td', 'text-end text-nowrap', value));
            body.append(line);
        });
        table.append(thead, body);
        const wrapper = make('div', 'table-responsive mb-4');
        wrapper.append(table);
        place.append(wrapper);
    }

    const double = data.kind === 'double';
    const parts = double ? [['Winners', ['winners', 'final']], ['Losers', ['losers']]] : [[data.kind === 'robin' ? 'Matches' : 'Bracket', ['robin', 'winners', 'third']]];
    for (const [title, brackets] of parts) {
        const columns = new Map();
        for (const match of data.matches) {
            if (!brackets.includes(match.bracket)) continue;
            const key = `${match.bracket} ${match.round}`;
            if (!columns.has(key)) columns.set(key, []);
            columns.get(key).push(match);
        }
        // A round can be nothing but byes.
        const shown = [...columns.values()].filter((matches) => matches.some((match) => match.number));
        if (!shown.length) continue;
        const bracket = make('div', `bracket ${data.kind === 'robin' ? 'robin' : ''}`);
        bracket.tabIndex = 0; // so it can be scrolled with the keyboard
        bracket.setAttribute('role', 'group');
        bracket.setAttribute('aria-label', title);
        for (const matches of shown) {
            const [{ bracket: part, round }] = matches;
            const last = Math.max(...data.matches.filter((match) => match.bracket === part).map((match) => match.round));
            const column = make('div', 'bracket-round');
            const list = make('div', 'bracket-matches');
            list.append(...matches.map((match) => matchBox(data, match, onClick)));
            column.append(make('h5', '', roundName(part, round, last, double)), list);
            bracket.append(column);
        }
        place.append(make('h4', 'mt-3', title), bracket);
    }
    place.querySelectorAll('.bracket').forEach((element, i) => { element.scrollLeft = scrolled[i] || 0; });
}

function playerRow(player, captain) {
    const row = make('div', 'player');
    if (player.avatar) {
        const image = make('img');
        image.src = player.avatar;
        image.alt = '';
        image.draggable = false;
        row.append(image);
    }
    const name = make('span', 'flex-grow-1', player.name);
    if (captain) name.append(' ', make('span', 'badge text-bg-warning', 'Captain'));
    row.append(name);
    return row;
}

// Checks for changes while the page is open.
function keepUp(url, update, busy = () => false, seconds = 60) {
    setInterval(async () => {
        if (document.hidden || busy()) return;
        try {
            const response = await fetch(url);
            if (response.ok && !busy()) update(await response.json());
        } catch { /* offline: keep showing what we have */ }
    }, seconds * 1000);
}

// Sends in a score, or the title of an entry, with its screenshot, as a JPEG in two sizes. Returns { reply } or { error }, like sendJSON.
async function sendShot(url, name, value, file) {
    const form = new FormData();
    form.append(name, value);
    try {
        const bitmap = await createImageBitmap(file);
        form.append('photo', await shrink(bitmap, 2560, 0.88), 'photo.jpg');
        form.append('small', await shrink(bitmap, 640, 0.8), 'small.jpg');
        bitmap.close();
    } catch {
        return { error: "Your browser can't read that picture. Try saving it as a PNG or JPG first" };
    }
    try {
        const response = await fetch(url, { method: 'POST', body: form });
        const reply = await response.json();
        return response.ok ? { reply } : { error: reply.error || 'That did not work. Try again' };
    } catch {
        return { error: 'Could not reach the site. Check your connection and try again' };
    }
}

// A tournament's public page.
function showTournament(data) {
    const get = (id) => document.getElementById(id);
    const solo = data.team_size === 1;
    const runner = data.run?.name || 'staff';
    const api = `/api/tournaments/${data.id}`;

    async function send(action, body) {
        const { reply, error } = await sendJSON(`${api}/${action}`, body);
        showMessage('tournament_problem', error);
        if (reply) draw(reply);
    }

    function draw(next) {
        data = next;
        const { me } = data;
        const mine = data.teams.find((team) => team.id === me.team);
        const taking = data.teams.filter((team) => !team.disabled);
        const full = data.max_teams && taking.length >= data.max_teams;
        const { open } = data;
        const fixed = data.started && !(data.scoring && !data.scoring.finished && !data.tries.length); // can't leave any more

        get('signup_form').hidden = !(open && me.ticket && !mine && !full);
        get('signup_mine').hidden = !mine || data.past;
        if (mine) {
            const captain = mine.captain_id === me.id;
            get('signup_status').textContent = (solo ? 'You are signed up.' : `You are ${captain ? 'the captain of' : 'on'} ${mine.name}.`)
                + (mine.disabled ? ` It has been taken out of the tournament. Ask ${runner} why.` : '');
            get('signup_leave').hidden = fixed;
            get('signup_rename').hidden = data.started || solo || !captain;
            get('signup_password_change').hidden = data.started || solo || !captain;
            get('signup_password_change').textContent = mine.locked ? 'Change Password' : 'Set Join Password';
            get('signup_joining').hidden = data.started || solo || !captain;
            get('signup_joining').textContent = mine.locked ? 'People need your password to join.' : 'Anyone who is logged in can join.';
        }
        let note = '';
        if ((!data.started || (data.scoring && !data.scoring.closed)) && !mine && !data.past) {
            if (!open) note = 'Sign-ups are closed.';
            else if (!me.id) note = solo ? 'Log in with Steam to sign up.' : 'Log in with Steam to sign up a team, or to join one.';
            else if (full) note = solo ? 'This tournament is full.' : "There is no room for more teams, but you can still join one that isn't full.";
            else if (!me.ticket) note = solo ? 'You need a ticket for this event to sign up.' : 'You need a ticket for this event to sign up a team, but not to join one below.';
        }
        showMessage('signup_note', note);
        get('signup_login').hidden = !(open && !me.id);
        get('signup_ticket').hidden = !(open && !full && me.id && !me.ticket);

        if (!solo) drawLooking(mine, open);
        drawReports(mine);
        if (data.scoring) drawScores(mine);
        drawMatches(get('tournament_matches'), data, null, (entry, count) => send('vote', { entry, count }));
        const shown = data.started ? taking : data.teams;
        get('team_count').textContent = `${taking.length}${data.max_teams ? ` of ${data.max_teams}` : ''}`;
        get('team_list').replaceChildren(...shown.map((team) => {
            const box = make('div', `team ${team.disabled ? 'disabled' : ''}`);
            const title = make('div', 'd-flex justify-content-between gap-2');
            title.append(make('strong', 'team-name', team.name));
            if (team.disabled) title.append(make('span', 'badge text-bg-secondary align-self-start', 'Not taking part'));
            box.append(title);
            if (solo) return box;
            box.append(...team.players.map((player) => playerRow(player, player.id === team.captain_id)));
            if (open && !team.disabled && team.players.length < data.team_size) {
                const room = make('div', 'd-flex justify-content-between align-items-center gap-2 mt-2');
                room.append(make('span', 'small text-body-secondary', `${team.players.length} of ${data.team_size}${team.locked ? ', needs a password' : ''}`));
                if (me.id && !mine) {
                    const button = make('button', 'btn btn-sm btn-outline-primary', 'Join');
                    button.type = 'button';
                    button.setAttribute('aria-label', `Join ${team.name}`);
                    button.addEventListener('click', () => {
                        const password = team.locked ? window.prompt(`Password for ${team.name}`) : '';
                        if (password !== null) send('join', { team_id: team.id, password });
                    });
                    room.append(button);
                }
                box.append(room);
            }
            return box;
        }));
        get('team_none').hidden = shown.length > 0;
    }

    // This player's own tries, and sending in another one.
    function drawScores(mine) {
        const { scoring, tries } = data;
        get('scores_box').hidden = !mine || !data.started || data.past || (scoring.closed && !tries.length);
        if (!mine) return;
        const used = triesUsed(data, mine.id);
        const left = scoring.tries ? scoring.tries - used : Infinity;
        const canTry = !scoring.closed && !mine.disabled && left > 0;
        if (data.kind === 'contest') {
            get('scores_about').textContent = canTry ? `${scoring.tries === 1 ? 'You can send in one entry.' : `${used} of ${scoring.tries} entries sent in.`} ${data.me.staff ? 'You are staff, so it is approved right away.' : 'It takes part once it has been approved.'}` : '';
        }
        const next = !canTry ? '' : data.kind === 'remote' ? 'It counts once it has been checked.' : `Go to the station to play. ${data.run ? runner : 'Staff'} will enter your score.`;
        if (data.kind !== 'contest') get('scores_about').textContent = [scoring.tries ? `${used} of ${scoring.tries} ${scoring.tries === 1 ? 'try' : 'tries'} used.` : '', next].filter(Boolean).join(' ');
        get('scores_list').replaceChildren(...tries.map((row) => tryRow(data, row)));
        const form = get('submit_form');
        if (!form) return;
        form.hidden = !canTry;
        scoreField(get('submit_value'), get('submit_label'), scoring);
    }
    function submitting() {
        const [form, file, preview, button] = ['submit_form', 'submit_file', 'submit_preview', 'submit_send'].map(get);
        const show = () => {
            URL.revokeObjectURL(preview.src);
            preview.hidden = !file.files.length;
            if (file.files.length) preview.src = URL.createObjectURL(file.files[0]);
        };
        file.addEventListener('change', show);
        document.addEventListener('paste', (event) => {
            const image = [...event.clipboardData.files].find((entry) => entry.type.startsWith('image/'));
            if (!image || form.hidden || button.disabled) return;
            event.preventDefault();
            const list = new DataTransfer();
            list.items.add(image);
            file.files = list.files;
            show();
        });
        form.addEventListener('submit', async (event) => {
            event.preventDefault();
            const { unit } = data.scoring;
            const contest = unit === 'votes';
            const value = contest ? get('submit_value').value : parseScore(unit, get('submit_value').value);
            if (value === null) return showMessage('tournament_problem', SCORE_PROBLEM[unit]);
            const label = button.textContent;
            button.disabled = true;
            button.textContent = 'Sending…';
            const { reply, error } = await sendShot(`${api}/submit`, contest ? 'title' : 'value', value, file.files[0]);
            button.disabled = false;
            button.textContent = label;
            showMessage('tournament_problem', error);
            if (error) return get('tournament_problem').scrollIntoView({ block: 'center' });
            form.reset();
            show();
            draw(reply);
        });
    }
    if (get('submit_form')) submitting();

    // Who is looking for a team. Captains with room can add them to theirs.
    function drawLooking(mine, open) {
        const { me, looking } = data;
        const listed = looking.some((player) => player.id === me.id);
        const canPick = Boolean(mine) && mine.captain_id === me.id && !mine.disabled && mine.players.length < data.team_size;
        get('looking_box').hidden = !open || !(looking.length || (me.id && !mine));
        get('looking_count').textContent = looking.length;
        get('looking_about').textContent = canPick ? 'Add anyone here to your team. They have already agreed to that.'
            : listed ? 'You are on the list. A captain can add you to their team.'
            : mine ? '' : 'No team yet? Get on the list, and a captain can add you to theirs. You don\'t need a ticket for this.';
        const change = get('looking_change');
        change.hidden = !me.id || Boolean(mine);
        change.textContent = listed ? 'Take Me off the List' : "I'm Looking for a Team";
        change.className = `btn btn-sm ${listed ? 'btn-outline-danger' : 'btn-primary'}`;
        change.onclick = () => send('looking', { looking: !listed });
        get('looking_list').hidden = !looking.length;
        get('looking_list').replaceChildren(...looking.map((player) => {
            const row = playerRow(player);
            if (canPick) {
                const button = make('button', 'btn btn-sm btn-outline-primary', 'Add to My Team');
                button.type = 'button';
                button.setAttribute('aria-label', `Add ${player.name} to my team`);
                button.addEventListener('click', () => send('pick', { user_id: player.id }));
                row.append(button);
            }
            return row;
        }));
    }

    // Where captains report scores: a line for each of their matches that has none yet.
    let typing = false;
    function drawReports(mine) {
        typing = false;
        const captain = data.captains_report && data.started && mine && mine.captain_id === data.me.id && !data.podium.length;
        const lines = !captain ? [] : data.kind === 'boiloff' ? [roundLine(mine)].filter(Boolean)
            : data.matches.filter((match) => match.number && !match.scores && match.teams.includes(mine.id) && match.teams.every(Boolean)).map((match) => matchLine(match, mine));
        get('report_guide').hidden = !data.captains_report || Boolean(data.scoring);
        get('report_off').hidden = Boolean(data.scoring) || data.captains_report || data.podium.length > 0 || data.past;
        get('report_box').hidden = !lines.length;
        get('report_list').replaceChildren(...lines);
        get('report_about').textContent = data.kind === 'boiloff' ? `This goes to ${runner}, who decides who goes through.` : `It counts as soon as both captains report the same score. Until then, ${runner} can see what you reported.`;
    }
    function scoreInput(label, value) {
        const input = make('input', 'form-control form-control-sm');
        Object.assign(input, { type: 'number', step: 1, required: true, value: value ?? '' });
        input.style.width = '5.5rem';
        input.setAttribute('aria-label', label);
        return input;
    }
    function reportLine(title, about, fields, sent, getValues) {
        const form = make('form', 'team');
        const row = make('div', 'd-flex flex-wrap align-items-center gap-2 mt-1');
        const button = make('button', 'btn btn-sm btn-primary', sent ? 'Change Report' : 'Report Score');
        button.type = 'submit';
        row.append(...fields, button);
        form.append(make('strong', '', title));
        if (about) form.append(make('div', 'small text-warning', about));
        form.append(row);
        form.addEventListener('input', () => { typing = true; });
        form.addEventListener('submit', (event) => { event.preventDefault(); send('report', getValues()); });
        return { form, row };
    }
    function matchLine(match, mine) {
        const reports = data.reports.filter((report) => report.match === match.id);
        const own = reports.find((report) => report.team === mine.id);
        const other = reports.find((report) => report.team !== mine.id);
        const opponent = teamName(data, match.teams.find((team) => team !== mine.id));
        const about = own && other ? `You reported ${own.scores.join('–')}, but ${opponent} reported ${other.scores.join('–')}. Change yours if it is wrong, or ask ${runner}.`
            : own ? `You reported ${own.scores.join('–')}. Waiting for ${opponent}.`
            : other ? `${opponent} reported ${other.scores.join('–')}.` : '';
        const inputs = match.teams.map((team, i) => {
            const input = scoreInput(`Score of ${teamName(data, team)}`, own?.scores[i]);
            Object.assign(input, { min: 0, max: 99999 });
            return input;
        });
        const [first, second] = match.teams.map((team) => make('span', 'text-break', teamName(data, team)));
        const values = (scores) => ({ match: match.id, teams: match.teams, scores });
        const { form, row } = reportLine(`Match ${match.number}`, about, [first, inputs[0], make('span', '', '–'), inputs[1], second], own, () => values(inputs.map((input) => Number(input.value))));
        if (other) {
            const agree = make('button', 'btn btn-sm btn-success', `Confirm ${other.scores.join('–')}`);
            agree.type = 'button';
            agree.addEventListener('click', () => send('report', values(other.scores)));
            row.append(agree);
        }
        return form;
    }
    function roundLine(mine) {
        const entry = data.rounds.at(-1).find(({ team }) => team === mine.id);
        if (!entry || entry.score !== null) return null;
        const [own] = data.reports;
        const input = scoreInput('Your score', own?.scores[0]);
        return reportLine(`Round ${data.rounds.length}`, own ? `You reported ${own.scores[0]}.` : '', [make('span', '', 'Your score'), input], own, () => ({ round: data.rounds.length, score: Number(input.value) })).form;
    }

    get('signup_form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const button = get('signup_send');
        button.disabled = true;
        await send('signup', { name: get('signup_name')?.value, password: get('signup_password')?.value });
        button.disabled = false;
    });
    get('signup_leave').addEventListener('click', () => {
        const team = data.teams.find(({ id }) => id === data.me.team);
        const question = solo ? 'Take yourself out of this tournament?' : team.players.length > 1 ? `Leave ${team.name}?` : `Take ${team.name} out of this tournament?`;
        if (window.confirm(question)) send('leave');
    });
    get('signup_rename').addEventListener('click', () => {
        const name = window.prompt('New team name', teamName(data, data.me.team));
        if (name) send('rename', { name });
    });
    get('signup_password_change').addEventListener('click', () => {
        const password = window.prompt('Password for joining your team. Leave it empty to let anyone join.');
        if (password !== null) send('password', { password });
    });
    if (!data.past) keepUp(api, draw, () => typing || (!get('signup_form').hidden && get('signup_form').contains(document.activeElement)));
    draw(data);
}

// The dialog for adding or editing a tournament, in partials/tournament_dialog. Returns a function that opens it.
// Visitors have another "url", and can't change what staff approved.
function tournamentForm(saved, url = '/api/admin/tournaments') {
    const get = (id) => document.getElementById(id);
    const form = get('tournament_form');
    const fields = form.elements;
    const dialog = new bootstrap.Modal(get('tournament_dialog'));
    let editing = null;
    // Shows only what the chosen format needs.
    function drawFormat() {
        const { value } = fields.kind;
        const scored = ['station', 'remote'].includes(value);
        const contest = value === 'contest';
        const group = scored ? 'scores' : contest ? '' : 'matches';
        for (const element of form.querySelectorAll('[data-format]')) element.hidden = !element.dataset.format.split(' ').some((name) => name === value || name === group);
        fields.max_teams.max = scored || contest ? 500 : 64;
        if (contest) fields.tries.value ||= 1;
        for (const name of ['tries', 'scores_stop', 'vote_stop']) fields[name].required = contest;
    }
    fields.kind.addEventListener('change', drawFormat);
    get('tournament_dialog').addEventListener('shown.bs.modal', () => fields.name.focus());
    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const values = { id: editing, date_start: getDateInput(fields.date_start), scores_stop: getDateInput(fields.scores_stop), vote_stop: getDateInput(fields.vote_stop) };
        for (const name of ['name', 'game', 'description', 'kind', 'team_size', 'max_teams', 'tries', 'unit', 'voters']) values[name] = fields[name].value;
        if (fields.sponsor) values.sponsor = fields.sponsor.value;
        for (const name of ['signups_open', 'visible', 'captains_report', 'low_wins']) if (fields[name]) values[name] = fields[name].checked;
        get('tournament_save').disabled = true;
        const { reply, error } = await sendJSON(url, values);
        get('tournament_save').disabled = false;
        showMessage('tournament_form_problem', error);
        if (error) return;
        dialog.hide();
        saved(reply);
    });
    return (tournament) => {
        editing = tournament.id || null;
        form.reset();
        for (const name of ['name', 'game', 'description', 'kind', 'team_size', 'max_teams']) if (tournament[name]) fields[name].value = tournament[name];
        for (const name of ['signups_open', 'visible']) if (fields[name]) fields[name].checked = tournament[name] ?? true;
        fields.captains_report.checked = tournament.captains_report ?? !fields.visible; // off for new ones from staff
        const locked = tournament.role === 'runner' && tournament.run.approved;
        for (const name of ['name', 'game', 'description']) fields[name].readOnly = locked;
        fields.kind.disabled = Boolean(tournament.started);
        setDateInput(fields.date_start, tournament.date_start);
        const { scoring } = tournament;
        fields.tries.value = scoring?.tries || '';
        fields.unit.value = scoring?.unit === 'time' ? 'time' : 'points';
        fields.low_wins.checked = Boolean(scoring?.low_wins);
        setDateInput(fields.scores_stop, scoring?.date_stop);
        setDateInput(fields.vote_stop, scoring?.vote_stop);
        fields.voters.value = scoring?.voters || 'ticket';
        if (fields.sponsor) {
            const { sponsor_choice: choice } = tournament;
            fields.sponsor.querySelector('[data-added]')?.remove();
            // One that no longer says yes isn't in the list, but stays until staff choose another.
            if (choice && ![...fields.sponsor.options].some((option) => option.value === String(choice.id))) {
                const option = new Option(choice.shown ? choice.company : `${choice.company} (hidden, no longer Said Yes)`, choice.id);
                option.dataset.added = '';
                fields.sponsor.add(option);
            }
            fields.sponsor.value = choice?.id || '';
        }
        drawFormat();
        get('tournament_title').textContent = editing ? 'Edit Tournament' : fields.visible ? 'Add Tournament' : 'Suggest a Tournament';
        showMessage('tournament_form_problem');
        dialog.show();
    };
}

// The staff page for one tournament.
function manageTournament(data) {
    const get = (id) => document.getElementById(id);
    const { kinds } = data;
    const api = `/api/admin/tournaments/${data.id}`;
    let dragging = null; // the ID of the person being dragged
    let busy = false;
    // Whether the teams can no longer change. In a high score tournament they can until it is finished.
    const fixed = () => (data.scoring ? data.scoring.finished : data.started);

    const missing = (team) => Math.max(0, data.team_size - team.players.length);
    // Only the captain needs a ticket.
    const incomplete = (team) => missing(team) > 0 || !team.players.some((player) => player.id === team.captain_id && player.ticket);

    async function send(path, body) {
        if (busy) return;
        busy = true;
        const { reply, error } = await sendJSON(api + path, body);
        busy = false;
        showMessage('manage_problem', error);
        if (reply) draw(reply);
        else if (error) draw(data); // puts a menu back to what it was
        return !error;
    }
    const move = (user_id, team_id) => send('/move', { user_id, team_id });

    // Someone who can be dragged, or moved with the menu.
    function person(player, team) {
        const row = playerRow(player, team && player.id === team.captain_id && !data.scoring);
        row.draggable = !data.scoring; // nobody shares a team there
        row.addEventListener('dragstart', (event) => {
            dragging = player.id;
            event.dataTransfer.setData('text/plain', player.name);
            event.dataTransfer.effectAllowed = 'move';
        });
        row.addEventListener('dragend', () => { dragging = null; });
        if (player.looking) row.querySelector('span').append(' ', make('span', 'badge text-bg-info', 'Looking'));
        if (!player.ticket) row.querySelector('span').append(' ', make('span', `badge ${team && player.id === team.captain_id ? 'text-bg-danger' : 'text-bg-secondary'}`, 'No ticket'));
        const menu = make('select', 'form-select form-select-sm');
        menu.setAttribute('aria-label', `Move ${player.name}`);
        menu.append(new Option(team ? 'Move…' : 'Add to…', ''));
        if (team && player.id !== team.captain_id) menu.append(new Option('Make captain', 'captain'));
        if (!fixed()) menu.append(new Option(data.scoring ? 'Sign up' : 'A new team', 'new'));
        if (!data.started && data.team_size > 1 && !player.looking) menu.append(new Option('Looking for a team', 'looking'));
        if (team) menu.append(new Option('No team', 'none'));
        else if (player.looking) menu.append(new Option('Not looking any more', 'none'));
        const group = document.createElement('optgroup');
        group.label = 'Teams';
        group.append(...data.teams.filter((other) => other !== team).map((other) => new Option(`${other.name} (${other.players.length})`, other.id)));
        if (group.children.length && !data.scoring) menu.append(group);
        menu.addEventListener('change', () => {
            if (menu.value === 'captain') send(`/teams/${team.id}`, { captain_id: player.id });
            else if (menu.value) move(player.id, menu.value === 'none' ? null : ['new', 'looking'].includes(menu.value) ? menu.value : Number(menu.value));
        });
        row.append(menu);
        return row;
    }

    function dropZone(element, teamID) {
        element.addEventListener('dragover', (event) => {
            if (dragging === null) return;
            event.preventDefault();
            element.classList.add('over');
        });
        element.addEventListener('dragleave', (event) => { if (!element.contains(event.relatedTarget)) element.classList.remove('over'); });
        element.addEventListener('drop', (event) => {
            element.classList.remove('over');
            if (dragging === null) return;
            event.preventDefault();
            if (teamID === null && data.free.some((player) => player.id === dragging)) return; // already there, and maybe looking for a team
            move(dragging, teamID);
        });
    }

    function button(label, color, about, onClick) {
        const element = make('button', `btn btn-sm btn-outline-${color}`, label);
        element.type = 'button';
        element.setAttribute('aria-label', `${label} ${about}`);
        element.addEventListener('click', onClick);
        return element;
    }

    // Choosing a seed that is taken moves that team, and the ones after it, down by one.
    function seedMenu(team) {
        const menu = make('select', `form-select form-select-sm w-auto ${team.seeded ? 'border-primary' : ''}`);
        menu.setAttribute('aria-label', `Seed of ${team.name}`);
        menu.append(new Option('No seed', ''));
        const places = data.teams.filter((other) => other.seeded).length + (team.seeded ? 0 : 1);
        for (let place = 1; place <= places; place++) menu.append(new Option(`Seed ${place}`, place));
        menu.value = team.seeded || '';
        menu.addEventListener('change', () => send(`/teams/${team.id}/seed`, { place: Number(menu.value) || null }));
        return menu;
    }

    function teamCard(team) {
        const card = make('div', `team ${team.disabled ? 'disabled' : ''}`);
        const title = make('div', 'd-flex justify-content-between align-items-start gap-2');
        title.append(make('strong', 'team-name', team.name));
        const badges = make('div', 'd-flex flex-wrap justify-content-end gap-1');
        if (team.disabled) badges.append(make('span', 'badge text-bg-secondary', 'Disabled'));
        const extra = team.players.length > data.team_size;
        badges.append(make('span', `badge ${missing(team) ? 'text-bg-warning' : extra ? 'text-bg-info' : 'text-bg-success'}`, `${team.players.length} of ${data.team_size}`));
        if (team.seeded && data.started) badges.prepend(make('span', 'badge text-bg-primary', `Seed ${team.seeded}`));
        title.append(badges);
        const buttons = make('div', 'd-flex flex-wrap gap-2 mt-2');
        if (data.can_seed && !data.started && !team.disabled) buttons.append(seedMenu(team));
        if (!fixed()) {
            buttons.append(button(team.disabled ? 'Enable' : 'Disable', team.disabled ? 'success' : 'warning', team.name, () => send(`/teams/${team.id}`, { disabled: !team.disabled })));
        }
        buttons.append(button('Rename', 'light', team.name, () => {
            const name = window.prompt('New team name', team.name);
            if (name) send(`/teams/${team.id}`, { name });
        }));
        if (!fixed() && !data.tries?.some((row) => row.team === team.id)) {
            buttons.append(button('Delete', 'danger', team.name, () => {
                if (window.confirm(`Delete ${team.name}? Its players will be without a team.`)) send(`/teams/${team.id}/delete`);
            }));
        }
        card.append(title, ...team.players.map((player) => person(player, team)));
        if (!team.players.length) card.append(make('div', 'small text-body-secondary py-2', 'Nobody yet. Drag someone here.'));
        card.append(buttons);
        dropZone(card, team.id);
        return card;
    }

    function drawFree() {
        // Whoever runs their own tournament only sees people who are looking for a team.
        get('free_column').hidden = data.role === 'runner' && !data.free.length;
        const wanted = get('free_search').value.trim().toLowerCase();
        const shown = data.free.filter((player) => player.name.toLowerCase().includes(wanted));
        get('free_list').replaceChildren(...shown.map((player) => person(player, null)));
        get('free_none').hidden = shown.length > 0;
        get('free_none').textContent = data.free.length ? 'Nobody matches.' : 'Everyone with a ticket is on a team.';
        get('free_count').textContent = data.free.length;
    }

    function draw(next) {
        data = next;
        const taking = data.teams.filter((team) => !team.disabled);
        const lacking = taking.filter(incomplete);
        const waiting = data.run && !data.run.approved;
        get('manage_name').textContent = data.name;
        get('manage_about').textContent = [data.game, kinds[data.kind], data.team_size === 1 ? 'Solo' : `${data.team_size} per team`, formatDateTime(data.date_start),
            waiting ? 'Waiting for approval' : data.podium.length ? 'Finished' : data.started && data.scoring?.phase === 'voting' ? `Voting now, ${formatScore('votes', data.votes)} so far` : data.started && data.scoring?.phase === 'closed' ? 'Voting has closed' : data.started ? 'In progress' : data.signups_open ? 'Sign-ups open' : 'Sign-ups closed', data.visible || waiting ? '' : 'Hidden', data.sponsor ? `Sponsored by ${data.sponsor.company}` : ''].filter(Boolean).join(' · ');
        get('manage_start').hidden = data.started || waiting;
        get('manage_delete').hidden = data.role === 'runner' && data.started;
        drawCommunity();
        drawDiscord();
        get('manage_start').disabled = taking.length < 2 && !data.scoring;
        get('manage_view').href = `/tournaments/${data.id}`;
        get('manage_view').hidden = !data.visible && data.role === 'runner'; // only staff can open a hidden one
        get('manage_reset').hidden = !data.started;
        get('manage_reset').textContent = data.kind === 'contest' ? 'Stop and Delete Entries' : 'Stop and Delete Scores';
        get('manage_disable').hidden = data.started || !lacking.length;
        get('manage_new_team').hidden = fixed();
        get('manage_summary').textContent = `${taking.length} taking part${data.teams.length > taking.length ? `, ${data.teams.length - taking.length} disabled` : ''}`
            + (lacking.length && !data.started ? `. ${lacking.length} incomplete, or with a captain without a ticket` : '');
        get('seed_hint').hidden = !data.can_seed || data.started || taking.length < 3;
        get('manage_hint').hidden = !data.started || data.podium.length > 0 || data.kind === 'boiloff' || Boolean(data.scoring);
        for (const element of document.querySelectorAll('[data-reporting]')) element.hidden = (element.dataset.reporting === 'on') !== data.captains_report;
        drawReported();
        drawRoundForm();
        drawScores();
        drawMatches(get('manage_matches'), data, openScore);
        get('manage_teams').replaceChildren(...data.teams.map(teamCard));
        get('manage_teams_none').hidden = data.teams.length > 0;
        drawFree();
    }

    // The menu for where the section goes in Discord. It is filled once, when it is first needed.
    let placeMenu = null;
    function placesInDiscord() {
        if (placeMenu) return placeMenu;
        placeMenu = make('select', 'form-select form-select-sm w-auto');
        placeMenu.setAttribute('aria-label', 'Where to put the section in Discord');
        placeMenu.style.maxWidth = '16rem';
        placeMenu.hidden = true;
        fetch(`${api}/discord/places`).then((response) => (response.ok ? response.json() : null)).then((reply) => {
            if (!reply) return; // it goes where the last one went
            placeMenu.append(new Option('At the top', 'top'), ...reply.sections.map((section) => new Option(`Below ${section.name}`, section.id)), new Option('At the bottom', 'bottom'));
            placeMenu.value = reply.place;
            placeMenu.hidden = false;
        }).catch(() => {});
        return placeMenu;
    }

    // The tournament's channels in Discord.
    function drawDiscord() {
        const { discord, run } = data;
        get('discord_box').hidden = !discord || Boolean(run && !run.approved);
        if (!discord) return;
        const buttons = [];
        const link = (text, href) => {
            const anchor = make('a', 'btn btn-sm btn-outline-light', text);
            anchor.href = href;
            return anchor;
        };
        let text = '';
        if (discord.closing) {
            text = 'The channels are being removed.';
        } else if (discord.url) {
            text = data.scoring ? 'The channel has the rules and who signed up, and the winners at the end.' : 'Each match gets a voice channel for each team while it is being played. Anyone can join them.';
            if (discord.role) text += ` To reach all players who linked their account, mention @${data.name} in Discord.`;
            const open = link('Open in Discord', discord.url);
            Object.assign(open, { target: '_blank', rel: 'noopener' });
            buttons.push(open, button('Remove Channels', 'danger', 'from Discord', () => {
                if (window.confirm('Remove all of this tournament\'s channels from Discord? Their messages are lost.')) send('/discord', { action: 'close' });
            }));
        } else if (discord.can_open) {
            text = data.scoring ? 'Add a section with a text channel.' : 'Add a section with a text channel, and voice channels for each match while it is being played.';
            if (data.role !== 'runner') buttons.push(placesInDiscord());
            buttons.push(button('Create Channels', 'primary', 'in Discord', () => send('/discord', { action: 'open', place: placeMenu?.value || undefined })));
        } else {
            text = 'Link your own Discord account to add channels for this tournament.';
            buttons.push(link('Link Discord', '/profile#discord'));
        }
        get('discord_text').textContent = text;
        get('discord_buttons').replaceChildren(...buttons);
        showMessage('discord_problem', discord.problem);
    }

    // For a tournament that a visitor suggested: who runs it, and whether it is approved and official.
    function drawCommunity() {
        const { run, role } = data;
        get('community_box').hidden = !run;
        if (!run) return;
        const own = role === 'runner';
        const who = own ? 'You run it' : `${run.name} runs it`;
        const buttons = [];
        const add = (label, color, onClick) => buttons.push(button(label, color, data.name, onClick));
        const official = (action) => send('/official', { action });
        let title = 'This is an unofficial tournament.';
        let text = `${who}, not our staff.`;
        if (!run.approved) {
            title = 'Waiting for approval.';
            text = own ? 'Only you and our staff can see this until staff approve it. It will be an unofficial tournament.' : `${run.name} suggested this unofficial tournament and wants to run it. Nobody else can see it yet.`;
            if (!own) {
                add('Approve', 'success', () => send('/approve'));
                add('Decline', 'danger', async () => {
                    if (window.confirm(`Decline and delete ${data.name}? This can't be undone.`) && await sendDelete()) window.location = '/admin/tournaments';
                });
            }
        } else if (run.official) {
            title = 'This is an official tournament.';
            text = `${who}.`;
            if (role === 'admin') add('Make Unofficial', 'warning', () => official('revoke'));
        } else if (run.askedBy && !own) {
            text += ` ${run.askedBy} asked to make it official. An admin has to sign off.`;
            if (role === 'admin') add('Sign Off as Official', 'success', () => official('approve'));
            add(role === 'admin' ? 'Decline' : 'Cancel Request', 'light', () => official('cancel'));
        } else if (role === 'admin') {
            add('Make Official', 'success', () => { if (window.confirm(`Sign off on ${data.name} as an official tournament?`)) official('approve'); });
        } else if (!own) {
            add('Ask to Make Official', 'success', () => official('ask'));
        }
        get('community_title').textContent = title;
        get('community_text').textContent = text;
        get('community_buttons').replaceChildren(...buttons);
    }

    // The scores captains reported that aren't official yet. In a boiloff they are filled in on the round's form instead.
    function drawReported() {
        const matches = data.kind === 'boiloff' ? [] : data.matches.filter((match) => data.reports.some((report) => report.match === match.id));
        get('reported_box').hidden = !matches.length;
        get('reported_count').textContent = matches.length;
        get('reported_list').replaceChildren(...matches.map((match) => {
            const reports = data.reports.filter((report) => report.match === match.id);
            const [one, two] = match.teams.map((team) => teamName(data, team));
            const line = make('div', 'd-flex flex-wrap justify-content-between align-items-center gap-2 border-top py-2');
            const text = make('div', 'text-break');
            const state = reportState(data, match);
            text.append(make('strong', '', `Match ${match.number}: ${one} – ${two} `), make('span', `badge ${state.style}`, state.text));
            for (const report of reports) text.append(make('div', '', `${teamName(data, report.team)} reported ${report.scores.join('–')}`));
            if (reports.length === 1) text.append(make('div', 'small text-body-secondary', `Waiting for ${teamName(data, match.teams.find((team) => team !== reports[0].team))}`));
            const buttons = make('div', 'd-flex flex-wrap gap-2');
            for (const { scores, team } of reports) buttons.append(button(`Accept ${scores.join('–')}`, 'success', `from ${teamName(data, team)}`, () => send(`/matches/${match.id}`, { teams: match.teams, scores })));
            buttons.append(button('Enter Score', 'light', `for match ${match.number}`, () => openScore(match)));
            line.append(text, buttons);
            return line;
        }));
    }

    // ---- High scores ----

    // Whoever plays along can't enter or check their own scores.
    const isOwn = (team) => data.teams.find(({ id }) => id === team)?.players.some((player) => player.id === data.my_id) || false;
    let chosen = null; // who the score at the station is for: { team } or { user }
    const corrections = new Map(); // what was typed for scores that are waiting, by ID

    // The people who can play at the station. Those who haven't signed up yet are signed up with their first score.
    const stationPeople = () => [
        ...data.teams.filter((team) => !team.disabled && !isOwn(team.id)).map((team) => ({ name: team.name, team: team.id })),
        ...data.free.filter((player) => player.id !== data.my_id).map((player) => ({ name: player.name, user: player.id })),
    ];
    const triesText = (team) => {
        const used = team ? triesUsed(data, team) : 0;
        const best = data.ranking.find((row) => row.team === team);
        const { tries, unit } = data.scoring;
        return [tries && used >= tries ? `All ${tries} tries used` : `Try ${used + 1}${tries ? ` of ${tries}` : ''}`, best ? `best so far ${formatScore(unit, best.value)}` : ''].filter(Boolean).join(', ');
    };
    const isFull = (team) => Boolean(data.scoring.tries && team && triesUsed(data, team) >= data.scoring.tries);

    function drawStation() {
        const on = data.kind === 'station' && data.started && !data.scoring.closed;
        get('station_box').hidden = !on;
        if (!on) return;
        const person = chosen && stationPeople().find((entry) => (chosen.team ? entry.team === chosen.team : entry.user === chosen.user));
        if (!person) chosen = null;
        get('station_find').hidden = Boolean(person);
        get('station_form').hidden = !person;
        if (person) {
            get('station_name').textContent = person.name;
            get('station_state').textContent = triesText(person.team);
            get('station_value').disabled = get('station_save').disabled = isFull(person.team);
            scoreField(get('station_value'), get('station_label'), data.scoring);
            return;
        }
        const wanted = get('station_search').value.trim().toLowerCase();
        const found = wanted ? stationPeople().filter((entry) => entry.name.toLowerCase().includes(wanted)) : [];
        get('station_none').hidden = !wanted || found.length > 0;
        get('station_none').textContent = data.role === 'runner' ? "Nobody matches. People have to sign up on the tournament's page first." : 'Nobody matches. People need a ticket, or you can add a player by name below.';
        get('station_people').replaceChildren(...found.slice(0, 8).map((entry) => {
            const choice = make('button', 'btn btn-outline-light d-flex justify-content-between align-items-center gap-3 text-start');
            choice.type = 'button';
            choice.append(make('strong', 'text-break', entry.name), make('span', 'small', entry.team ? triesText(entry.team) : 'Not signed up yet'));
            choice.addEventListener('click', () => {
                chosen = entry;
                get('station_value').value = '';
                get('station_done').hidden = true;
                drawStation();
                get('station_value').focus();
            });
            return choice;
        }));
    }
    get('station_search').addEventListener('input', drawStation);
    get('station_back').addEventListener('click', () => {
        chosen = null;
        drawStation();
        get('station_search').focus();
    });
    get('station_form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const { unit } = data.scoring;
        const value = parseScore(unit, get('station_value').value);
        if (value === null) return showMessage('manage_problem', SCORE_PROBLEM[unit]);
        const { name } = chosen;
        const { team: team_id, user: user_id } = chosen;
        if (!await send('/tries', { team_id, user_id, value })) return;
        chosen = null;
        get('station_search').value = '';
        drawStation();
        showMessage('station_done', `Saved ${formatScore(unit, value)} for ${name}.`);
        get('station_search').focus();
    });

    function reject(row) {
        const reason = window.prompt(`Why is this ${data.entries ? 'entry' : 'score'} of ${teamName(data, row.team)} not accepted? They will see this.`, data.entries ? '' : "The screenshot doesn't show this score");
        if (reason) send(`/tries/${row.id}`, { action: 'reject', reason, status: row.status });
    }
    function approve(row, text) {
        const { unit } = data.scoring;
        if (unit === 'votes') return send(`/tries/${row.id}`, { action: 'approve', status: row.status });
        const value = parseScore(unit, text);
        if (value === null) return showMessage('manage_problem', SCORE_PROBLEM[unit]);
        send(`/tries/${row.id}`, { action: 'approve', value, status: row.status });
    }

    function checkCard(row) {
        const name = teamName(data, row.team);
        const card = make('div', 'team');
        card.append(shotLink(row.file, `Screenshot from ${name}`), make('div', 'fw-bold mt-2', name));
        const contest = Boolean(data.entries);
        if (contest) card.append(make('div', '', row.title || 'No title'));
        if (isOwn(row.team)) {
            card.append(make('div', '', `${contest ? '' : `${formatScore(data.scoring.unit, row.value)}. `}This is your own, so someone else has to check it.`));
            return card;
        }
        const input = make('input', 'form-control');
        Object.assign(input, { type: 'text', value: corrections.get(row.id) ?? formatScore(data.scoring.unit, row.value), maxLength: 12, autocomplete: 'off' });
        input.setAttribute('aria-label', `Score of ${name}`);
        input.addEventListener('input', () => corrections.set(row.id, input.value));
        const form = make('form', 'd-flex gap-2 mt-2');
        const yes = make('button', 'btn btn-success', 'Approve');
        yes.type = 'submit';
        const no = make('button', 'btn btn-outline-danger', 'Reject');
        no.type = 'button';
        no.addEventListener('click', () => reject(row));
        yes.disabled = data.scoring.phase === 'closed'; // nobody could vote for it any more
        if (!contest) form.append(input);
        form.append(yes, no);
        form.addEventListener('submit', (event) => { event.preventDefault(); approve(row, input.value); });
        card.append(form);
        return card;
    }

    // Ties in a contest, which rock paper scissors can settle, and what was recorded about that.
    function drawTies() {
        const { ranking = [], scoring } = data;
        const rows = [];
        if (data.entries && scoring.phase === 'closed' && !scoring.finished) {
            const names = (list) => list.map((row) => teamName(data, row.team)).reduce((text, name, i) => `${text}${i === list.length - 1 ? ' and ' : ', '}${name}`);
            for (const row of ranking.filter((entry) => entry.won)) {
                const line = make('div', 'try');
                const by = data.tries.find((entry) => entry.id === row.entry).won_by;
                line.append(make('span', 'flex-grow-1', `${teamName(data, row.team)} won rock paper scissors for place ${row.place}, recorded by ${by}.`));
                if (!ranking.some((other) => other.value === row.value && isOwn(other.team))) line.append(button('Undo', 'warning', `rock paper scissors of ${teamName(data, row.team)}`, () => {
                    if (window.confirm(`Undo this? Everyone with ${formatScore('votes', row.value)} is tied again.`)) send('/tiebreak', { entry: row.entry, undo: true });
                }));
                rows.push(line);
            }
            for (const group of Map.groupBy(ranking.filter((entry) => entry.tied && entry.place <= 3), (entry) => entry.place).values()) {
                const line = make('div', 'try');
                line.append(make('span', 'flex-grow-1 w-100', `${names(group)} are tied for place ${group[0].place}, with ${formatScore('votes', group[0].value)} each.`));
                if (group.some((entry) => isOwn(entry.team))) line.append(make('span', 'text-warning', 'You are in this tie yourself, so someone else has to record it.'));
                else for (const row of group) {
                    const name = teamName(data, row.team);
                    line.append(button(`${name} Won`, 'success', 'rock paper scissors', () => {
                        if (window.confirm(`${name} won rock paper scissors and gets place ${row.place}?`)) send('/tiebreak', { entry: row.entry, tied: group.map((entry) => entry.entry) });
                    }));
                }
                rows.push(line);
            }
        }
        get('tie_box').hidden = !rows.length;
        get('tie_list').replaceChildren(...rows);
    }

    function drawScores() {
        const { scoring, started, tries } = data;
        const waiting = scoring ? tries.filter((row) => row.status === 'waiting') : [];
        get('manage_finish').hidden = !scoring || !started || scoring.finished;
        get('manage_finish').disabled = !scoring || waiting.length > 0 || !data.ranking.length || (scoring.phase && !data.ranking[0].value);
        drawTies();
        get('manage_reopen').hidden = !scoring?.finished;
        get('check_box').hidden = !waiting.length;
        get('check_count').textContent = waiting.length;
        get('check_list').replaceChildren(...waiting.map(checkCard));
        const rest = scoring ? tries.filter((row) => row.status !== 'waiting').reverse() : [];
        get('tries_box').hidden = !rest.length;
        get('tries_count').textContent = rest.length;
        get('tries_list').replaceChildren(...rest.map((row) => {
            const name = teamName(data, row.team);
            const buttons = make('span', 'd-flex gap-2 ms-auto');
            if (!scoring.finished && !isOwn(row.team)) {
                if (data.entries) {
                    if (row.status === 'rejected' && scoring.phase !== 'closed') buttons.append(button('Approve', 'light', `the entry of ${name}`, () => approve(row)));
                } else buttons.append(button(row.status === 'rejected' ? 'Approve' : 'Correct', 'light', `the score of ${name}`, () => {
                    const text = window.prompt(`The right score of ${name}`, formatScore(scoring.unit, row.value));
                    if (text) approve(row, text);
                }));
                if (row.file && row.status !== 'rejected') buttons.append(button('Reject', 'danger', `the score of ${name}`, () => reject(row)));
                if (!row.file) buttons.append(button('Delete', 'danger', `the score of ${name}`, () => {
                    if (window.confirm(`Delete the score ${formatScore(scoring.unit, row.value)} of ${name}? They get that try back.`)) send(`/tries/${row.id}`, { action: 'delete', status: row.status });
                }));
            }
            return tryRow(data, row, name, [buttons]);
        }));
        if (scoring) drawStation();
        else get('station_box').hidden = true;
    }
    get('manage_finish').addEventListener('click', () => {
        const [first] = data.ranking;
        if (data.ranking.some((row) => row.tied && row.place <= 3)) {
            if (window.confirm(`Finish the tournament? There is still a tie for ${first.tied ? 'first place' : 'a place in the top three'}, so they share it.`)) send('/finish', { finished: true });
            return;
        }
        if (window.confirm(`Finish the tournament? ${teamName(data, first.team)} wins with ${formatScore(data.scoring.unit, first.value)}.${data.entries ? '' : ' No more scores can be added.'}`)) send('/finish', { finished: true });
    });
    get('manage_reopen').addEventListener('click', () => {
        if (window.confirm('Reopen the tournament? The winners are no longer final, and people can sign up again.')) send('/finish', { finished: false });
    });

    // Boiloff: the scores of the last round, and who goes through.
    const roundForm = get('round_form');
    let typed = ''; // the round and teams the form was made for, once something in it has changed
    const roundKey = () => `${data.rounds.length}: ${data.rounds.at(-1)?.map((entry) => entry.team).join()}`;
    const checked = () => [...roundForm.querySelectorAll('input[type="checkbox"]:checked')].map((box) => Number(box.value));
    function updateRoundButton() {
        const through = checked();
        const button = get('round_next');
        button.disabled = !through.length;
        button.textContent = through.length === 1 ? `${teamName(data, through[0])} Wins` : `Start Round ${data.rounds.length + 1}${through.length ? ` with ${through.length}` : ''}`;
    }
    function drawRoundForm() {
        const on = data.kind === 'boiloff' && data.started;
        const finished = data.podium.length > 0;
        get('round_box').hidden = !on;
        if (!on) { typed = ''; return; }
        get('round_undo').hidden = data.rounds.length < 2;
        roundForm.hidden = finished;
        if (finished) { typed = ''; return; }
        if (typed === roundKey()) return; // don't throw away what is being typed
        typed = '';
        get('round_title').textContent = `Round ${data.rounds.length}`;
        const round = data.rounds.at(-1);
        get('round_teams').replaceChildren(...round.map(({ team, score }) => {
            const name = teamName(data, team);
            const row = make('tr');
            const number = make('input', 'form-control form-control-sm');
            const reported = data.reports.find((report) => report.team === team);
            Object.assign(number, { type: 'number', step: 1, value: score ?? reported?.scores[0] ?? '' });
            number.dataset.team = team;
            number.setAttribute('aria-label', `Score of ${name}`);
            const through = make('input', 'form-check-input');
            Object.assign(through, { type: 'checkbox', value: team });
            through.setAttribute('aria-label', `${name} goes through`);
            const cells = [make('td', 'fw-semibold text-break', name), make('td'), make('td', 'text-center')];
            if (reported) cells[0].append(' ', make('span', 'badge text-bg-warning', 'Reported by captain'));
            cells[1].append(number);
            cells[2].append(through);
            row.append(...cells);
            return row;
        }));
        get('round_top').max = round.length;
        get('round_top').value = Math.max(1, Math.floor(round.length / 2));
        updateRoundButton();
    }
    async function saveRound(through) {
        const scores = {};
        for (const input of roundForm.querySelectorAll('input[data-team]')) scores[input.dataset.team] = input.value === '' ? null : Number(input.value);
        const before = typed;
        typed = '';
        if (!await send('/round', { round: data.rounds.length, scores, through })) typed = before || roundKey();
    }
    roundForm.addEventListener('input', () => { typed = roundKey(); updateRoundButton(); });
    roundForm.addEventListener('submit', (event) => { event.preventDefault(); saveRound(); });
    get('round_pick').addEventListener('click', () => {
        const inputs = [...roundForm.querySelectorAll('input[data-team]')].filter((input) => input.value !== '').sort((a, b) => b.value - a.value);
        const best = new Set(inputs.slice(0, Number(get('round_top').value)).map((input) => input.dataset.team));
        for (const box of roundForm.querySelectorAll('input[type="checkbox"]')) box.checked = best.has(box.value);
        typed = roundKey();
        updateRoundButton();
    });
    get('round_next').addEventListener('click', () => {
        const through = checked();
        const question = through.length === 1 ? `${teamName(data, through[0])} wins the tournament?` : `Start round ${data.rounds.length + 1} with ${through.length} teams? The others are out.`;
        if (window.confirm(question)) saveRound(through);
    });
    get('round_undo').addEventListener('click', () => {
        if (window.confirm(`Go back to round ${data.rounds.length - 1}? Its scores are kept.`)) { typed = ''; send('/round/undo', { round: data.rounds.length }); }
    });

    // Scores
    const scoreForm = get('score_form');
    const scoreDialog = new bootstrap.Modal(get('score_dialog'));
    let match = null;
    function openScore(chosen) {
        match = chosen;
        get('score_title').textContent = `Match ${match.number}`;
        match.teams.forEach((team, i) => {
            get(`score_team${i + 1}`).textContent = teamName(data, team);
            scoreForm.elements[`score${i + 1}`].value = match.scores ? match.scores[i] : '';
        });
        get('score_clear').hidden = !match.scores;
        showMessage('score_problem');
        scoreDialog.show();
    }
    async function saveScore(scores) {
        const { reply, error } = await sendJSON(`${api}/matches/${match.id}`, { teams: match.teams, scores });
        showMessage('score_problem', error);
        if (error) return;
        scoreDialog.hide();
        draw(reply);
    }
    scoreForm.addEventListener('submit', (event) => {
        event.preventDefault();
        saveScore([Number(scoreForm.elements.score1.value), Number(scoreForm.elements.score2.value)]);
    });
    get('score_clear').addEventListener('click', () => saveScore(null));
    get('score_dialog').addEventListener('shown.bs.modal', () => scoreForm.elements.score1.focus());

    async function sendDelete() {
        const { error } = await sendJSON(`${api}/delete`);
        showMessage('manage_problem', error);
        return !error;
    }
    const openForm = tournamentForm(draw, data.role === 'runner' ? '/api/tournaments' : undefined);
    get('manage_edit').addEventListener('click', () => openForm(data));
    get('manage_delete').addEventListener('click', async () => {
        if (!window.confirm(`Delete ${data.name}, with all its teams and scores? This can't be undone.`)) return;
        if (await sendDelete()) window.location = data.role === 'runner' ? '/tournaments' : '/admin/tournaments';
    });
    get('manage_start').addEventListener('click', () => {
        if (data.scoring) {
            if (window.confirm(`Start taking ${data.kind === 'contest' ? 'entries' : 'scores'}? People can still sign up.`)) send('/start');
            return;
        }
        const taking = data.teams.filter((team) => !team.disabled);
        const lacking = taking.filter(incomplete);
        const warning = lacking.length ? `\n\nThese teams are incomplete or have a captain without a ticket, and will still play:\n${lacking.map((team) => team.name).join('\n')}\n\nCancel to disable them first.` : '';
        const seeded = taking.filter((team) => team.seeded).length;
        const draw = !seeded ? ' in a random draw' : seeded < taking.length ? `, ${seeded} of them seeded and the rest in a random draw` : ', all of them seeded';
        if (window.confirm(`Start with ${taking.length} teams${draw}? Sign-ups end.${warning}`)) send('/start');
    });
    get('manage_reset').addEventListener('click', () => {
        if (window.confirm(`Stop this tournament, as if it never started? ${data.kind === 'contest' ? 'All entries, screenshots and votes are deleted for good.' : data.scoring ? 'All scores and screenshots are deleted for good.' : 'All scores are deleted for good, and the teams are drawn again at the next start.'} Everyone stays signed up.`)) send('/reset');
    });
    get('manage_disable').addEventListener('click', () => send('/disable-incomplete'));
    get('manage_new_team').addEventListener('submit', async (event) => {
        event.preventDefault();
        if (await send('/teams', { name: get('new_team_name').value })) get('new_team_name').value = '';
    });
    get('free_search').addEventListener('input', drawFree);
    dropZone(get('free_box'), null);
    keepUp(api, draw, () => busy || typed || dragging !== null || document.querySelector('.modal.show') || document.activeElement?.matches('select, input'), 20);
    draw(data);
}
