// Everything the site knows about someone, for the download on their profile. It never has private things about others in it,
// such as names of teammates or staff, and no passwords.
const fs = require('node:fs');
const path = require('node:path');
const { QueryTypes } = require('sequelize');
const db = require('../routes/database');
const { SCORED, KINDS } = require('./bracket');
const { computersOf } = require('./computers');
const { groupBy, isOver } = require('./events');
const { isHidden } = require('./gallery');
const { formatCents } = require('./pricing');
const { tournamentsOf } = require('./tournaments');
const { zip } = require('./zip');

// Every table that says something about people. A test fails when a new one isn't in here, so that it isn't forgotten.
const TABLES = {
    included: ['User', 'SteamBan', 'GatheringAdmin', 'GatheringStaff', 'GatheringTicket', 'GivenTicket', 'StoreOrderDoor', 'GatheringNews', 'PolicyAgreement', 'Waiver', 'WaiverPhoto', 'OwnedGame', 'SteamLibrary',
        'ScheduleItem', 'CaffeineEntry', 'CommunityTournament', 'TournamentPlayer', 'TournamentTeam', 'TournamentLooking', 'TournamentTry', 'TournamentReport', 'TournamentVote', 'GalleryPhoto', 'Computer', 'ComputerBrought',
        'DiscordLink', 'DiscordRoleMember', 'DiscordAnnouncer', 'DiscordAnnouncement', 'DiscordScheduled', 'SeatingSeatUsers', 'StoreOrder', 'StoreRefund',
        'Policy', 'PolicyWitness', 'WaiverFile', 'TournamentResult', 'SponsorsNotes', 'SponsorsStatus', 'DataDownload', 'DeletionRequest'],
    // Where the bot moved someone to, which is only there while a match is being played. Companies: who asks them is in SponsorsStatus.
    // And people who were deleted, because they can't log in any more.
    leftOut: ['DiscordMove', 'Sponsors', 'DeletedUser'],
};

const money = (dollars) => (dollars == null ? null : `$${formatCents(Math.round(dollars * 100))}`);
const yes = (value) => (value ? 'Yes' : 'No');

