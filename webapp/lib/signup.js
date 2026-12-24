// Signing up for tournaments, with the same rules on the site and in Discord.
const db = require('../routes/database');
const { positiveInt } = require('./util');
const { hashPassword, checkPassword } = require('./password');
const { SCORED } = require('./bracket');
const { scoringOf } = require('./scores');

const MAX_NAME = 60;

// A message for the visitor, with the status to send it with.
function refuse(status, message) {
    return Object.assign(new Error(message), { status, forVisitor: true });
}

// Changes run one after another, so two people clicking at once can't fill a team twice or enter two scores.
let queue = Promise.resolve();
function inTurn(action) {
    const result = queue.then(action);
    queue = result.catch(() => {});
    return result;
}

const clean = (value) => (typeof value === 'string' ? value.trim() : '');

// The IDs of everyone with a ticket for this event.
async function ticketHolders(gathering_id) {
    return new Set((await db.GatheringTicket.findAll({ attributes: ['user_id'], where: { gathering_id } })).map((ticket) => ticket.user_id));
}

function readTeamName(value) {
    const name = clean(value);
    if (!name || name.length > MAX_NAME) throw refuse(400, `Enter a team name of up to ${MAX_NAME} characters`);
    return name;
}
// The hash to save, or null for no password.
async function readPassword(value) {
    const password = clean(value);
    if (password.length > 100) throw refuse(400, 'The password can be up to 100 characters');
    return password ? hashPassword(password) : null;
}
async function checkNameIsFree(tournament, name, except) {
    const teams = await db.TournamentTeam.findAll({ where: { tournament_id: tournament.id } });
    if (teams.some((team) => team.id !== except && team.name.toLowerCase() === name.toLowerCase())) throw refuse(409, 'There is already a team with that name');
}
async function needTeam(tournament, id) {
    const team = await db.TournamentTeam.findOne({ where: { id: positiveInt(id), tournament_id: tournament.id } });
    if (!team) throw refuse(404, 'That team is gone. Refresh the page');
    return team;
}

// People can still walk up to a high score tournament while it is going on. Finishing one closes its sign-ups.
const isOpen = (tournament) => tournament.signups_open && (!tournament.started || SCORED.includes(tournament.kind));
async function isFull(tournament) {
    return Boolean(tournament.max_teams) && await db.TournamentTeam.count({ where: { tournament_id: tournament.id, disabled: false } }) >= tournament.max_teams;
}

// Whether someone may still sign up a team. Only the captain is needed, and only the captain needs a ticket.
async function checkCanSignUp(tournament, user_id) {
    if (!isOpen(tournament) || (SCORED.includes(tournament.kind) && (await scoringOf(tournament)).closed)) throw refuse(403, 'Sign-ups are closed');
    if (!await db.hasTicket({ gatheringID: tournament.gathering_id, siteUID: user_id })) throw refuse(403, 'You need a ticket for this event to sign up a team');
    if (await db.TournamentPlayer.count({ where: { tournament_id: tournament.id, user_id } })) throw refuse(409, 'You are already on a team');
    if (await isFull(tournament)) throw refuse(409, 'This tournament is full');
}

// Puts someone on a team. They are no longer looking for one then.
async function addPlayer(tournament, team_id, user_id) {
    const where = { tournament_id: tournament.id, user_id };
    await db.TournamentPlayer.create({ ...where, team_id });
    await db.TournamentLooking.destroy({ where });
}

// Signs up one person by themselves, without checking whether they may.
async function enter(tournament, user_id) {
    const { name } = await db.User.findByPk(user_id);
    const team = await db.TournamentTeam.create({ tournament_id: tournament.id, name: name || 'Unknown', captain_id: user_id, disabled: false, seed: null, join_password: null });
    await addPlayer(tournament, team.id, user_id);
    return team;
}

async function signUp(tournament, user_id, { name: wanted, password }) {
    await checkCanSignUp(tournament, user_id);
    if (tournament.team_size === 1) return enter(tournament, user_id);
    const name = readTeamName(wanted);
    await checkNameIsFree(tournament, name);
    const join_password = await readPassword(password);
    const team = await db.TournamentTeam.create({ tournament_id: tournament.id, name, captain_id: user_id, disabled: false, seed: null, join_password });
    await addPlayer(tournament, team.id, user_id);
    return team;
}

// Whether someone may join a team that has room. This doesn't take a ticket.
async function checkCanJoin(tournament, user_id, team) {
    if (!isOpen(tournament)) throw refuse(403, 'Sign-ups are closed');
    if (await db.TournamentPlayer.count({ where: { tournament_id: tournament.id, user_id } })) throw refuse(409, 'You are already on a team');
    if (team.disabled) throw refuse(409, 'That team is not taking part');
    if (await db.TournamentPlayer.count({ where: { team_id: team.id } }) >= tournament.team_size) throw refuse(409, 'That team is full');
}

