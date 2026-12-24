const express = require('express');
const db = require('../database');
const { cancelReservation } = require('../../lib/door');
const { scriptJSON, positiveInt } = require('../../lib/util');
const { isOver, groupBy, listEvents } = require('../../lib/events');
const { requestOf } = require('../../lib/delete_data');
const { computersOf } = require('../../lib/computers');
const { formatCents } = require('../../lib/pricing');
const { favorites } = require('../../lib/caffeine');
const { isOn } = require('../../lib/features');
const { canLink } = require('../../lib/discord');
const discordRooms = require('../../lib/discord_rooms');
const { tournamentsOf } = require('../../lib/tournaments');
const { policyStates } = require('../../lib/policy');
const { buildHeaderMenu } = require('../partials/header_menu');
const { buildFooter } = require('../partials/footer');

const server = module.exports = express.Router();

// Cancels someone's own reservation that they were going to pay at the door.
server.post('/api/profile/orders/:id/cancel', async (req, res) => {
    if (!req.is('json')) return res.status(400).send({ error: 'Send this as JSON' }); // other sites can't send that with someone's login
    const { siteUID } = req.session;
    const id = positiveInt(req.params.id);
    const order = id && siteUID ? await db.StoreOrder.findOne({ where: { id, user_id: siteUID, payment_type: 'door' } }) : null;
    if (!order) return res.status(404).send({ error: 'That order is gone. Refresh the page' });
    try {
        await cancelReservation(order);
        console.log(`User ${siteUID} cancelled their reservation ${id}`);
        res.send({});
    } catch (error) {
        if (!error.forVisitor) throw error;
        res.status(error.status).send({ error: error.message });
    }
});

const money = (cents) => `$${formatCents(cents)}`;
// What someone has bought, newest first.
async function listOrders(userID) {
    const orders = await db.StoreOrder.findAll({ where: { user_id: userID, paid: true }, order: [['id', 'DESC']] });
    const where = { order_id: orders.map((order) => order.id) };
    const lines = groupBy(await db.StoreOrderDetailLine.findAll({ where, order: [['id', 'ASC']] }), 'order_id');
    const refunds = groupBy(await db.StoreRefund.findAll({ where: { ...where, status: ['completed', 'pending'] } }), 'order_id');
    const items = new Map((await db.StoreItem.findAll({ attributes: ['id', 'name'] })).map((item) => [item.id, item.name]));
    const unpaid = new Set((await db.StoreOrderDoor.findAll({ where: { ...where, paid_at: null } })).map((row) => row.order_id));
    const events = new Map((await db.Gathering.findAll({ attributes: ['id', 'name', 'date_stop'] })).map((gathering) => [gathering.id, gathering]));
    return orders.map((order) => {
        const refunded = (refunds.get(order.id) || []).reduce((sum, refund) => sum + refund.cents, 0);
        return {
            id: order.id,
            date: order.paid_date || order.updatedAt,
            event: events.get(order.gathering_id)?.name,
            past: !events.has(order.gathering_id) || isOver(events.get(order.gathering_id)), // also when the event was deleted
            items: (lines.get(order.id) || []).map((line) => `${line.quantity} × ${items.get(line.item_id) || 'An item that is no longer listed'}`),
            total: order.total == null ? null : money(Math.round(order.total * 100)),
            refunded: refunded ? money(refunded) : null,
            due: unpaid.has(order.id),
        };
    });
}

// What to say about tournaments without a winner, once their event is over.
const NEVER_ENDED = { 'In progress': 'Not finished', 'Signed up': 'Never started' };

// The events whose caffeine log and tournaments may be shown, newest first. Leaves out hidden ones that are still being planned.
async function shownEvents() {
    const gatherings = await db.Gathering.findAll({ attributes: ['id', 'name', 'visible', 'date_start', 'date_stop'], order: [['date_start', 'DESC'], ['id', 'DESC']] });
    return gatherings.filter((gathering) => gathering.visible || isOver(gathering));
}

// What someone drank at each event, or null if they never logged anything.
async function caffeineHistory(userID, events) {
    const entries = groupBy(await db.CaffeineEntry.findAll({ where: { user_id: userID }, order: [['id', 'DESC']] }), 'gathering_id');
    const add = (list, key) => list.reduce((sum, entry) => sum + entry[key], 0);
    const history = events.filter((event) => entries.has(event.id)).map((event) => {
        const own = entries.get(event.id);
        return {
            name: event.name,
            past: isOver(event),
            mg: add(own, 'mg'),
            drinks: add(own, 'quantity'),
            entries: own.map(({ name, oz, quantity, mg, createdAt }) => ({ name, quantity, mg, createdAt, oz: Number(oz.toFixed(1)) })),
        };
    });
    if (!history.length) return null;
    const [favorite] = favorites(history.flatMap((event) => event.entries), 1);
    return { current: history.filter((event) => !event.past), past: history.filter((event) => event.past), mg: add(history, 'mg').toLocaleString('en-US'), drinks: add(history, 'drinks'), favorite: favorite.name };
}

server.get('/profile', async (req, res) => {
    const user = req.session.siteUID ? await db.User.findByPk(req.session.siteUID) : null;
    if (!user) return res.redirect('/');

    const { upcoming, past } = await listEvents(user.id);
    const events = await shownEvents();
    const eventOf = new Map(events.map((event) => [event.id, event]));
    const tournaments = (isOn('tournaments') ? await tournamentsOf(user.id, [...eventOf.keys()]) : []).map((tournament) => {
        const event = eventOf.get(tournament.gathering_id);
        const past = isOver(event);
        return { ...tournament, event: event.name, past, hasPage: event.id === req.session.gatheringID || (tournament.started && past) };
    });
    const orders = await listOrders(user.id);
    const { isSuperAdmin, isAdmin, isStaff, discordProblem } = req.session;
    delete req.session.discordProblem; // shown once
    res.render('profile', {
        layout: 'main',
        page_title: req.session.gatheringName,
        gatheringName: req.session.gatheringName,
        user_dropdown: buildHeaderMenu(req, res),
        footer: buildFooter(req, res),
        cartID: req.session.orderID,
        cartCount: req.session.orderCount,
        name: user.name,
        avatar: user.steamAvatar,
        steamID: user.steamID,
        joined: user.createdAt,
        role: isSuperAdmin ? 'Super Admin' : isAdmin ? 'Admin' : isStaff ? 'Staff' : null,
        upcoming,
        past,
        computersJSON: scriptJSON(await computersOf(user.id)),
        attended: past.filter((event) => event.attended).length,
        ticketCount: upcoming.reduce((sum, event) => sum + event.tickets.length, 0),
        currentID: req.session.gatheringID,
        needsWaiver: (await policyStates(req.session.gatheringID, user.id))(user.id).minor === 'waiting',
        deletion: await requestOf(user),
        canLink: canLink(),
        discord: (await db.DiscordLink.findOne({ where: { user_id: user.id } }))?.toJSON(),
        discordProblem,
        hasBot: discordRooms.available() && isOn('tournaments'), // without it, linking does nothing yet
        tournaments: tournaments.filter((tournament) => !tournament.past),
        pastTournaments: tournaments.filter((tournament) => tournament.past)
            .map((tournament) => ({ ...tournament, result: { ...tournament.result, text: NEVER_ENDED[tournament.result.text] || tournament.result.text } })),
        caffeine: isOn('caffeine') ? await caffeineHistory(user.id, events) : null,
        orders: orders.filter((order) => !order.past),
        pastOrders: orders.filter((order) => order.past),
    });
});