// Returns { name, sections, pictures }. A section is { title, note, rows }, where each row has the same names as the columns people
// see. Dates are Date objects, and a picture is { picture: its name in the download }.
async function collect(user) {
    const user_id = user.id;
    const where = { user_id };
    const order = [['id', 'ASC']];
    const sections = [];
    const pictures = []; // { name, file }
    const add = (title, rows, note) => { if (rows.length) sections.push({ title, note, rows }); };
    const picture = (group, file) => {
        const name = `pictures/${group}-${pictures.length + 1}.jpg`;
        if (!fs.existsSync(file)) return 'This picture is missing';
        pictures.push({ name, file });
        return { picture: name };
    };

    const events = new Map((await db.Gathering.findAll()).map((event) => [event.id, event]));
    // A hidden event that isn't over is still being planned, so don't give it away.
    const eventName = (id) => {
        const event = events.get(id);
        return !event ? 'An event that was deleted' : event.visible || isOver(event) ? event.name : 'An event that is not announced yet';
    };

    // Sites that were made long ago still have email addresses from then.
    const columns = await db.sequelize.query('PRAGMA table_info(users)', { type: QueryTypes.SELECT });
    const email = columns.some((column) => column.name === 'email')
        ? (await db.sequelize.query('SELECT email FROM users WHERE id = ?', { replacements: [user_id], type: QueryTypes.SELECT }))[0]?.email : null;
    add('Account', [{ 'Name on Steam': user.name, 'Steam ID': user.steamID, 'Picture on Steam': user.steamAvatar, ...email && { Email: email }, 'Number on this site': user_id, 'First login': user.createdAt, 'Last changed': user.updatedAt }]);
    add('Bans', (await db.SteamBan.findAll({ where: { steam_id: user.steamID || '' } })).map((ban) => ({ Reason: ban.reason, Since: ban.createdAt })));
    const linked = await db.DiscordLink.findOne({ where });
    if (linked) {
        const roles = await db.DiscordRoleMember.count({ where: { discord_id: linked.discord_id } });
        add('Discord', [{ Name: linked.name, 'Discord ID': linked.discord_id, 'The bot may move you': yes(linked.may_move), 'Roles for tournaments': roles, Linked: linked.createdAt }]);
    }
    const helped = [];
    for (const [role, model] of [['Admin', db.GatheringAdmin], ['Staff', db.GatheringStaff]]) for (const row of await model.findAll({ where, order })) helped.push({ Role: role, Event: eventName(row.gathering_id), Since: row.createdAt });
    if (user.superAdmin) helped.push({ Role: 'Super Admin', Event: 'All events', Since: null });
    for (const row of await db.DiscordAnnouncer.findAll({ where })) helped.push({ Role: 'May write announcements', Event: 'All events', Since: row.createdAt });
    add('Roles', helped);

    // ---- Tickets and orders ----
    const items = new Map((await db.StoreItem.findAll({ attributes: ['id', 'name'] })).map((item) => [item.id, item.name]));
    const addons = new Map((await db.StoreItemAddon.findAll({ attributes: ['id', 'name'] })).map((addon) => [addon.id, addon.name]));
    const itemName = (id) => items.get(id) || 'An item that is no longer listed';
    add('Tickets', (await db.GatheringTicket.findAll({ where, order })).map((ticket) => ({ Event: eventName(ticket.gathering_id), Ticket: itemName(ticket.item_id), 'Ticket number': ticket.ticket_uuid, 'Checked in': yes(ticket.checked_in), Received: ticket.createdAt })));
    const seats = await db.SeatingSeatUsers.findAll({ where: { user_id: String(user_id) }, order });
    const rooms = new Map((await db.SeatingRoom.findAll({ where: { id: seats.map((seat) => seat.room_id) } })).map((room) => [room.id, room.name]));
    add('Seats', seats.map((seat) => ({ Event: eventName(seat.gathering_id), Room: rooms.get(seat.room_id) || 'A room that was deleted', Seat: `${seat.x} x ${seat.y}`, 'Name shown there': seat.user_handle, Chosen: seat.createdAt })));

    const orders = await db.StoreOrder.findAll({ where, order });
    const inOrders = { order_id: orders.map((entry) => entry.id) };
    const lines = groupBy(await db.StoreOrderDetailLine.findAll({ where: inOrders, order }), 'order_id');
    const lineText = ({ item_id, quantity, options }) => {
        const extras = Object.entries(JSON.parse(options || '{}')).filter(([, number]) => number).map(([id, number]) => `${number} × ${addons.get(Number(id)) || 'an extra that is no longer listed'}`);
        return `${quantity} × ${itemName(item_id)}${extras.length ? ` (with ${extras.join(', ')})` : ''}`;
    };
    const unpaid = new Set((await db.StoreOrderDoor.findAll({ where: { ...inOrders, paid_at: null } })).map((row) => row.order_id));
    add('Orders', orders.map((entry) => ({
        Order: entry.id, Event: eventName(entry.gathering_id), Items: (lines.get(entry.id) || []).map(lineText).join(', '), Paid: yes(entry.paid && !unpaid.has(entry.id)), Total: money(entry.total), Date: entry.paid_date || entry.createdAt,
        'Paid with': entry.payment_type, 'PayPal order': entry.api_token, 'First name': entry.payer_first_name, 'Last name': entry.payer_last_name, Email: entry.payer_email,
        Address: [entry.payer_address, entry.payer_city, entry.payer_state, entry.payer_zip, entry.payer_country].filter(Boolean).join(', ') || null, 'Internet address': entry.payer_ip,
    })), 'The name, email and address are what PayPal told us when you paid.');
    add('Refunds', (await db.StoreRefund.findAll({ where: inOrders, order })).map((refund) => ({ Order: refund.order_id, Amount: money(refund.cents / 100), State: refund.status, 'PayPal refund': refund.paypal_id.startsWith('door-') ? null : refund.paypal_id, Date: refund.refund_date || refund.createdAt })));

    // ---- Policy and waiver ----
    const agreed = await db.PolicyAgreement.findAll({ where, order });
    const policies = new Map((await db.Policy.findAll({ where: { id: agreed.map((row) => row.policy_id) } })).map((policy) => [policy.id, policy]));
    const spoken = new Set((await db.PolicyWitness.findAll({ where: { agreement_id: agreed.map((row) => row.id) } })).map((row) => row.agreement_id));
    add('Policies you agreed to', agreed.map((row) => {
        const policy = policies.get(row.policy_id);
        return { Event: eventName(policy?.gathering_id), 'Version of': policy?.createdAt, How: spoken.has(row.id) ? 'Out loud at check-in' : 'On the site', Date: row.createdAt, 'What it said': policy?.text };
    }));
    add('Waivers', (await db.Waiver.findAll({ where, order })).map((waiver) => ({ Event: eventName(waiver.gathering_id), 'Under 18': yes(waiver.under_18), Received: waiver.received_at, Saved: waiver.createdAt })));
    add('Photos of signed waivers', (await db.WaiverPhoto.findAll({ where, order })).map((photo) => ({ Event: eventName(photo.gathering_id), Photo: picture('waiver', path.resolve('waivers', 'signed', `${photo.file}.jpg`)), Taken: photo.createdAt })));

    // ---- Tournaments ----
    const [players, looking, runs, votes, reports] = await Promise.all([db.TournamentPlayer, db.TournamentLooking, db.CommunityTournament, db.TournamentVote, null].map((model) => (model ? model.findAll({ where, order }) : db.TournamentReport.findAll({ where: { entered_by: user_id }, order }))));
    const teams = new Map((await db.TournamentTeam.findAll({ where: { id: players.map((player) => player.team_id) } })).map((team) => [team.id, team]));
    const tournaments = new Map((await db.Tournament.findAll({ where: { id: [...players, ...looking, ...runs, ...votes, ...reports].map((row) => row.tournament_id) } })).map((row) => [row.id, row]));
    const mine = new Set(runs.map((run) => run.tournament_id));
    const tournamentName = (id) => (!tournaments.has(id) ? 'A tournament that was deleted' : tournaments.get(id).visible || mine.has(id) ? tournaments.get(id).name : 'A hidden tournament');
    const tournamentEvent = (id) => eventName(tournaments.get(id)?.gathering_id);
    const results = new Map((await tournamentsOf(user_id, [...events.keys()])).map((entry) => [entry.id, entry.result.text]));
    add('Tournaments', players.map(({ tournament_id: id, team_id, createdAt }) => {
        const team = teams.get(team_id);
        return { Event: tournamentEvent(id), Tournament: tournamentName(id), Format: KINDS[tournaments.get(id)?.kind], Team: team?.name, Captain: yes(team?.captain_id === user_id), Result: results.get(id), 'Signed up': createdAt };
    }), 'Who else was on a team is their information, so it is not in here.');
    add('Looking for a team', looking.map((row) => ({ Event: tournamentEvent(row.tournament_id), Tournament: tournamentName(row.tournament_id), Since: row.createdAt })));
    add('Tournaments you suggested', runs.map((run) => ({ Event: eventName(run.gathering_id), Tournament: tournamentName(run.tournament_id), Game: tournaments.get(run.tournament_id)?.game, Details: tournaments.get(run.tournament_id)?.description, Approved: yes(run.approved), Official: yes(run.official), Date: run.createdAt })));
    const solo = [...teams.values()].filter((team) => SCORED.includes(tournaments.get(team.tournament_id)?.kind)).map((team) => team.id);
    const tries = await db.TournamentTry.findAll({ where: { team_id: solo }, order });
    const units = new Map((await db.TournamentScoring.findAll({ where: { tournament_id: tries.map((row) => row.tournament_id) } })).map((row) => [row.tournament_id, row.unit]));
    add('Scores and contest entries', tries.map((row) => ({
        Tournament: tournamentName(row.tournament_id), Score: tournaments.get(row.tournament_id).kind === 'contest' ? null : units.get(row.tournament_id) === 'time' ? `${row.value / 1000} seconds` : `${row.value} points`,
        Title: row.title, State: { waiting: 'Waiting', counted: 'Approved', rejected: 'Rejected' }[row.status], Reason: row.reason, Screenshot: row.file && picture('screenshot', path.resolve('gallery', 'screenshots', `${row.file}.jpg`)), Date: row.createdAt,
    })));
    add('Match scores you reported', reports.map((row) => ({ Tournament: tournamentName(row.tournament_id), 'Match or round': row.match, Score: [row.score1, row.score2].filter((score) => score !== null).join(' - '), Date: row.createdAt })));
    const entries = new Map((await db.TournamentTry.findAll({ where: { id: votes.map((vote) => vote.try_id) } })).map((row) => [row.id, row.title]));
    add('Your votes', votes.map((vote) => ({ Tournament: tournamentName(vote.tournament_id), Entry: entries.get(vote.try_id) || 'No title', Date: vote.createdAt })));

    // ---- What they added ----
    const { computers, brought } = await computersOf(user_id);
    const computerRow = ({ specs, photos }) => {
        const { name, cpu, gpu, memory, storage, motherboard, case: box, monitor, peripherals, from, to, story } = specs;
        return { Name: name, Processor: cpu, 'Graphics card': gpu, Memory: memory, Storage: storage, Motherboard: motherboard, Case: box, Monitor: monitor, Peripherals: peripherals, From: from, To: to, Story: story, Pictures: photos.map(({ file }) => picture('computer', path.resolve('gallery', 'computers', `${file}.jpg`))) };
    };
    add('Computers', computers.map((computer) => ({ ...computerRow(computer), 'Others can see it': yes(computer.shared), Retired: yes(computer.retired), 'Hidden by staff': yes(computer.hidden) })));
    const names = new Map(computers.map((computer) => [computer.id, computer.specs.name]));
    add('Computers you brought', Object.entries(brought).flatMap(([id, list]) => list.map((row) => ({ Event: eventName(Number(id)), ...row.specs ? computerRow(row) : { Name: names.get(row.computer_id) || 'A computer that was deleted' } }))), 'How each one was at the end of the event.');
    add('Gallery pictures', (await db.GalleryPhoto.findAll({ where, order })).map((photo) => ({ Event: eventName(photo.gathering_id), Picture: picture('gallery', path.resolve('gallery', `${photo.file}.jpg`)), State: photo.approved ? 'Everyone can see it' : isHidden(photo) ? 'Hidden by staff' : 'Waiting for approval', Added: photo.createdAt })));
    add('Caffeine log', (await db.CaffeineEntry.findAll({ where, order })).map((entry) => ({ Event: eventName(entry.gathering_id), Drink: entry.name, Number: entry.quantity, 'Ounces each': entry.oz, 'Caffeine (mg)': entry.mg, Date: entry.createdAt })));
    add('Schedule items you added', (await db.ScheduleItem.findAll({ where: { created_by: user_id }, order })).map((item) => ({ Event: eventName(item.gathering_id), Title: item.title, Description: item.description, Place: item.location, Starts: item.date_start, Approved: yes(item.approved), Added: item.createdAt })));

    // ---- Steam ----
    const library = await db.SteamLibrary.findOne({ where });
    if (library) add('Steam library', [{ 'Your games are public on Steam': yes(library.shared), 'Last checked': library.checked_at }]);
    const owned = await db.OwnedGame.findAll({ where });
    const games = new Map((await db.SteamGame.findAll({ where: { id: owned.map((row) => row.game_id) } })).map((game) => [game.id, game.name]));
    add('Games on Steam', owned.map((row) => ({ Game: games.get(row.game_id) || `Game ${row.game_id}`, 'Played in the two weeks before we asked': yes(row.recent) })).sort((a, b) => a.Game.localeCompare(b.Game)), 'For the totals on Popular Games. Nobody can see there who owns what.');

    // ---- Work for the site ----
    const title = (card) => { try { return JSON.parse(card).title; } catch { return null; } };
    add('Announcements you wrote', [
        ...(await db.DiscordAnnouncement.findAll({ where, order })).map((row) => ({ Title: title(row.card), Channel: row.channel_name, State: 'Sent', Date: row.createdAt })),
        ...(await db.DiscordScheduled.findAll({ where, order })).map((row) => ({ Title: title(row.card), Channel: row.channel_name, State: 'Scheduled', Date: row.send_at })),
    ]);
    add('News you wrote', (await db.GatheringNews.findAll({ where: { created_by: user_id }, order })).map((row) => ({ Event: eventName(row.gathering_id), Title: row.title, Date: row.createdAt })));
    const work = [];
    for (const [text, model, column] of [
        ['Match scores entered', db.TournamentResult, 'entered_by'], ['Tries entered', db.TournamentTry, 'entered_by'], ['Screenshots checked', db.TournamentTry, 'checked_by'], ['Rock paper scissors results recorded', db.TournamentTry, 'won_by'], ['Gallery pictures checked', db.GalleryPhoto, 'approved_by'],
        ['Tournaments proposed as official', db.CommunityTournament, 'asked_by'], ['Signed waivers received', db.Waiver, 'received_by'], ['Photos of waivers taken', db.WaiverPhoto, 'created_by'], ['Waiver files uploaded', db.WaiverFile, 'created_by'], ['Policy versions written', db.Policy, 'created_by'], ['Spoken agreements written down', db.PolicyWitness, 'staff_id'],
        ['Refunds made', db.StoreRefund, 'refunded_by'], ['Tickets given', db.GivenTicket, 'given_by'], ['Payments taken at the door', db.StoreOrderDoor, 'received_by'], ['Bans made', db.SteamBan, 'banned_by'], ['Deletion requests decided', db.DeletionRequest, 'decided_by'], ['Admins added', db.GatheringAdmin, 'added_by_user'], ['Staff added', db.GatheringStaff, 'added_by_user'], ['Access to announcements given', db.DiscordAnnouncer, 'added_by'], ['Sponsors asked', db.SponsorsStatus, 'assigned_to'], ['Notes about sponsors', db.SponsorsNotes, 'created_by'],
    ]) {
        const number = await model.count({ where: { [column]: user_id } });
        if (number) work.push({ What: text, Number: number });
    }
    add('What you did for the site', work, 'The site remembers who did these. They are about other people, so only the numbers are here.');
    add('Downloads of your information', (await db.DataDownload.findAll({ where, order })).map((row) => ({ Date: row.createdAt })));
    add('Requests to delete your information', (await db.DeletionRequest.findAll({ where, order })).map((row) => ({ Asked: row.createdAt, State: { waiting: 'Waiting', cancelled: 'Cancelled by you', refused: 'Refused' }[row.state], Reason: row.reason, Decided: row.decided_at })));
    return { name: user.name, sections, pictures };
}

