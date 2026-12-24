const express = require('express');
const { Op } = require('sequelize');
const db = require('../database');
const { isOn } = require('../../lib/features');
const { ticketTypes } = require('../../lib/tickets');
const { scriptJSON, parseDate, positiveInt } = require('../../lib/util');
const { hashPassword, checkPassword } = require('../../lib/password');
const { favorites } = require('../../lib/caffeine');
const { sharedComputers } = require('../../lib/computers');
const { tournamentsOf } = require('../../lib/tournaments');
const { retractVotes } = require('../../lib/scores');
const { inTurn } = require('../../lib/signup');
const { notDeleted } = require('../../lib/delete_data');
const { buildHeaderMenu } = require('../partials/header_menu');
const { buildFooter } = require('../partials/footer');

const server = module.exports = express.Router();

server.get('/seating/manage_activate', (req, res) => {
    if (req.session.isSuperAdmin) req.session.seatManagerOn = true;
    res.redirect('/seating');
});

server.get('/seating/manage_deactivate', (req, res) => {
    req.session.seatManagerOn = false;
    res.redirect('/seating');
});

const seatKinds = {
    sittable: { sittable: true, staff: false },
    staff: { sittable: true, staff: true },
    nosit: { sittable: false, staff: false },
};

// Clicks in the room template editor.
async function editTemplate({ action, room_id, row, col }) {
    const seat = { room_id, x: row, y: col };
    if (!seatKinds[action] && action !== 'delete') return;
    await db.SeatingRoomTemplateSeat.destroy({ where: seat });
    if (seatKinds[action]) await db.SeatingRoomTemplateSeat.create({ ...seat, ...seatKinds[action] });
}

// Changes to a real room while managing rooms. Returns an error message, or null.
async function editRoom({ action, room_id, x, y }, gatheringID) {
    const kinds = {
        SAmakeSeat: seatKinds.sittable,
        SAmakeStaffSeat: seatKinds.staff,
        SAmakeNonsittableSeat: seatKinds.nosit,
    };
    if (action !== 'SAclearSeat' && action !== 'SAdeleteSeat' && !kinds[action]) return 'Unknown action';
    // The page may have been left open while switching to another event.
    if (!await db.SeatingRoom.findOne({ where: { id: room_id, gathering_id: gatheringID } })) return 'That room is not at this event. Refresh the page';

    const where = { room_id, x, y };
    await db.SeatingSeatUsers.destroy({ where });
    if (action === 'SAclearSeat') return null;
    await db.SeatingSeats.destroy({ where });
    if (kinds[action]) await db.SeatingSeats.create({ gathering_id: gatheringID, ...where, ...kinds[action] });
    return null;
}

const isStaffMember = (session) => Boolean(session.isStaff || session.isAdmin || session.isSuperAdmin);

// Gives a ticket, and the seat it is using, to another user. Staff can do this for anyone's ticket
// at their gathering. Returns an error message, or null.
async function transferTicket(session, ticketID, userID) {
    const ticket = await db.GatheringTicket.findByPk(ticketID);
    const isOwner = ticket && session.siteUID && ticket.user_id == session.siteUID;
    const isStaff = ticket && isStaffMember(session) && ticket.gathering_id === session.gatheringID;
    if (!isOwner && !isStaff) return 'That is not your ticket';
    const newUser = await db.User.findByPk(userID);
    if (!newUser) return 'That user does not exist';

    const before = ticket.user_id;
    await db.sequelize.transaction(async (transaction) => {
        await ticket.update({ user_id: newUser.id }, { transaction });
        await db.SeatingSeatUsers.update({
            user_id: newUser.id,
            user_steamid: newUser.steamID,
            user_handle: newUser.name,
            user_avatar: newUser.steamAvatar,
        }, { where: { ticket_id: ticket.id }, transaction });
    });
    await inTurn(() => retractVotes(before)); // the new owner can vote with it
    return null;
}

// A reserved seat needs its password until the reservation ends.
function isReserved(seat) {
    return Boolean(seat.reserved && seat.reserved_password && seat.reserved_password_exipres > new Date());
}

