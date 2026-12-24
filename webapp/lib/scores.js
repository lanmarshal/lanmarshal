// High score tournaments: everyone has a number of tries, and the best one counts. At a "station", staff enter the scores.
// On people's own PC ("remote"), they send in a score with a screenshot, which counts once it was checked.
// In a "contest" they only send in a screenshot, and then people vote.
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const db = require('../routes/database');

// Inside the gallery's folder, so it is in the same backups. The gallery itself never shows these.
const folder = path.resolve('gallery', 'screenshots');
fs.mkdirSync(folder, { recursive: true });

const MAX_TRIES = 100;
const MAX_WAITING = 10; // screenshots one person can have waiting when there is no limit
const UNITS = { points: 'Points', time: 'Time' }; // a time is saved in milliseconds
const VOTERS = { ticket: 'One vote for each ticket', holder: 'One vote for each person with a ticket', anyone: 'One vote for each person, even without a ticket' };
const DEFAULTS = { tries: null, low_wins: false, unit: 'points', date_stop: null, vote_stop: null, finished: false };

const validValue = (unit, value) => Number.isInteger(value) && (unit === 'time' ? value > 0 && value < 360000000 : Math.abs(value) <= 999999999);

// The settings: { tries, low_wins, unit, date_stop, vote_stop, finished }, and "closed" when no new scores are taken.
// A contest also has a "phase", which is entries, voting or closed, and "voters", who can vote.
async function scoringOf(tournament) {
    const row = await db.TournamentScoring.findOne({ where: { tournament_id: tournament.id } });
    const { tries, low_wins, unit, date_stop, vote_stop, finished } = row || DEFAULTS;
    const now = new Date();
    const closed = Boolean(finished || (date_stop && date_stop <= now));
    const phase = tournament.kind !== 'contest' ? null : finished || vote_stop <= now ? 'closed' : closed ? 'voting' : 'entries';
    return { tries, low_wins, unit, date_stop, vote_stop, finished, closed, phase, ...phase && { voters: (await db.TournamentVoters.findOne({ where: { tournament_id: tournament.id } }))?.voters || 'ticket' } };
}

const triesOf = (tournament_id, where = {}) => db.TournamentTry.findAll({ where: { ...where, tournament_id }, order: [['id', 'ASC']] });

// Takes back the votes that these people can no longer make, because their tickets changed hands or are gone. After voting
// has closed, they stay.
async function retractVotes(user_id) {
    const votes = await db.TournamentVote.findAll({ where: { user_id } });
    for (const tournament of await db.Tournament.findAll({ where: { id: votes.map((vote) => vote.tournament_id) } })) {
        const scoring = await scoringOf(tournament);
        if (scoring.phase === 'closed') continue;
        for (const vote of votes) {
            if (vote.tournament_id === tournament.id && !(await votesFor(tournament, scoring, vote.user_id)).includes(vote.ticket_id)) await vote.destroy();
        }
    }
}

// What someone can vote with in a contest: their tickets, or null for a vote that isn't tied to one.
async function votesFor({ gathering_id }, { voters }, user_id) {
    if (voters === 'anyone') return [null];
    const held = (await db.GatheringTicket.findAll({ where: { gathering_id, user_id }, order: [['id', 'ASC']] })).map((ticket) => ticket.id);
    // Reserving is free, so a ticket only votes once it is paid.
    const links = await db.StoreOrderTicket.findAll({ where: { ticket_id: held } });
    const unpaid = new Set((await db.StoreOrderDoor.findAll({ where: { order_id: links.map((link) => link.order_id), paid_at: null } })).map((row) => row.order_id));
    const waiting = new Set(links.filter((link) => unpaid.has(link.order_id)).map((link) => link.ticket_id));
    const tickets = held.filter((id) => !waiting.has(id));
    return voters === 'holder' && tickets.length ? [null] : tickets;
}

const nameOf = (file, small) => `${file}${small ? '_small' : ''}.jpg`;

// Saves a screenshot in two sizes, and returns what it is called.
async function saveShot(photo, small) {
    const file = randomUUID();
    await photo.mv(path.join(folder, nameOf(file)));
    await small.mv(path.join(folder, nameOf(file, true)));
    return file;
}
const sendShot = (res, file, small) => res.sendFile(nameOf(file, small), { root: folder }, (error) => {
    if (error && !res.headersSent) res.status(404).send('Not found');
});

// Deletes these tries, and then their screenshots.
async function deleteTries(where, transaction) {
    const rows = await db.TournamentTry.findAll({ where, transaction });
    await db.TournamentTry.destroy({ where, transaction });
    return async () => {
        for (const { file } of rows) {
            if (file) for (const small of [false, true]) await fs.promises.rm(path.join(folder, nameOf(file, small)), { force: true });
        }
    };
}

module.exports = { MAX_TRIES, MAX_WAITING, UNITS, validValue, VOTERS, scoringOf, triesOf, retractVotes, votesFor, saveShot, sendShot, deleteTries };
