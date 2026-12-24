const express = require('express');
const db = require('../database');
const { isOn } = require('../../lib/features');
const { scriptJSON, positiveInt } = require('../../lib/util');
const { dueTickets } = require('../../lib/door');
const { ticketTypes, giveTicket, takeBack } = require('../../lib/tickets');
const { notDeleted } = require('../../lib/delete_data');
const { buildHeaderMenu } = require('../partials/header_menu');
const { buildFooter } = require('../partials/footer');

const server = module.exports = express.Router();

// Everyone who ever logged in, with what admins need to know. Tickets, seats and roles are those of the event in view.
async function listUsers(gathering_id) {
    const here = { where: { gathering_id } };
    const [users, links, bans, tickets, admins, staff, seats, rooms, orders, players, tournaments, refunds, given, types, unpaid, due] = await Promise.all([
        db.User.findAll({ where: await notDeleted(), order: [['id', 'ASC']] }),
        db.DiscordLink.findAll(),
        db.SteamBan.findAll({ order: [['id', 'DESC']] }),
        db.GatheringTicket.findAll(),
        db.GatheringAdmin.findAll(here),
        db.GatheringStaff.findAll(here),
        db.SeatingSeatUsers.findAll(here),
        db.SeatingRoom.findAll(here),
        db.StoreOrder.findAll({ where: { paid: true } }),
        db.TournamentPlayer.findAll(),
        db.Tournament.findAll(here),
        db.StoreRefund.findAll({ where: { status: 'completed' } }),
        db.GivenTicket.findAll(),
        ticketTypes(gathering_id),
        db.StoreOrderDoor.findAll({ where: { paid_at: null } }),
        dueTickets(gathering_id),
    ]);
    const byUser = (list) => Map.groupBy(list, (entry) => Number(entry.user_id));
    const [linkOf, ticketsOf, adminOf, staffOf, ordersOf, playsOf] = [links, tickets, admins, staff, orders, players].map(byUser);
    const seatOf = new Map(seats.map((seat) => [seat.ticket_id, seat]));
    const givenBy = new Map(given.map((entry) => [entry.ticket_id, entry.given_by]));
    const owed = new Set(unpaid.map((row) => row.order_id));
    const names = new Map(users.map((user) => [user.id, user.name]));
    const refunded = (order) => refunds.filter((refund) => refund.order_id === order.id).reduce((sum, refund) => sum + refund.cents, 0);

    const people = users.map((user) => {
        const [link] = linkOf.get(user.id) || [];
        const all = ticketsOf.get(user.id) || [];
        const held = all.filter((ticket) => ticket.gathering_id === gathering_id);
        const paid = (ordersOf.get(user.id) || []).filter((order) => !owed.has(order.id));
        return {
            id: user.id,
            name: user.name,
            avatar: user.steamAvatar,
            steam_id: user.steamID,
            since: user.createdAt,
            role: user.superAdmin ? 'Super Admin' : adminOf.has(user.id) ? 'Admin' : staffOf.has(user.id) ? 'Staff' : null,
            discord: link ? { name: link.name, may_move: Boolean(link.may_move) } : null,
            tickets: held.map((ticket) => {
                const seat = seatOf.get(ticket.id);
                const room = seat && rooms.find((entry) => entry.id === seat.room_id);
                return { id: ticket.id, given: givenBy.has(ticket.id), by: names.get(givenBy.get(ticket.id)) || null, due: due.has(ticket.id), checked_in: Boolean(ticket.checked_in), seat: room ? `${room.name}, ${seat.x} x ${seat.y}` : null };
            }),
            events: new Set(all.map((ticket) => ticket.gathering_id)).size,
            orders: paid.length,
            cents: paid.reduce((sum, order) => sum + Math.round((order.total || 0) * 100) - refunded(order), 0),
            tournaments: (playsOf.get(user.id) || []).map((player) => tournaments.find((entry) => entry.id === player.tournament_id)?.name).filter(Boolean),
        };
    });
    return { people, types: types.map(({ id, name, quantity_left }) => ({ id, name, left: isOn('store') ? quantity_left : null })), bans: bans.map((ban) => ({ steam_id: ban.steam_id, reason: ban.reason, by: names.get(ban.banned_by) || null, date: ban.createdAt })) };
}