const ELSEWHERE = [
    'Backups of the site can have older versions of this information.',
    'The log of the server can have your Steam name, and the number of your account in it.',
    'While you are logged in, the site keeps your Steam name, picture and shopping cart with your login.',
    'Steam, PayPal and Discord have their own information about you. Ask them for that. This includes messages and pictures you posted in our Discord server.',
    'Sheets of paper, such as the signed waiver itself, are not in this file.',
];

const escape = (value) => String(value).replace(/[&<>"']/g, (sign) => `&#${sign.charCodeAt(0)};`);
function showValue(value) {
    if (value === null || value === undefined || value === '') return '';
    if (value instanceof Date) return `<time datetime="${value.toISOString()}">${value.toISOString().slice(0, 16).replace('T', ' ')} UTC</time>`;
    if (Array.isArray(value)) return value.map(showValue).join(' ');
    if (value.picture) return `<a href="${escape(value.picture)}"><img src="${escape(value.picture)}" alt="" loading="lazy"></a>`;
    return escape(value);
}

// The page to read it all. It works by itself, without the site.
function showPage({ name, sections }, site, now) {
    // Leaves out columns that are empty for everything. A single row reads better from top to bottom.
    const table = (rows) => {
        const filled = Object.keys(Object.assign({}, ...rows)).filter((key) => rows.some((row) => showValue(row[key])));
        if (rows.length === 1) return `<table class="one">${filled.map((key) => `<tr><th scope="row">${escape(key)}</th><td>${showValue(rows[0][key])}</td></tr>`).join('')}</table>`;
        return `<table><thead><tr>${filled.map((key) => `<th scope="col">${escape(key)}</th>`).join('')}</tr></thead><tbody>${rows.map((row) => `<tr>${filled.map((key) => `<td>${showValue(row[key])}</td>`).join('')}</tr>`).join('\n')}</tbody></table>`;
    };
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Information about ${escape(name)}</title>
<style>
body { margin: 0 auto; padding: 1.5rem; max-width: 70rem; font: 16px/1.5 system-ui, sans-serif; color: #212529; background: #fff; }
h1, h2 { line-height: 1.2; overflow-wrap: anywhere; } h2 { margin: 2.5rem 0 .5rem; }
.wide { overflow-x: auto; } table { border-collapse: collapse; font-size: .95rem; }
th, td { padding: .4rem .7rem; border: 1px solid #ced4da; text-align: left; vertical-align: top; white-space: pre-line; } td { min-width: 5rem; max-width: 40rem; overflow-wrap: break-word; }
th { background: #f1f3f5; } img { max-width: 12rem; max-height: 9rem; } nav a { margin-right: 1rem; white-space: nowrap; } .note { color: #6c757d; }
@media (prefers-color-scheme: dark) { body { color: #dee2e6; background: #212529; } th, td { border-color: #495057; } th { background: #2b3035; } a { color: #6ea8fe; } .note { color: #adb5bd; } }
</style>
</head>
<body>
<h1>Information about ${escape(name)}</h1>
<p>This is what ${escape(site)} had about you on ${showValue(now)}. The file <a href="data.json">data.json</a> has the same, for use in other programs. Keep this private, because it can have your address and orders in it.</p>
<nav>${sections.map(({ title }, i) => `<a href="#part${i}">${escape(title)}</a> `).join('')}</nav>
${sections.map(({ title, note, rows }, i) => `<h2 id="part${i}">${escape(title)}</h2>\n${note ? `<p class="note">${escape(note)}</p>\n` : ''}<div class="wide">${table(rows)}</div>`).join('\n')}
<h2>What is not in here</h2>
<ul>${ELSEWHERE.map((text) => `<li>${escape(text)}</li>`).join('')}</ul>
<script>for (const time of document.querySelectorAll('time')) time.textContent = new Date(time.dateTime).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });</script>
</body>
</html>
`;
}

// The download as a stream of pieces. "data" comes from collect, so that problems show up before anything is sent.
function makeDownload(data, site, now = new Date()) {
    async function* entries() {
        const file = { site, made: now, about: Object.fromEntries(data.sections.map(({ title, rows }) => [title, rows])), notInHere: ELSEWHERE };
        yield { name: 'index.html', contents: Buffer.from(showPage(data, site, now)) };
        yield { name: 'data.json', contents: Buffer.from(JSON.stringify(file, null, 2)) };
        for (const { name, file: from } of data.pictures) {
            // Someone can delete a picture in the meantime.
            const contents = await fs.promises.readFile(from).catch((error) => { if (error.code === 'ENOENT') return null; throw error; });
            if (contents) yield { name, contents, packed: true };
        }
    }
    return zip(entries(), now);
}

module.exports = { TABLES, collect, showPage, makeDownload };