// Seats the visitor, moving them if the ticket is already in use. Returns an error message, or null.
async function takeSeat(session, { room_id, x, y, ticket_id, password }) {
    if (!session.siteUID) return 'Please log in first';
    const room = await db.SeatingRoom.findOne({ where: { id: room_id, gathering_id: session.gatheringID } });
    const seat = room && await db.SeatingSeats.findOne({ where: { room_id: room.id, x, y } });
    if (!seat || !seat.sittable) return 'That is not a seat';
    if (seat.staff && !session.isStaff) return 'That seat is for staff';

    // Rooms without a ticket item are free to sit in, and use ticket 0.
    let ticket = null;
    if (room.ticket_item_id) {
        ticket = await db.GatheringTicket.findOne({
            where: { id: ticket_id, user_id: session.siteUID, gathering_id: session.gatheringID, item_id: room.ticket_item_id },
        });
        if (!ticket) return 'You need a ticket for this room';
    }

    if (isReserved(seat)) {
        if (typeof password !== 'string' || !password) return 'This seat is reserved and needs a password';
        if (!await checkPassword(password, seat.reserved_password)) return 'That password is not correct';
    }

    return db.sequelize.transaction(async (transaction) => {
        const where = { room_id: room.id, x: seat.x, y: seat.y };
        if (await db.SeatingSeatUsers.findOne({ where, transaction })) return 'Someone is already sitting there';
        if (ticket) await db.SeatingSeatUsers.destroy({ where: { ticket_id: ticket.id }, transaction });
        await db.SeatingSeatUsers.create({
            gathering_id: session.gatheringID,
            ...where,
            ticket_id: ticket ? ticket.id : 0,
            user_id: session.siteUID,
            user_steamid: session.steamID,
            user_handle: session.steamHandle,
            user_avatar: session.steamAvatar,
        }, { transaction });
        return null;
    });
}

// Lets staff move someone to another seat. Staff can use reserved and staff seats without a password,
// but the new room must take the same ticket. Returns an error message, or null.
async function moveSomeone(session, { room_id, x, y, user_id, to_room_id, to_x, to_y }) {
    const findRoom = (id) => db.SeatingRoom.findOne({ where: { id, gathering_id: session.gatheringID } });
    const [oldRoom, newRoom] = [await findRoom(room_id), await findRoom(to_room_id)];
    const seat = newRoom && await db.SeatingSeats.findOne({ where: { room_id: newRoom.id, x: to_x, y: to_y } });
    if (!oldRoom || !seat || !seat.sittable) return 'That is not a seat';
    if ((oldRoom.ticket_item_id || null) !== (newRoom.ticket_item_id || null)) return 'That room needs a different ticket';

    return db.sequelize.transaction(async (transaction) => {
        const place = { room_id: newRoom.id, x: seat.x, y: seat.y };
        if (await db.SeatingSeatUsers.findOne({ where: place, transaction })) return 'Someone is already sitting there';
        // Checking who is in the seat avoids moving the wrong person if it changed since the page was loaded.
        const [moved] = await db.SeatingSeatUsers.update(place, {
            where: { room_id: oldRoom.id, x, y, user_id: String(user_id) },
            transaction,
        });
        return moved ? null : 'They are no longer in that seat. Refresh the page and try again';
    });
}

// Puts a password on seats until a date, or removes it. Takes one seat, or a list in "seats".
// Either every seat changes or none do. Returns an error message, or null.
async function reserveSeats(session, body) {
    const { action, password, expires } = body;
    const wanted = Array.isArray(body.seats) ? body.seats : [body];
    if (!wanted.length) return 'Choose at least one seat';
    const key = (seat) => `${seat?.room_id},${seat?.x},${seat?.y}`;
    const sittable = await db.SeatingSeats.findAll({ where: { gathering_id: session.gatheringID, sittable: true } });
    const seatIDs = new Map(sittable.map((seat) => [key(seat), seat.id]));
    const ids = wanted.map((seat) => seatIDs.get(key(seat)));
    if (ids.includes(undefined)) return wanted.length > 1 ? 'One of those is not a seat. Refresh the page and try again' : 'That is not a seat';

    if (action === 'unreserveSeat') {
        await db.SeatingSeats.update({ reserved: false, reserved_password: null, reserved_password_exipres: null }, { where: { id: ids } });
        return null;
    }

    if (typeof password !== 'string' || !password.trim() || password.length > 100) return 'Enter a password of up to 100 characters';
    const until = parseDate(expires);
    if (!until || until <= new Date()) return 'Choose an expiration date that has not passed';
    await db.SeatingSeats.update({
        reserved: true, reserved_password: await hashPassword(password), reserved_password_exipres: until,
    }, { where: { id: ids } });
    return null;
}

async function deleteRoom(id, gatheringID) {
    const room = await db.SeatingRoom.findOne({ where: { id, gathering_id: gatheringID } });
    if (!room) return;
    await db.SeatingSeats.destroy({ where: { room_id: room.id } });
    await db.SeatingSeatUsers.destroy({ where: { room_id: room.id } });
    await room.destroy();
}

async function deleteTemplate(id) {
    await db.SeatingRoomTemplateSeat.destroy({ where: { room_id: id } });
    await db.SeatingRoomTemplate.destroy({ where: { id } });
}

