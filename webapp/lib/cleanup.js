// Removes private things from old events: the addresses in orders, and if that is turned on, waivers. Nothing goes without 30 days
// of notice on the Data Requests page, counted from when the site first said so. Super admins can put an event on hold.
const fs = require('node:fs');
const path = require('node:path');
const { Op } = require('sequelize');
const db = require('../routes/database');
const { current, minorYears } = require('./settings');
const { inTurn } = require('./signup');

const HOUR = 3600000;
const NOTICE = 30 * 24 * HOUR;
const ADDRESS = ['payer_address', 'payer_city', 'payer_state', 'payer_zip', 'payer_country', 'payer_ip'];
const EMPTY = Object.fromEntries(ADDRESS.map((column) => [column, null]));

function addYears(date, years) {
    const later = new Date(date);
    later.setFullYear(later.getFullYear() + years);
    return later;
}

const withAddress = (gathering_id) => ({ gathering_id, [Op.or]: ADDRESS.map((column) => ({ [column]: { [Op.ne]: null } })) });

// The rows about waivers of one event, for either minors or adults.
async function signed({ id: gathering_id }, minors) {
    const waivers = await db.Waiver.findAll({ where: { gathering_id } });
    const young = new Set(waivers.filter((waiver) => waiver.under_18).map((waiver) => waiver.user_id));
    const mine = (rows) => rows.filter((row) => young.has(row.user_id) === minors);
    const versions = (await db.Policy.findAll({ attributes: ['id'], where: { gathering_id } })).map((policy) => policy.id);
    return {
        waivers: mine(waivers),
        photos: mine(await db.WaiverPhoto.findAll({ where: { gathering_id } })),
        agreements: mine(await db.PolicyAgreement.findAll({ where: { policy_id: versions } })),
    };
}

const waiverKind = (minors) => ({
    text: (number) => `the waivers and agreements of ${number} ${minors ? (number === 1 ? 'person under 18' : 'people under 18') : number === 1 ? 'adult' : 'adults'}`,
    years: (settings) => (settings.waivers_cleanup ? minorYearsOr(minors, settings) : null),
    async count(event) {
        const { waivers, photos, agreements } = await signed(event, minors);
        return new Set([...waivers, ...photos, ...agreements].map((row) => row.user_id)).size;
    },
    async remove(event) {
        const { waivers, photos, agreements } = await signed(event, minors);
        const ids = (rows) => rows.map((row) => row.id);
        for (const { file } of photos) await fs.promises.rm(path.resolve('waivers', 'signed', `${file}.jpg`), { force: true });
        await db.sequelize.transaction(async (transaction) => {
            await db.WaiverPhoto.destroy({ where: { id: ids(photos) }, transaction });
            await db.Waiver.destroy({ where: { id: ids(waivers) }, transaction });
            await db.PolicyWitness.destroy({ where: { agreement_id: ids(agreements) }, transaction });
            await db.PolicyAgreement.destroy({ where: { id: ids(agreements) }, transaction });
        });
        await forgetNames();
    },
});
const minorYearsOr = (minors, settings) => (minors ? minorYears(settings) : settings.waiver_years);

// What goes, and how many years after the event. "years" is null when it stays.
const KINDS = {
    addresses: {
        text: (number) => `the address in ${number} ${number === 1 ? 'order' : 'orders'}`,
        years: (settings) => settings.address_years,
        count: (event) => db.StoreOrder.count({ where: withAddress(event.id) }),
        remove: (event) => db.StoreOrder.update(EMPTY, { where: withAddress(event.id) }),
    },
    adults: waiverKind(false),
    minors: waiverKind(true),
};

// The names of deleted people were only kept for their waivers.
async function forgetNames() {
    for (const row of await db.DeletedUser.findAll({ where: { name: { [Op.ne]: null } } })) {
        const where = { user_id: row.user_id };
        const left = await Promise.all([db.Waiver, db.WaiverPhoto, db.PolicyAgreement].map((model) => model.count({ where })));
        if (!left.some(Boolean)) await row.update({ name: null });
    }
}

// Does everything that is due, and announces what comes next.
const run = (now = new Date()) => inTurn(async () => {
    const settings = current();
    const held = new Set((await db.CleanupHold.findAll()).map((row) => row.gathering_id));
    for (const event of await db.Gathering.findAll({ where: { date_stop: { [Op.ne]: null } } })) {
        for (const [kind, { text, years, count, remove }] of Object.entries(KINDS)) {
            const where = { gathering_id: event.id, kind };
            const after = years(settings);
            const due = after !== null && addYears(event.date_stop, after);
            const number = due && now >= due - NOTICE && !held.has(event.id) ? await count(event) : 0;
            if (!number) {
                await db.CleanupNotice.destroy({ where });
                continue;
            }
            const [notice] = await db.CleanupNotice.findOrCreate({ where, defaults: { since: now, seen: false } });
            if (now < goesAt(due, notice)) continue;
            await remove(event);
            await notice.destroy();
            console.log(`Cleanup of event ${event.id}: removed ${text(number)}`);
        }
    }
});
const goesAt = (due, notice) => new Date(Math.max(+due, +notice.since + NOTICE));

// For the Data Requests page: what goes in the next 30 days, soonest first, and the events on hold.
async function overview() {
    const settings = current();
    const events = new Map((await db.Gathering.findAll()).map((event) => [event.id, event]));
    const coming = [];
    for (const notice of await db.CleanupNotice.findAll()) {
        const event = events.get(notice.gathering_id);
        const { text, years, count } = KINDS[notice.kind];
        const after = years(settings);
        if (!event?.date_stop || after === null) continue;
        coming.push({ gathering_id: event.id, event: event.name, text: text(await count(event)), date: goesAt(addYears(event.date_stop, after), notice) });
    }
    const held = (await db.CleanupHold.findAll()).filter((row) => events.has(row.gathering_id)).map((row) => ({ gathering_id: row.gathering_id, event: events.get(row.gathering_id).name, since: row.createdAt }));
    return { coming: coming.sort((a, b) => a.date - b.date), held };
}

// Keeps everything of an event until the hold is lifted. After that, the 30 days start again.
const setHold = (gathering_id, hold) => inTurn(async () => {
    if (!hold) return db.CleanupHold.destroy({ where: { gathering_id } });
    if (!await db.Gathering.findByPk(gathering_id)) return;
    await db.CleanupHold.findOrCreate({ where: { gathering_id } });
    await db.CleanupNotice.destroy({ where: { gathering_id } });
});

function start() {
    const tick = () => run().catch((error) => console.error('Could not clean up old events:', error));
    tick();
    setInterval(tick, HOUR).unref();
}

module.exports = { run, overview, setHold, start };
