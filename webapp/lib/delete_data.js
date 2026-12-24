// Deletes what the site knows about someone, after they asked for it and a super admin approved it.
//
// Their row in the users table stays, without anything that says who it was, so that past seats, tournaments and orders still
// add up. Nobody can log in to it. When the same person comes back, they get a new account.
const fs = require('node:fs');
const path = require('node:path');
const { Op, QueryTypes } = require('sequelize');
const db = require('../routes/database');
const { isOver } = require('./events');
const { root, writeJSON } = require('./restore');
const { refuse, inTurn } = require('./signup');

const NOBODY = 'Deleted user';
const DAY = 24 * 3600000;
const DAYS = 30; // to answer a request
const LIST = path.join(root, 'deletions.json');

// What happens with every table that says something about people. A test fails when a new one isn't in here.
const TABLES = {
    removed: ['GatheringAdmin', 'GatheringStaff', 'OwnedGame', 'SteamLibrary', 'CaffeineEntry', 'TournamentLooking', 'GalleryPhoto', 'Computer', 'ComputerBrought',
        'DiscordLink', 'DiscordRoleMember', 'DiscordMove', 'DiscordAnnouncer', 'DataDownload'],
    changed: ['User', 'SeatingSeatUsers', 'StoreOrder', 'TournamentTeam', 'TournamentTry', 'ScheduleItem', 'Sponsors'],
    // These only have the number of the account in them, except for bans.
    kept: ['SteamBan', 'GatheringTicket', 'GivenTicket', 'StoreOrderDoor', 'GatheringNews', 'Policy', 'PolicyAgreement', 'PolicyWitness', 'Waiver', 'WaiverFile', 'WaiverPhoto', 'CommunityTournament', 'TournamentPlayer', 'TournamentVote', 'TournamentReport', 'TournamentResult',
        'DiscordAnnouncement', 'DiscordScheduled', 'StoreRefund', 'SponsorsStatus', 'SponsorsNotes', 'DeletionRequest', 'DeletedUser'],
};
const PAYER = ['payer_first_name', 'payer_last_name', 'payer_email', 'payer_address', 'payer_city', 'payer_state', 'payer_zip', 'payer_country', 'payer_ip'];

const count = (number, one, many = `${one}s`) => `${number} ${number === 1 ? one : many}`;
// Several of those, without the ones there are none of.
const both = (...parts) => new Intl.ListFormat('en').format(parts.filter(([number]) => number).map((part) => count(...part)));

// Leaves deleted people out of a list to choose from: User.findAll({ where: await notDeleted() }).
async function notDeleted() {
    return { id: { [Op.notIn]: (await db.DeletedUser.findAll({ attributes: ['user_id'] })).map((row) => row.user_id) } };
}

// The names that were kept with waivers and agreements, as a Map of user ID to name. Only for super admins to see.
async function keptNames(user_ids) {
    const rows = await db.DeletedUser.findAll({ where: { user_id: user_ids, name: { [Op.ne]: null } } });
    return new Map(rows.map((row) => [row.user_id, `${row.name} (deleted)`]));
}

// What has to be settled first, as sentences for the person who asked. Empty when nothing is in the way.
async function blockers(user) {
    const user_id = user.id;
    const where = { user_id };
    const problems = [];
    const events = (await db.Gathering.findAll()).filter((event) => !isOver(event));
    const secret = new Set(events.filter((event) => !event.visible).map((event) => event.id)); // still being planned, so don't give it away
    const ahead = new Map(events.map((event) => [event.id, secret.has(event.id) ? 'an event that is not announced yet' : event.name]));
    const here = [...ahead.keys()];
    for (const id of new Set((await db.GatheringTicket.findAll({ where: { ...where, gathering_id: here } })).map((ticket) => ticket.gathering_id))) {
        problems.push(`There is a ticket for ${ahead.get(id)}. Transfer it, ask an admin to cancel it, or wait until the event is over.`);
    }
    const coming = await db.Tournament.findAll({ where: { gathering_id: here } });
    const among = { ...where, tournament_id: coming.map((tournament) => tournament.id) };
    const [plays, runs] = await Promise.all([db.TournamentPlayer, db.CommunityTournament].map(async (model) => new Set((await model.findAll({ where: among })).map((row) => row.tournament_id))));
    const nameOf = (tournament) => (!secret.has(tournament.gathering_id) && (tournament.visible || runs.has(tournament.id)) ? tournament.name : 'a hidden tournament');
    for (const tournament of coming) {
        if (plays.has(tournament.id)) problems.push(`There is a sign-up for ${nameOf(tournament)}. Leave that tournament, or wait until the event is over.`);
        if (runs.has(tournament.id)) problems.push(`The tournament ${nameOf(tournament)} was suggested by this person. Delete it, or wait until the event is over.`);
    }
    const orders = (await db.StoreOrder.findAll({ attributes: ['id'], where })).map((order) => order.id);
    if (await db.StoreRefund.count({ where: { order_id: orders, status: 'pending' } })) problems.push('PayPal is still busy with a refund. Wait until it is done.');
    if (user.superAdmin && !await db.User.count({ where: { superAdmin: true, id: { [Op.ne]: user_id } } })) problems.push('This is the only super admin. Make someone else a super admin first.');
    return problems;
}