// What Room Management shows: the template being edited, or lists of rooms and templates.
async function managerView(req, res, activeRooms) {
    const templates = await db.getRoomTemplates(req, res);
    const editing = templates.find((template) => template.id === Number(req.query.edit_template));
    if (editing) {
        const seats = await db.getRoomTemplateSeatsRoom(req, res, editing.id);
        return { managing: true, editing: editing.toJSON(), templateSeats: scriptJSON(seats) };
    }
    const seats = (await db.getRoomTemplateSeatsAll(req, res)).filter((seat) => seat.sittable);
    const choices = await ticketChoices(activeRooms, req.session.gatheringID);
    return {
        managing: true,
        templateSeats: '[]',
        ticketChoices: choices,
        templates: templates.map((template) => ({
            ...template.toJSON(),
            seats: seats.filter((seat) => seat.room_id === template.id).length,
        })),
        rooms: activeRooms.map((room) => ({
            ...room.toJSON(),
            ticket: choices.find((choice) => choice.id === room.ticket_item_id)?.label,
        })),
    };
}

async function copyTemplateToRoom(templateID, gatheringID) {
    const template = await db.SeatingRoomTemplate.findByPk(templateID);
    if (!template) return;
    const seats = await db.SeatingRoomTemplateSeat.findAll({ where: { room_id: template.id } });

    const room = await db.SeatingRoom.create({
        name: template.name,
        gathering_id: gatheringID,
        description: template.description,
        notes: template.notes,
        room_height: template.room_height,
        room_width: template.room_width,
    });
    await db.SeatingSeats.bulkCreate(seats.map(({ x, y, sittable, staff }) => (
        { gathering_id: gatheringID, room_id: room.id, x, y, sittable, staff })));
}

// Choices for a room's ticket: this gathering's seat items, including those sold at every gathering (0).
// An item a room already uses is always listed, so saving the room can't silently change it.
async function ticketChoices(rooms, gatheringID) {
    await ticketTypes(gatheringID); // makes one if the store is off
    const isSeatItem = (item) => item.is_seat && [0, gatheringID].includes(item.gathering_id);
    const inUse = rooms.map((room) => room.ticket_item_id).filter(Boolean);
    const items = await db.StoreItem.findAll({
        where: { [Op.or]: [{ is_seat: true, gathering_id: [0, gatheringID] }, { id: inUse }] },
        order: [['name', 'ASC'], ['id', 'ASC']],
    });
    const choices = items.map((item) => ({
        id: item.id,
        label: isSeatItem(item) ? item.name : `${item.name} (not a seat item for this gathering)`,
    }));
    for (const id of new Set(inUse)) {
        if (!items.some((item) => item.id === id)) choices.push({ id, label: `Deleted item #${id}` });
    }
    return choices;
}

// Finds who to transfer a ticket to. Any visitor who is logged in can search, so only a few matches are sent.
server.get('/api/seating/people', async (req, res) => {
    if (!req.session.siteUID) return res.status(403).send({ error: 'Please log in first' });
    const wanted = String(req.query.search || '').trim().toLowerCase();
    if (wanted.length < 2) return res.send({ people: [], more: 0 });

    const users = await db.User.findAll({ attributes: ['id', 'name', 'steamID', 'steamAvatar'], where: await notDeleted() });
    const matches = users
        .filter((user) => String(user.id) !== req.query.except)
        .filter((user) => String(user.name).toLowerCase().includes(wanted) || String(user.steamID) === wanted)
        .sort((a, b) => String(a.name).localeCompare(String(b.name)));
    res.send({ people: matches.slice(0, 8), more: Math.max(matches.length - 8, 0) });
});

// What the card of someone at this event shows: their tournaments and caffeine. Everyone can see these on their own pages too.
// People who are logged in also see the computers that this person shares, if they have a seat here.
server.get('/api/seating/people/:id', async (req, res) => {
    const user_id = positiveInt(req.params.id);
    const gathering_id = req.session.gatheringID;
    if (!user_id) return res.status(404).send({ error: 'Nobody has that ID' });
    const entries = await db.CaffeineEntry.findAll({ where: { user_id, gathering_id }, order: [['id', 'DESC']] });
    const { siteUID, isStaff } = req.session;
    const seated = await db.SeatingSeatUsers.count({ where: { gathering_id, user_id: String(user_id) } });
    const computers = seated ? await sharedComputers(user_id, gathering_id, isStaff) : [];
    const add = (key) => entries.reduce((sum, entry) => sum + entry[key], 0);
    res.send({
        tournaments: (isOn('tournaments') ? await tournamentsOf(user_id, gathering_id) : []).map(({ id, name, unofficial, team, captain, result }) => ({ id, name, unofficial, team, captain, result })),
        caffeine: entries.length && isOn('caffeine') ? { mg: add('mg'), drinks: add('quantity'), favorite: favorites(entries, 1)[0].name } : null,
        computers: siteUID ? computers : [],
        logInForComputers: !siteUID && computers.length > 0,
    });
});