server.get('/admin/users', async (req, res) => {
    const { session } = req;
    if (!session.isAdmin) return res.redirect('/');
    res.render('admin_users', {
        layout: 'main',
        page_title: session.gatheringName,
        gatheringName: session.gatheringName,
        user_dropdown: buildHeaderMenu(req, res),
        footer: buildFooter(req, res),
        cartID: session.orderID,
        cartCount: session.orderCount,
        usersJSON: scriptJSON({ ...await listUsers(session.gatheringID), me: { id: session.siteUID, superAdmin: session.isSuperAdmin } }),
    });
});

server.use('/api/admin/users', (req, res, next) => {
    if (!req.session.isAdmin) return res.status(403).send({ error: 'Admins only' });
    next();
});

// Gives someone a ticket for the event in view, or takes back one that was given. Only takes JSON, because other sites can't send that with someone's login.
const changeTicket = (action) => async (req, res) => {
    if (!req.is('json')) return res.status(400).send({ error: 'Send this as JSON' });
    try {
        await action(req.session, req.body);
        res.send(await listUsers(req.session.gatheringID));
    } catch (error) {
        if (!error.forVisitor) throw error;
        res.status(error.status).send({ error: error.message });
    }
};
server.post('/api/admin/users/ticket', changeTicket(async ({ gatheringID, siteUID }, { user_id, item_id }) => {
    const ticket = await giveTicket({ gathering_id: gatheringID, user_id: positiveInt(user_id), item_id: positiveInt(item_id), given_by: siteUID });
    console.log(`User ${siteUID} gave ticket ${ticket.id} to user ${ticket.user_id}`);
}));
server.post('/api/admin/users/ticket/back', changeTicket(async ({ gatheringID, siteUID }, { ticket_id }) => {
    await takeBack(gatheringID, positiveInt(ticket_id));
    console.log(`User ${siteUID} took back ticket ${ticket_id}`);
}));

// Accepts a Steam ID, or the address of a profile that has it. Returns null for anything else.
const readSteamID = (value) => /^(?:https?:\/\/steamcommunity\.com\/profiles\/)?(7656119\d{10})\/?$/.exec(String(value ?? '').trim())?.[1] || null;

// Bans a user by "user_id", or any Steam account by "steam_id".
server.post('/api/admin/users/ban', async (req, res) => {
    const { user_id, steam_id, reason } = req.body || {};
    const text = typeof reason === 'string' ? reason.trim() : '';
    if (text.length > 200) return res.status(400).send({ error: 'The reason can be up to 200 characters' });
    const id = user_id ? (await db.User.findByPk(positiveInt(user_id)))?.steamID : readSteamID(steam_id);
    if (!id) return res.status(400).send({ error: 'Enter a Steam ID of 17 digits, or a profile address that ends in one' });
    const user = await db.User.findOne({ where: { steamID: id } });
    if (user?.id === req.session.siteUID) return res.status(400).send({ error: "You can't ban yourself" });
    if (user?.superAdmin) return res.status(400).send({ error: "Super admins can't be banned" });
    // Admins of an event can't lock each other out.
    if (user && !req.session.isSuperAdmin && await db.GatheringAdmin.count({ where: { user_id: user.id, gathering_id: req.session.gatheringID } })) {
        return res.status(403).send({ error: 'Only a super admin can ban an admin' });
    }
    const [ban, created] = await db.SteamBan.findOrCreate({ where: { steam_id: id }, defaults: { reason: text, banned_by: req.session.siteUID } });
    if (!created) await ban.update({ reason: text });
    console.log(`User ${req.session.siteUID} banned Steam ID ${id}`);
    res.send(await listUsers(req.session.gatheringID));
});

server.post('/api/admin/users/unban', async (req, res) => {
    const steam_id = String(req.body?.steam_id ?? '');
    if (await db.SteamBan.destroy({ where: { steam_id } })) console.log(`User ${req.session.siteUID} lifted the ban of Steam ID ${steam_id}`);
    res.send(await listUsers(req.session.gatheringID));
});
