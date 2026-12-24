// The events someone goes to, or went to.
const db = require('../routes/database');

const isOver = ({ date_stop }) => Boolean(date_stop && date_stop < new Date());
const groupBy = (list, key) => {
    const groups = new Map();
    for (const entry of list) groups.set(entry[key], [...(groups.get(entry[key]) || []), entry]);
    return groups;
};

// The events someone has a ticket for or helps at, newest first: { upcoming, past }.
// Tickets from the oldest events are gone, but who sat where is still known.
async function listEvents(userID) {
    const where = { user_id: userID };
    const tickets = groupBy(await db.GatheringTicket.findAll({ where, order: [['id', 'ASC']] }), 'gathering_id');
    const admin = new Set((await db.GatheringAdmin.findAll({ where })).map((role) => role.gathering_id));
    const staff = new Set((await db.GatheringStaff.findAll({ where })).map((role) => role.gathering_id));
    const satAt = new Set((await db.SeatingSeatUsers.findAll({ where: { user_id: String(userID) } })).map((seat) => seat.gathering_id));
    const gatherings = await db.Gathering.findAll({
        where: { id: [...new Set([...tickets.keys(), ...admin, ...staff, ...satAt])] },
        order: [['date_start', 'DESC'], ['id', 'DESC']],
    });
    const ticketIDs = [...tickets.values()].flat().map((ticket) => ticket.id);
    const seats = new Map((await db.SeatingSeatUsers.findAll({ where: { ticket_id: ticketIDs } })).map((seat) => [seat.ticket_id, seat]));
    const rooms = new Map((await db.SeatingRoom.findAll({ where: { id: [...seats.values()].map((seat) => seat.room_id) } })).map((room) => [room.id, room.name]));

    const events = gatherings.map((gathering) => {
        const held = (tickets.get(gathering.id) || []).map((ticket) => {
            const seat = seats.get(ticket.id);
            return {
                id: ticket.id,
                checked_in: Boolean(ticket.checked_in),
                seat: seat && rooms.has(seat.room_id) ? `${rooms.get(seat.room_id)}, ${seat.x} x ${seat.y}` : null,
            };
        });
        const role = admin.has(gathering.id) ? 'Admin' : staff.has(gathering.id) ? 'Staff' : null;
        return {
            id: gathering.id,
            name: gathering.name,
            visible: gathering.visible,
            date_start: gathering.date_start,
            date_stop: gathering.date_stop,
            place: [gathering.city, gathering.state].filter(Boolean).join(', '),
            over: isOver(gathering),
            tickets: held,
            severalTickets: held.length > 1,
            role,
            had: held.length > 0 || satAt.has(gathering.id),
            // A seat without a ticket is from before check-ins were kept.
            attended: Boolean(role) || (held.length ? held.some((ticket) => ticket.checked_in) : satAt.has(gathering.id)),
        };
    });
    return {
        // A hidden event that hasn't happened yet is still being planned, so don't give it away.
        upcoming: events.filter((event) => !event.over && event.visible).reverse(),
        past: events.filter((event) => event.over),
    };
}

module.exports = { isOver, groupBy, listEvents };