// What a super admin sees before approving: { goes, changes, stays }, each a list of sentences.
async function summary(user) {
    const user_id = user.id;
    const where = { user_id };
    const amount = (model, filter = where) => model.count({ where: filter });
    const linked = await db.DiscordLink.findOne({ where });
    const names = [...new Set([linked?.name, user.name])].filter(Boolean);
    const { shots } = await playedIn(user);
    const [games, drinks, computers, pictures, admin, staff, orders, seats, tickets, played, votes, waivers, photos, agreed, bans, posted, noted, wrote, suggested] = await Promise.all([
        amount(db.OwnedGame), amount(db.CaffeineEntry), amount(db.Computer), amount(db.GalleryPhoto), amount(db.GatheringAdmin), amount(db.GatheringStaff),
        amount(db.StoreOrder), amount(db.SeatingSeatUsers, { user_id: String(user_id) }), amount(db.GatheringTicket), amount(db.TournamentPlayer), amount(db.TournamentVote),
        amount(db.Waiver), amount(db.WaiverPhoto), amount(db.PolicyAgreement), amount(db.SteamBan, { steam_id: user.steamID || '' }),
        amount(db.DiscordPhoto, { author: names }),
        user.name?.length > 2 ? amount(db.SponsorsNotes, { note: { [Op.like]: `%${user.name}%` } }) : 0,
        Promise.all([amount(db.GatheringNews, { created_by: user_id }), amount(db.DiscordAnnouncement), amount(db.DiscordScheduled)]).then((all) => all.reduce((a, b) => a + b)),
        amount(db.ScheduleItem, { created_by: user_id, approved: false }),
    ]);
    const roles = admin + staff + (user.superAdmin ? 1 : 0);
    const keep = await nameToKeep(user);
    const list = (...entries) => entries.filter(([show]) => show).map(([, text]) => text);
    return {
        goes: list(
            [true, 'Name, ID and picture from Steam'],
            [linked, 'Link with Discord'],
            [roles, `Being an admin or staff (${count(roles, 'role')})`],
            [games, `${count(games, 'game')} on Steam`],
            [drinks, `Caffeine log (${count(drinks, 'entry', 'entries')})`],
            [computers, `${count(computers, 'computer')}, with pictures`],
            [pictures, `${count(pictures, 'gallery picture')}`],
            [shots, `${count(shots, 'screenshot')} of scores or contest entries`],
            [suggested, `${count(suggested, 'suggestion')} for the schedule that nobody approved`],
        ),
        changes: list(
            [orders, `${count(orders, 'order')}: the name, email, address and internet address go. The date, items, amount and PayPal order number stay for the books`],
            [tickets || seats, `${both([tickets, 'past ticket'], [seats, 'seat'])}: for "${NOBODY}" from now on`],
            [played, `${count(played, 'past tournament')}: the results stay, with the name "${NOBODY}"`],
        ),
        stays: list(
            [waivers || photos || agreed, `${both([waivers, 'waiver'], [photos, 'photo of a signed waiver', 'photos of signed waivers'], [agreed, 'agreement to a policy', 'agreements to a policy'])}, with the name "${keep}". Only super admins can see that name`],
            [bans, 'The ban, with the Steam ID and reason'],
            [votes, `${count(votes, 'vote')} in contests, without a name`],
            [wrote, `${count(wrote, 'news article or announcement', 'news articles and announcements')} for the site, without a name`],
            [posted, `${count(posted, 'gallery picture')} from Discord by someone called "${names.join('" or "')}". The site can't tell if it is the same person, so delete these in the gallery yourself if it is`],
            [noted, `${count(noted, 'note')} about sponsors with "${user.name}" in the text. Look for the name in the Sponsorship Manager if it has to go`],
            [true, 'Messages in our Discord server, such as the ones about sales. Delete those in Discord'],
            [true, 'Backups. The nightly ones are gone after 5 nights. After a restore, the site deletes this person again'],
        ),
    };
}

