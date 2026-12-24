const express = require('express');
const db = require('../database');
const { buildHeaderMenu } = require('../partials/header_menu');
const { buildFooter } = require('../partials/footer');
const { policyStates, saveWaiver, agreeInPerson, undoInPerson } = require('../../lib/policy');
const { isJPEG, addPhoto } = require('../../lib/waiver_files');
const { takePayment, dueTickets } = require('../../lib/door');
const { positiveInt, scriptJSON } = require('../../lib/util');

const server = module.exports = express.Router();

db.GatheringTicket.belongsTo(db.User, { foreignKey: 'user_id' });
db.User.hasMany(db.GatheringTicket, { foreignKey: 'user_id' });

// The names people paid with on PayPal at this event, as a Map of user ID to names. Private, so only for staff.
// Someone who was given a ticket has none, because the buyer's name wouldn't be theirs.
async function payerNames(gatheringID) {
    const orders = await db.StoreOrder.findAll({
        attributes: ['user_id', 'payer_first_name', 'payer_last_name'],
        where: { gathering_id: gatheringID, paid: true, payment_type: 'paypal' },
        order: [['id', 'ASC']],
    });
    const names = new Map();
    for (const order of orders) {
        const name = [order.payer_first_name, order.payer_last_name].filter(Boolean).join(' ').trim();
        if (name) names.set(order.user_id, (names.get(order.user_id) || new Set()).add(name));
    }
    return names;
}

// This event's tickets, sorted by name, with whose they are and their seat,
// such as { room: 'Main', x: 0, y: 3 }, or null if no seat is picked yet.
async function listTickets(gatheringID) {
    const where = { gathering_id: gatheringID };
    const tickets = await db.GatheringTicket.findAll({ where, include: { model: db.User, attributes: ['id', 'name', 'steamID', 'steamAvatar'] } });
    const seats = new Map((await db.SeatingSeatUsers.findAll({ where })).map((seat) => [seat.ticket_id, seat]));
    const rooms = new Map((await db.SeatingRoom.findAll({ where })).map((room) => [room.id, room.name]));
    const items = new Map((await db.StoreItem.findAll({ attributes: ['id', 'name'] })).map((item) => [item.id, item.name]));
    const names = await payerNames(gatheringID);
    const due = await dueTickets(gatheringID);
    const stateOf = await policyStates(gatheringID);
    const photos = new Map();
    for (const { user_id } of await db.WaiverPhoto.findAll({ attributes: ['user_id'], where })) photos.set(user_id, (photos.get(user_id) || 0) + 1);
    return tickets.map((ticket) => {
        const seat = seats.get(ticket.id);
        return {
            id: ticket.id,
            item: items.get(ticket.item_id) || null,
            checked_in: Boolean(ticket.checked_in),
            due: due.get(ticket.id) || null, // the reservation it is from, while that isn't paid
            seat: seat && rooms.has(seat.room_id) ? { room: rooms.get(seat.room_id), x: seat.x, y: seat.y } : null,
            user: {
                ...(ticket.user?.toJSON() || { id: ticket.user_id, name: 'Deleted user' }),
                ...stateOf(ticket.user_id), // noPolicy and minor
                photos: photos.get(ticket.user_id) || 0, // how many there are of their waiver. Only super admins can open them
                payer: [...(names.get(ticket.user_id) || [])].join(', ') || null,
            },
        };
    }).sort((a, b) => String(a.user.name).localeCompare(String(b.user.name)) || a.id - b.id);
}

server.get('/admin/checkin', async (req, res) => {
    if (!req.session.isStaff) return res.redirect('/');

    res.render('admin_checkin', {
        layout: 'main',
        page_title: req.session.gatheringName,
        gatheringName: req.session.gatheringName,
        user_dropdown: buildHeaderMenu(req, res),
        footer: buildFooter(req, res),
        cartID: req.session.orderID,
        cartCount: req.session.orderCount,
        tickets: scriptJSON(await listTickets(req.session.gatheringID)),
    });
});

// Small window showing where a ticket's seat is in its room.
server.get('/admin/checkin/seat/:ticketID', async (req, res) => {
    if (!req.session.isStaff) return res.redirect('/');

    const found = await db.SeatingSeatUsers.findOne({ where: { ticket_id: req.params.ticketID } });
    const room = found && await db.SeatingRoom.findByPk(found.room_id);
    if (!room) return res.status(404).send('This ticket has no seat.');

    const at = (list) => new Map(list.map((entry) => [`${entry.x},${entry.y}`, entry]));
    const seats = at(await db.SeatingSeats.findAll({ where: { room_id: room.id } }));
    const people = at(await db.SeatingSeatUsers.findAll({ where: { room_id: room.id } }));

    // Room sizes are in feet and each square is 3 feet, as on the seating chart.
    const rows = [];
    for (let x = 0; x < Math.ceil(room.room_height / 3); x++) {
        const row = [];
        for (let y = 0; y < Math.ceil(room.room_width / 3); y++) {
            const seat = seats.get(`${x},${y}`);
            const person = people.get(`${x},${y}`);
            let classes = '';
            if (seat) classes = seat.sittable ? (seat.staff ? 'staff' : 'sittable') : 'nosit';
            if (person) classes = seat?.staff ? 'satstaff' : 'satperson';
            if (x === found.x && y === found.y) classes += ' found';
            row.push({ classes, title: person ? `${x} x ${y} - ${person.user_handle}` : `${x} x ${y}` });
        }
        rows.push(row);
    }

    res.render('admin_checkin_seat', {
        layout: false,
        userName: found.user_handle,
        roomName: room.name,
        x: found.x,
        y: found.y,
        rows,
    });
});

