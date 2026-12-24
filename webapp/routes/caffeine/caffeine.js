const express = require('express');
const { Op } = require('sequelize');
const db = require('../database');
const { scriptJSON, positiveInt } = require('../../lib/util');
const { KINDS, LEVELS, levelOf, favorites, MAX_OUNCES, MAX_QUANTITY, QUANTITY_MINUTES } = require('../../lib/caffeine');
const { buildHeaderMenu } = require('../partials/header_menu');
const { buildFooter } = require('../partials/footer');

const server = module.exports = express.Router();

const HOUR = 60 * 60 * 1000;

function pageData(req, res) {
    return {
        layout: 'main',
        page_title: req.session.gatheringName,
        gatheringName: req.session.gatheringName,
        user_dropdown: buildHeaderMenu(req, res),
        footer: buildFooter(req, res),
        cartID: req.session.orderID,
        cartCount: req.session.orderCount,
    };
}

// Why this visitor can't add drinks, or null if they can. Staff can before the event too, to try it out.
async function whyNot(session) {
    const now = new Date();
    if (session.gatheringStop && new Date(session.gatheringStop) < now) return 'over';
    if (!session.siteUID) return 'login';
    if (session.isStaff) return null;
    if (!await db.hasTicket(session)) return 'ticket';
    return !session.gatheringStart || new Date(session.gatheringStart) > now ? 'early' : null;
}

// How long the event has been going, or went on for. Null before it starts.
function hoursOf({ gatheringStart, gatheringStop }) {
    if (!gatheringStart) return null;
    const end = Math.min(Date.now(), gatheringStop ? new Date(gatheringStop) : Infinity);
    const hours = (end - new Date(gatheringStart)) / HOUR;
    return hours > 0 ? Math.max(1, hours) : null; // in the first hour, one drink isn't yet a habit
}

const listEntries = (gathering_id, where = {}) => db.CaffeineEntry.findAll({ where: { gathering_id, ...where }, order: [['id', 'DESC']] });

// Each person's numbers, most caffeine first. Takes entries that are newest first.
async function rank(entries, hours) {
    const dayAgo = new Date(Date.now() - 24 * HOUR);
    const people = new Map();
    for (const entry of entries) {
        if (!people.has(entry.user_id)) people.set(entry.user_id, { id: entry.user_id, mg: 0, day: 0, drinks: 0, last: entry.createdAt });
        const person = people.get(entry.user_id);
        person.mg += entry.mg;
        person.drinks += entry.quantity;
        if (entry.createdAt > dayAgo) person.day += entry.mg;
    }
    const users = new Map((await db.User.findAll({ attributes: ['id', 'name', 'steamAvatar'], where: { id: [...people.keys()] } })).map((user) => [user.id, user]));
    return [...people.values()].sort((a, b) => b.mg - a.mg || a.last - b.last).map((person) => {
        const { level, label } = levelOf(person.day);
        const user = users.get(person.id);
        return { ...person, name: user?.name || 'Unknown', avatar: user?.steamAvatar || null, hourly: hours && person.mg / hours, level, label };
    });
}

async function overview(session) {
    const entries = await listEntries(session.gatheringID);
    const people = await rank(entries, hoursOf(session));
    const own = entries.filter((entry) => entry.user_id === session.siteUID);
    const me = people.find((person) => person.id === session.siteUID);
    // What they had last, to add again with one click.
    const recent = [...new Map(own.map(({ drink_id, name, oz }) => [`${drink_id} ${oz.toFixed(1)}`, { drink_id, name, oz }])).values()].slice(0, 4);
    return { people, top: favorites(entries, 10), me: me && { id: me.id, day: me.day, level: me.level, advice: levelOf(me.day).advice }, recent };
}

const listDrinks = (where) => db.CaffeineDrink.findAll({ attributes: ['id', 'name', 'kind', 'mg', 'oz', 'visible'], where, order: [['name', 'ASC']] });

server.get('/caffeine', async (req, res) => {
    const reason = await whyNot(req.session);
    res.render('caffeine', {
        ...pageData(req, res),
        isStaff: req.session.isStaff,
        canAdd: !reason,
        reason: reason && { [reason]: true },
        gatheringStart: req.session.gatheringStart,
        limits: { MAX_OUNCES, MAX_QUANTITY, QUANTITY_MINUTES },
        quantities: Array.from({ length: MAX_QUANTITY }, (_, i) => i + 1),
        levels: [...LEVELS].reverse(),
        caffeineJSON: scriptJSON({ kinds: KINDS, drinks: reason ? [] : await listDrinks({ visible: true }), ...await overview(req.session) }),
    });
});

// Lets a page that stays open, such as on a big screen at the event, keep up.
server.get('/api/caffeine', async (req, res) => {
    res.send(await overview(req.session));
});