// Whose signature is on a waiver has to be known, so this name stays with it. Null when they never signed or agreed to anything.
async function nameToKeep(user) {
    const where = { user_id: user.id };
    if (!await db.Waiver.count({ where }) && !await db.WaiverPhoto.count({ where }) && !await db.PolicyAgreement.count({ where })) return null;
    const orders = await db.StoreOrder.findAll({ where: { ...where, paid: true, payment_type: 'paypal' }, order: [['id', 'ASC']] });
    const paidAs = [...new Set(orders.map((order) => [order.payer_first_name, order.payer_last_name].filter(Boolean).join(' ').trim()).filter(Boolean))];
    return `${user.name || 'Unknown'}${paidAs.length ? `, paid as ${paidAs.join(' and ')}` : ''}`;
}

// The teams they were on: "solo" are those that are only them, and "named" the others with their name in it.
async function playedIn(user) {
    const team_ids = (await db.TournamentPlayer.findAll({ where: { user_id: user.id } })).map((player) => player.team_id);
    const teams = await db.TournamentTeam.findAll({ where: { [Op.or]: [{ id: team_ids }, { captain_id: user.id }] } });
    const single = new Set((await db.Tournament.findAll({ where: { id: teams.map((team) => team.tournament_id), team_size: 1 } })).map((tournament) => tournament.id));
    const solo = teams.filter((team) => single.has(team.tournament_id));
    const name = String(user.name || '').toLowerCase();
    const named = teams.filter((team) => !solo.includes(team) && name.length > 2 && team.name.toLowerCase().includes(name));
    const tries = await db.TournamentTry.findAll({ where: { team_id: solo.map((team) => team.id) } });
    return { solo, named, tries, shots: tries.filter((row) => row.file).length };
}

// ---- Deleting ----

// Everything about one person. "at" is when they were deleted, if that was before a backup was restored.
async function deletePerson(user, at = new Date()) {
    const user_id = user.id;
    const where = { user_id };
    const name = await nameToKeep(user);
    const linked = await db.DiscordLink.findOne({ where });
    const { solo, named, tries } = await playedIn(user);
    const computers = [...await db.Computer.findAll({ where }), ...await db.ComputerBrought.findAll({ where })];
    const files = [
        ...(await db.GalleryPhoto.findAll({ where })).map((photo) => photo.file),
        ...computers.flatMap((row) => JSON.parse(row.photos || '[]')).map((photo) => `computers/${photo.file}`),
        ...tries.filter((row) => row.file).map((row) => `screenshots/${row.file}`),
    ];
    // Old sites still have email addresses.
    const email = (await db.sequelize.query('PRAGMA table_info(users)', { type: QueryTypes.SELECT })).some((column) => column.name === 'email');

    // The pictures go first. If it stops halfway, the request is still there to try again, and no picture stays behind unseen.
    for (const file of files) for (const end of ['.jpg', '_small.jpg']) await fs.promises.rm(path.resolve('gallery', file + end), { force: true });
    await db.sequelize.transaction(async (transaction) => {
        const own = { where, transaction };
        for (const model of [db.GatheringAdmin, db.GatheringStaff, db.OwnedGame, db.SteamLibrary, db.CaffeineEntry, db.TournamentLooking, db.GalleryPhoto, db.Computer, db.ComputerBrought, db.DiscordLink, db.DiscordAnnouncer, db.DataDownload]) await model.destroy(own);
        if (linked) for (const model of [db.DiscordRoleMember, db.DiscordMove]) await model.destroy({ where: { discord_id: linked.discord_id }, transaction });
        await db.ScheduleItem.destroy({ where: { created_by: user_id, approved: false }, transaction });
        await db.SeatingSeatUsers.update({ user_steamid: null, user_handle: NOBODY, user_avatar: null }, { where: { user_id: String(user_id) }, transaction });
        await db.StoreOrder.update(Object.fromEntries(PAYER.map((column) => [column, null])), own);
        await db.Sponsors.update({ assigned_handle: NOBODY }, { where: { assigned_to: user_id }, transaction });
        await db.TournamentTeam.update({ name: NOBODY }, { where: { id: solo.map((team) => team.id) }, transaction });
        for (const team of named) await team.update({ name: `Team ${team.id}` }, { transaction });
        await db.TournamentTry.update({ file: null, title: null, reason: null }, { where: { id: tries.map((row) => row.id) }, transaction });
        if (email) await db.sequelize.query('UPDATE users SET email = NULL WHERE id = ?', { replacements: [user_id], transaction });
        await user.update({ name: NOBODY, steamID: null, steamAvatar: null, superAdmin: false }, { transaction });
        await db.DeletionRequest.update({ state: 'done', decided_at: at }, { where: { user_id, state: 'waiting' }, transaction });
        await db.DeletedUser.create({ user_id, name, createdAt: at }, { transaction });
    });
}