// Lets the page keep up with other desks.
server.get('/admin/checkindata', async (req, res) => {
    if (!req.session.isStaff) return res.status(403).send('Staff only');
    res.send({ tickets: await listTickets(req.session.gatheringID) });
});

// Checks tickets in, or undoes it. Replies with the tickets that changed, which leaves out
// any that another desk got to first.
server.post('/api/admin/checkin', async (req, res) => {
    if (!req.session.isStaff) return res.status(403).send('Staff only');
    const { tickets, checked_in } = req.body || {};
    const ids = Array.isArray(tickets) ? [...new Set(tickets.map(positiveInt))] : [];
    if (!ids.length || ids.includes(null) || typeof checked_in !== 'boolean') return res.status(400).send('Choose at least one ticket');

    const found = await db.GatheringTicket.findAll({ where: { id: ids, gathering_id: req.session.gatheringID } });
    if (found.length < ids.length) return res.status(400).send('One of those tickets is not for this event. Refresh the page and try again');
    if (checked_in) {
        const stateOf = await policyStates(req.session.gatheringID);
        const minors = found.filter((ticket) => stateOf(ticket.user_id).minor === 'waiting');
        if (minors.length) return res.status(400).send('Anyone under 18 needs a signed waiver before you can check them in');
    }
    const changed = found.filter((ticket) => Boolean(ticket.checked_in) !== checked_in).map((ticket) => ticket.id);
    await db.GatheringTicket.update({ checked_in }, { where: { id: changed } });
    res.send({ changed });
});

// Notes that someone paid at the door for what they reserved. Admins can undo that in Sales.
server.post('/api/admin/checkin/paid', async (req, res) => {
    if (!req.session.isStaff) return res.status(403).send('Staff only');
    if (!req.is('json')) return res.status(400).send('Send this as JSON');
    const { gatheringID, siteUID } = req.session;
    try {
        const order = await takePayment(gatheringID, positiveInt(req.body.order), String(req.body.method), siteUID);
        console.log(`User ${siteUID} took $${order.total.toFixed(2)} for order ${order.id} at the door (${req.body.method})`);
    } catch (error) {
        if (!error.forVisitor) throw error;
        return res.status(400).send(error.message);
    }
    res.send({ tickets: await listTickets(gatheringID) });
});

// Marks the paper waiver of someone with a ticket as received, or takes that back. "adult" is for someone who said
// they are under 18 by mistake, and "minor" for someone who tells staff that they are.
const waiverActions = {
    received: (staffID) => ({ received_by: staffID, received_at: new Date() }),
    undo: () => ({ received_by: null, received_at: null }),
    adult: () => ({ under_18: false }),
    minor: () => ({ under_18: true }),
};
server.post('/api/admin/checkin/waiver', async (req, res) => {
    if (!req.session.isStaff) return res.status(403).send('Staff only');
    const { gatheringID, siteUID } = req.session;
    const user_id = positiveInt(req.body?.user_id);
    const action = String(req.body?.action);
    if (!Object.hasOwn(waiverActions, action)) return res.status(400).send('Unknown action');
    if (!user_id || !await db.GatheringTicket.count({ where: { gathering_id: gatheringID, user_id } })) return res.status(400).send('They have no ticket for this event. Refresh the page and try again');
    await saveWaiver(gatheringID, user_id, waiverActions[action](siteUID));
    res.send({ tickets: await listTickets(gatheringID) });
});

// Saves a photo of someone's signed waiver, which also marks it as received.
const MAX_PHOTOS = 10;
server.post('/api/admin/checkin/photo', async (req, res) => {
    if (!req.session.isStaff) return res.status(403).send('Staff only');
    const { gatheringID: gathering_id, siteUID } = req.session;
    const user_id = positiveInt(req.body?.user_id);
    const photo = req.files?.photo;
    if (!await isJPEG(photo)) return res.status(400).send('That photo could not be used. Try again');
    if (!user_id || !await db.GatheringTicket.count({ where: { gathering_id, user_id } })) return res.status(400).send('They have no ticket for this event. Refresh the page and try again');
    if (await db.WaiverPhoto.count({ where: { gathering_id, user_id } }) >= MAX_PHOTOS) return res.status(400).send(`There can be up to ${MAX_PHOTOS} photos of one waiver`);
    await addPhoto(photo, { gathering_id, user_id, created_by: siteUID });
    const waiver = await db.Waiver.findOne({ where: { gathering_id, user_id } });
    if (!waiver?.received_at) await saveWaiver(gathering_id, user_id, waiverActions.received(siteUID));
    res.send({ tickets: await listTickets(gathering_id) });
});

// Writes down that someone who is 18 or older agreed to the policy when staff asked, or takes that back.
// Who asked is only shown to super admins, in Event Policy.
server.post('/api/admin/checkin/agreed', async (req, res) => {
    if (!req.session.isStaff) return res.status(403).send('Staff only');
    const { gatheringID, siteUID } = req.session;
    const user_id = positiveInt(req.body?.user_id);
    const { agreed } = req.body || {};
    if (typeof agreed !== 'boolean') return res.status(400).send('Choose whether they agreed');
    if (!user_id || !await db.GatheringTicket.count({ where: { gathering_id: gatheringID, user_id } })) return res.status(400).send('They have no ticket for this event. Refresh the page and try again');
    if (!agreed) {
        await undoInPerson(gatheringID, user_id, siteUID);
    } else {
        if ((await policyStates(gatheringID, user_id))(user_id).minor === 'waiting') return res.status(400).send('They are under 18, so they need a signed waiver');
        await agreeInPerson(gatheringID, user_id, siteUID);
    }
    res.send({ tickets: await listTickets(gatheringID) });
});