// The captain may have set a password. Whoever the captain invited doesn't need it.
async function joinTeam(tournament, user_id, { team_id, password }, invited = false) {
    const team = await needTeam(tournament, team_id);
    await checkCanJoin(tournament, user_id, team);
    if (!invited && team.join_password && !await checkPassword(clean(password), team.join_password)) throw refuse(403, 'That password is not correct. Ask the captain');
    await addPlayer(tournament, team.id, user_id);
    await fixCaptain(team.id); // staff can make teams with nobody on them
    return team;
}

// Someone has to be the captain. If the captain is gone, it is whoever was on the team first, if possible with a ticket.
async function fixCaptain(teamID) {
    const team = teamID && await db.TournamentTeam.findByPk(teamID);
    if (!team) return;
    const players = await db.TournamentPlayer.findAll({ where: { team_id: team.id }, order: [['id', 'ASC']] });
    if (players.some((player) => player.user_id === team.captain_id)) return;
    const { gathering_id } = await db.Tournament.findByPk(team.tournament_id);
    const holders = await ticketHolders(gathering_id);
    const next = players.find((player) => holders.has(player.user_id)) || players[0];
    await team.update({ captain_id: next?.user_id ?? null });
}

// Leaves the team. When nobody is left on it, it is gone.
async function leaveTeam(tournament, user_id) {
    const scored = SCORED.includes(tournament.kind);
    if (tournament.started && !scored) throw refuse(403, 'The tournament has started. Ask whoever runs it');
    const player = await db.TournamentPlayer.findOne({ where: { tournament_id: tournament.id, user_id } });
    if (!player) return;
    if (scored && await db.TournamentTry.count({ where: { team_id: player.team_id } })) throw refuse(409, 'You already have a score. Ask whoever runs the tournament');
    await player.destroy();
    if (await db.TournamentPlayer.count({ where: { team_id: player.team_id } })) await fixCaptain(player.team_id);
    else await db.TournamentTeam.destroy({ where: { id: player.team_id } });
}

// The team someone is the captain of, while it can still be changed.
async function ownTeam(tournament, user_id) {
    if (tournament.started) throw refuse(403, 'The tournament has started. Ask whoever runs it');
    const team = await db.TournamentTeam.findOne({ where: { tournament_id: tournament.id, captain_id: user_id } });
    if (!team || tournament.team_size === 1) throw refuse(403, 'Only the captain can do that');
    return team;
}

// Adds someone to the list of people looking for a team, or takes them off. Like joining a team, this doesn't take a ticket.
async function setLooking(tournament, user_id, looking) {
    const where = { tournament_id: tournament.id, user_id };
    if (!looking) return db.TournamentLooking.destroy({ where });
    if (!isOpen(tournament)) throw refuse(403, 'Sign-ups are closed');
    if (tournament.team_size === 1) throw refuse(409, 'There are no teams in this tournament');
    if (await db.TournamentPlayer.count({ where })) throw refuse(409, 'You are already on a team');
    return db.TournamentLooking.findOrCreate({ where });
}

// The users who are looking for a team, whoever asked first at the top.
async function lookingFor(tournament) {
    const ids = (await db.TournamentLooking.findAll({ where: { tournament_id: tournament.id }, order: [['id', 'ASC']] })).map((row) => row.user_id);
    const users = new Map((await db.User.findAll({ attributes: ['id', 'name', 'steamAvatar'], where: { id: ids } })).map((user) => [user.id, user]));
    return ids.map((id) => users.get(id)).filter(Boolean);
}

// A captain adds someone who is looking for a team to theirs. Being on the list means they are fine with that.
async function pickPlayer(tournament, captain_id, user_id) {
    const team = await ownTeam(tournament, captain_id);
    if (!await db.TournamentLooking.count({ where: { tournament_id: tournament.id, user_id: positiveInt(user_id) } })) throw refuse(409, 'They are no longer looking for a team');
    return joinTeam(tournament, positiveInt(user_id), { team_id: team.id }, true);
}

module.exports = {
    MAX_NAME, refuse, inTurn, clean, ticketHolders, readTeamName, readPassword, checkNameIsFree, needTeam,
    isOpen, isFull, checkCanSignUp, signUp, enter, checkCanJoin, joinTeam, fixCaptain, leaveTeam, ownTeam,
    addPlayer, setLooking, lookingFor, pickPlayer,
};