// ---- After a restore ----

// A backup from before someone was deleted would bring them back. So who was deleted is also in a file next to the backups, which
// a restore doesn't touch. It has no names: only the number of the account, and when it was made to be sure it is the same one.
const readList = () => {
    try { return JSON.parse(fs.readFileSync(LIST, 'utf8')); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
};
const keyOf = (entry) => `${entry.user_id} ${+new Date(entry.made)}`;

// Adds those that are only in the database, such as after moving to another server.
async function saveList() {
    const list = readList();
    const known = new Set(list.map(keyOf));
    const rows = await db.DeletedUser.findAll({ order: [['id', 'ASC']] });
    const made = new Map((await db.User.findAll({ attributes: ['id', 'createdAt'], where: { id: rows.map((row) => row.user_id) } })).map((user) => [user.id, user.createdAt]));
    const missing = rows.map((row) => ({ user_id: row.user_id, made: made.get(row.user_id), at: row.createdAt })).filter((entry) => !known.has(keyOf(entry)));
    if (!missing.length) return list;
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    writeJSON(LIST, [...list, ...missing]);
    return [...list, ...missing];
}

// Runs when the site starts, before anyone can use it. Returns how many people it deleted again.
async function redoDeletions() {
    let number = 0;
    for (const entry of await saveList()) {
        if (await db.DeletedUser.count({ where: { user_id: entry.user_id } })) continue;
        const user = await db.User.findByPk(entry.user_id);
        if (!user || keyOf({ user_id: user.id, made: user.createdAt }) !== keyOf(entry)) continue;
        await deletePerson(user, new Date(entry.at));
        number++;
    }
    if (number) console.log(`Deleted ${count(number, 'person', 'people')} again who were in the backup`);
    return number;
}

// ---- Requests ----

const waitingFor = (user_id) => db.DeletionRequest.findOne({ where: { user_id, state: 'waiting' } });
const daysLeft = (request, now = Date.now()) => Math.ceil((+request.createdAt + DAYS * DAY - now) / DAY);

// For the profile: whether they asked, why the last request was refused, and what is in the way.
async function requestOf(user) {
    const last = await db.DeletionRequest.findOne({ where: { user_id: user.id }, order: [['id', 'DESC']] });
    return { waiting: last?.state === 'waiting' ? last.createdAt : null, refused: last?.state === 'refused' ? last.reason : null, blockers: await blockers(user), days: DAYS };
}

const ask = (user) => inTurn(async () => {
    if (await waitingFor(user.id)) return;
    const [problem] = await blockers(user);
    if (problem) throw refuse(409, problem);
    await db.DeletionRequest.create({ user_id: user.id, state: 'waiting' });
});
const cancel = (user_id) => inTurn(() => db.DeletionRequest.update({ state: 'cancelled', decided_at: new Date() }, { where: { user_id, state: 'waiting' } }));

async function needRequest(id, admin_id) {
    const request = await db.DeletionRequest.findOne({ where: { id, state: 'waiting' } });
    if (!request) throw refuse(409, 'This request is no longer waiting. Go back to Data Requests');
    if (request.user_id === admin_id) throw refuse(403, 'Another super admin has to decide about your own request');
    return request;
}
const approve = (id, admin_id) => inTurn(async () => {
    const request = await needRequest(id, admin_id);
    const user = await db.User.findByPk(request.user_id);
    const [problem] = await blockers(user);
    if (problem) throw refuse(409, problem);
    await request.update({ decided_by: admin_id });
    await deletePerson(user);
    await saveList();
    console.log(`User ${admin_id} approved deleting user ${user.id}`);
});
const decline = (id, admin_id, reason) => inTurn(async () => {
    const text = typeof reason === 'string' ? reason.trim() : '';
    if (!text || text.length > 500) throw refuse(400, 'Enter a reason of up to 500 characters. They will see it on their profile');
    const request = await needRequest(id, admin_id);
    await request.update({ state: 'refused', reason: text, decided_by: admin_id, decided_at: new Date() });
});

module.exports = { TABLES, NOBODY, LIST, notDeleted, keptNames, blockers, summary, deletePerson, redoDeletions, daysLeft, requestOf, ask, cancel, approve, decline };