server.post('/api/caffeine', async (req, res) => {
    const { gatheringID, siteUID } = req.session;
    const reason = await whyNot(req.session);
    if (reason === 'login') return res.status(401).send({ error: 'Please log in first' });
    if (reason) {
        const error = { over: 'This event is over', ticket: 'You need a ticket for this event', early: "The event hasn't started yet" }[reason];
        return res.status(403).send({ error });
    }

    const { drink_id, oz, quantity } = req.body || {};
    const drink = await db.CaffeineDrink.findOne({ where: { id: positiveInt(drink_id), visible: true } });
    if (!drink) return res.status(400).send({ error: 'Choose a drink' });
    if (typeof oz !== 'number' || !(oz > 0 && oz <= MAX_OUNCES)) return res.status(400).send({ error: `The size must be up to ${MAX_OUNCES} ounces` });
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) return res.status(400).send({ error: `Add 1 to ${MAX_QUANTITY} drinks` });

    const since = new Date(Date.now() - QUANTITY_MINUTES * 60 * 1000);
    const lately = await db.CaffeineEntry.sum('quantity', { where: { gathering_id: gatheringID, user_id: siteUID, createdAt: { [Op.gt]: since } } }) || 0;
    if (lately + quantity > MAX_QUANTITY) {
        return res.status(400).send({ error: `You can add up to ${MAX_QUANTITY} drinks in ${QUANTITY_MINUTES} minutes. Take it easy!` });
    }

    // The name and amount are copied, so changing or deleting the drink later doesn't change anyone's log.
    await db.CaffeineEntry.create({
        gathering_id: gatheringID, user_id: siteUID, drink_id: drink.id, name: drink.name, oz, quantity,
        mg: Math.round(drink.mg / drink.oz * oz * quantity),
    });
    res.send(await overview(req.session));
});

// Takes back an entry. People can do this with their own, and staff with anyone's.
server.post('/caffeine/entry/:id/delete', async (req, res) => {
    const { gatheringID, siteUID, isStaff } = req.session;
    const entry = await db.CaffeineEntry.findOne({ where: { id: positiveInt(req.params.id), gathering_id: gatheringID } });
    if (!entry || !(isStaff || (siteUID && entry.user_id === siteUID))) return res.redirect('/caffeine');
    await entry.destroy();
    res.redirect(`/caffeine/${entry.user_id}`);
});

// One person's log.
server.get('/caffeine/:userID', async (req, res) => {
    const { gatheringID, siteUID, isStaff } = req.session;
    const id = positiveInt(req.params.userID);
    const entries = id ? await listEntries(gatheringID, { user_id: id }) : [];
    if (!entries.length) return res.redirect('/caffeine');
    const [person] = await rank(entries, hoursOf(req.session));
    res.render('caffeine_person', {
        ...pageData(req, res),
        person: { ...person, hourly: person.hourly?.toFixed(1) },
        favorites: favorites(entries, 3),
        canDelete: isStaff || id === siteUID,
        entries: entries.map(({ id: entryID, name, oz, quantity, mg, createdAt }) => ({
            id: entryID, name, quantity, mg, createdAt, oz: Number(oz.toFixed(1)), ml: Math.round(oz * 29.5735),
        })),
    });
});

async function staffData(session) {
    return { drinks: await listDrinks(), people: await rank(await listEntries(session.gatheringID), null) };
}

server.get('/admin/caffeine', async (req, res) => {
    if (!req.session.isStaff) return res.redirect('/');
    res.render('admin_caffeine', {
        ...pageData(req, res),
        kinds: Object.entries(KINDS).map(([id, name]) => ({ id, name })),
        caffeineJSON: scriptJSON({ kinds: KINDS, ...await staffData(req.session) }),
    });
});

server.use('/api/admin/caffeine', (req, res, next) => {
    if (!req.session.isStaff) return res.status(403).send({ error: 'Staff only' });
    next();
});

// Adds a drink, or changes the one with this ID.
server.post('/api/admin/caffeine/drinks', async (req, res) => {
    const { id, name, kind, mg, oz, visible } = req.body || {};
    const values = { name: typeof name === 'string' ? name.trim() : '', kind, mg, oz, visible: visible === true };
    const between = (value, low, high) => typeof value === 'number' && value >= low && value <= high;
    if (!values.name || values.name.length > 100) return res.status(400).send({ error: 'Enter a name of up to 100 characters' });
    if (!Object.hasOwn(KINDS, kind)) return res.status(400).send({ error: 'Choose a type' });
    if (!between(mg, 0, 1000)) return res.status(400).send({ error: 'The caffeine must be 0 to 1000 mg' });
    if (!between(oz, 0.5, MAX_OUNCES)) return res.status(400).send({ error: `The size must be 0.5 to ${MAX_OUNCES} ounces` });
    if (id) {
        const drink = await db.CaffeineDrink.findByPk(positiveInt(id));
        if (!drink) return res.status(404).send({ error: 'That drink is gone. Someone may have deleted it' });
        await drink.update(values);
    } else {
        await db.CaffeineDrink.create(values);
    }
    res.send(await staffData(req.session));
});

server.post('/api/admin/caffeine/drinks/:id/delete', async (req, res) => {
    await db.CaffeineDrink.destroy({ where: { id: positiveInt(req.params.id) } });
    res.send(await staffData(req.session));
});

// Clears someone's log at this event, for jokers.
server.post('/api/admin/caffeine/people/:id/reset', async (req, res) => {
    await db.CaffeineEntry.destroy({ where: { user_id: positiveInt(req.params.id), gathering_id: req.session.gatheringID } });
    res.send(await staffData(req.session));
});
