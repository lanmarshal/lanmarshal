// The sponsors that visitors may see: only those that said yes to an event, and without their contact details.
const { Op } = require('sequelize');
const db = require('../routes/database');
const { isOn } = require('./features');
const { positiveInt } = require('./util');
const { refuse } = require('./signup');

const STATUS_YES = 4;

// A web address for the public page. Without http:// or https:// it is taken as https.
// Returns undefined for anything that isn't a web page, such as javascript:
function readLink(value) {
    const text = String(value ?? '').trim();
    if (!text) return '';
    const link = URL.parse(/^[a-z][a-z\d+.-]*:(?!\d)/i.test(text) ? text : `https://${text}`);
    return link && ['http:', 'https:'].includes(link.protocol) ? link.href : undefined;
}

async function publicSponsors(gathering_id, search) {
    if (!isOn('sponsors')) return [];
    const confirmed = await db.SponsorsStatus.findAll({ where: { gathering_id, status: STATUS_YES } });
    const sponsors = await db.Sponsors.findAll({
        attributes: ['id', 'company', 'link', 'banner', 'button', 'updatedAt'],
        where: {
            id: confirmed.map((status) => status.sponsor_id),
            ...(search && { company: { [Op.substring]: search } }),
        },
        order: [['id', 'ASC']],
    });
    // Links saved before they were checked may not be complete web addresses.
    return sponsors.map((sponsor) => ({ ...sponsor.toJSON(), link: readLink(sponsor.link) || null }));
}

// Who sponsors these tournaments, as a Map by tournament ID. A sponsor that no longer says yes to the event isn't in it.
async function sponsorsOf(tournaments) {
    const rows = await db.TournamentSponsor.findAll({ where: { tournament_id: tournaments.map((tournament) => tournament.id) } });
    const found = new Map();
    if (!rows.length) return found;
    const events = [...new Set(tournaments.map((tournament) => tournament.gathering_id))];
    const confirmed = new Map(await Promise.all(events.map(async (id) => [id, await publicSponsors(id)])));
    for (const { id, gathering_id } of tournaments) {
        const row = rows.find((entry) => entry.tournament_id === id);
        const sponsor = row && confirmed.get(gathering_id).find((entry) => entry.id === row.sponsor_id);
        if (sponsor) found.set(id, sponsor);
    }
    return found;
}

// What staff chose for a tournament, also when it isn't shown because the sponsor no longer says yes. Only for staff.
async function sponsorChoice(tournament) {
    const row = await db.TournamentSponsor.findOne({ where: { tournament_id: tournament.id } });
    const sponsor = row && await db.Sponsors.findByPk(row.sponsor_id);
    return sponsor ? { id: sponsor.id, company: sponsor.company, shown: (await sponsorsOf([tournament])).has(tournament.id) } : null;
}

// The sponsor that staff chose in the form: an ID, null for none, or undefined when the form doesn't have it.
// The one a tournament already has can stay, so that saving something else doesn't lose it.
async function readSponsor({ sponsor }, gathering_id, tournament) {
    if (sponsor === undefined) return undefined;
    if (!sponsor) return null;
    const id = positiveInt(sponsor);
    if (id && tournament && (await sponsorChoice(tournament))?.id === id) return id;
    if (!id || !(await publicSponsors(gathering_id)).some((entry) => entry.id === id)) throw refuse(400, 'Choose a sponsor that said yes to this event');
    return id;
}
async function saveSponsor(tournament_id, sponsor_id) {
    if (sponsor_id === undefined) return;
    if (sponsor_id) await db.TournamentSponsor.upsert({ tournament_id, sponsor_id });
    else await db.TournamentSponsor.destroy({ where: { tournament_id } });
}

module.exports = { STATUS_YES, readLink, publicSponsors, sponsorsOf, sponsorChoice, readSponsor, saveSponsor };