server.post('/api/seating', async (req, res) => {
    const body = req.body || {};

    if (body.action === 'transferTicket') {
        const error = await transferTicket(req.session, body.ticket_id, body.user_id);
        return error ? res.status(400).send(error) : res.send('true');
    }

    if (body.action === 'takeSeat') {
        const error = await takeSeat(req.session, body);
        return error ? res.status(400).send(error) : res.send('true');
    }

    if (body.action === 'reserveSeat' || body.action === 'unreserveSeat') {
        if (!isStaffMember(req.session)) return res.status(403).send('Staff only');
        const error = await reserveSeats(req.session, body);
        return error ? res.status(400).send(error) : res.send('true');
    }

    if (body.action === 'moveSomeone') {
        if (!isStaffMember(req.session)) return res.status(403).send('Staff only');
        const error = await moveSomeone(req.session, body);
        return error ? res.status(400).send(error) : res.send('true');
    }

    if (!req.session.isSuperAdmin) return res.status(403).send('Admins only');
    if (body.type === 'template') {
        await editTemplate(body);
        return res.send('true');
    }
    const error = await editRoom(body, req.session.gatheringID);
    return error ? res.status(400).send(error) : res.send('true');
});

server.get('/seating', async (req, res) => {
    const { query, session } = req;

    if (session.siteUID && query.standFromSteat) {
        await db.SeatingSeatUsers.destroy({
            where: {
                room_id: query.standFromSteatRoom,
                x: query.standFromSteatX,
                y: query.standFromSteatY,
                user_id: String(session.siteUID),
            },
        });
        return res.redirect('/seating');
    }

    session.myTickets = session.siteUID ? scriptJSON(await db.getTicketsForUser(req, res)) : null;
    const activeRooms = await db.getActiveRooms(req, res);
    // The browser only learns whether a seat is reserved and until when, never anything about its password.
    const activeRoomSeats = (await db.getActiveRoomSeats(req, res)).map((seat) => {
        const { reserved_password, reserved_password_exipres, ...details } = seat.toJSON();
        const reserved = isReserved(seat);
        return { ...details, reserved, reserved_until: reserved ? reserved_password_exipres : null };
    });

    const manager = session.isSuperAdmin && session.seatManagerOn ? await managerView(req, res, activeRooms) : {};

    res.locals.session = session;
    res.render('seating', {
        layout: 'main',
        page_title: session.gatheringName,
        gatheringName: session.gatheringName,
        user_dropdown: buildHeaderMenu(req, res),
        footer: buildFooter(req, res),
        ...manager,
        activeRooms: manager.editing ? [] : activeRooms, // only the template is shown while editing one
        roomsJSON: scriptJSON(activeRooms.map(({ id, name, ticket_item_id }) => ({ id, name, ticket_item_id }))),
        activeRoomSeats: scriptJSON(activeRoomSeats),
        activeRoomSeatUsers: scriptJSON(await db.getActiveRoomSeatUsers(req, res)),
        cartID: session.orderID,
        cartCount: session.orderCount,
    });
});

server.post('/seating', async (req, res) => {
    const body = req.body || {};
    if (!req.session.isSuperAdmin) return res.redirect('/seating');

    const details = { name: body.room_name, description: body.room_desc, notes: body.room_note };
    const size = { room_height: body.room_height, room_width: body.room_width };

    if (body.newRoomTemplate) {
        const template = await db.SeatingRoomTemplate.create({ ...details, ...size });
        req.session.seatManagerOn = true; // so its seats can be placed next
        return res.redirect(`/seating?edit_template=${template.id}`);
    }
    if (body.editRoomTemplate) {
        await db.SeatingRoomTemplate.update({ ...details, ...size }, { where: { id: body.room_id } });
    }
    if (body.editActiveRoom) {
        await db.SeatingRoom.update(
            { ...details, ticket_item_id: body.room_ticket || null },
            { where: { id: body.room_id } });
    }
    if (body.templateToRoom) await copyTemplateToRoom(body.room_id, req.session.gatheringID);
    if (body.deleteRoomTemplate) await deleteTemplate(body.room_id);
    if (body.deleteActiveRoom) await deleteRoom(body.room_id, req.session.gatheringID);

    // Return to the template that was being edited, if any.
    const editing = req.query.edit_template;
    res.redirect(editing ? `/seating?edit_template=${encodeURIComponent(editing)}` : '/seating');
});
