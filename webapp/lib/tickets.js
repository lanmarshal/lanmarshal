// Tickets that admins give to people, without an order. Also cancels tickets, which refunds do too.
const { randomUUID } = require('node:crypto');
const db = require('../routes/database');
const { isOn } = require('./features');
const { retractVotes } = require('./scores');
const { refuse, inTurn } = require('./signup');

// The kinds of tickets for an event, which are items in the store. Rooms can ask for one of these. While the store is off, nobody can
// add one there, so then the site makes one itself.
async function ticketTypes(gathering_id) {
    const find = () => db.StoreItem.findAll({ where: { gathering_id: [0, gathering_id], is_seat: true }, order: [['id', 'ASC']] });
    const types = await find();
    if (types.length || isOn('store') || !gathering_id) return types;
    return inTurn(async () => {
        if (!(await find()).length) {
            await db.StoreItem.create({ gathering_id, name: 'Ticket', description: '', base_price: 0, image: '/images/lanparty.png', is_seat: true, visible: false, locked: false, quantity_start: 0, quantity_left: 0 });
        }
        return find();
    });
}

// Gives someone a ticket. While the store is on, it is one less to sell.
async function giveTicket({ gathering_id, user_id, item_id, given_by }) {
    const type = (await ticketTypes(gathering_id)).find((item) => item.id === item_id);
    if (!type) throw refuse(400, 'Choose a kind of ticket');
    if (!await db.User.count({ where: { id: user_id } }) || await db.DeletedUser.count({ where: { user_id } })) throw refuse(404, 'That person is gone. Refresh the page');
    const counted = isOn('store');
    return inTurn(() => db.sequelize.transaction(async (transaction) => {
        if (counted) {
            await type.reload({ transaction });
            if (type.quantity_left < 1) throw refuse(409, 'None of these are left. Raise the amount in the Store Manager first');
            await type.decrement('quantity_left', { transaction });
        }
        const ticket = await db.GatheringTicket.create({ user_id, gathering_id, item_id, seats: 1, checked_in: false, ticket_uuid: randomUUID() }, { transaction });
        await db.GivenTicket.create({ ticket_id: ticket.id, given_by, counted }, { transaction });
        return ticket;
    }));
}

// Removes tickets, frees their seats and puts them back on sale.
async function cancelTickets(tickets) {
    const ids = tickets.map((ticket) => ticket.id);
    await db.sequelize.transaction(async (transaction) => {
        const free = new Set((await db.GivenTicket.findAll({ where: { ticket_id: ids, counted: false }, transaction })).map((given) => given.ticket_id));
        await db.SeatingSeatUsers.destroy({ where: { ticket_id: ids }, transaction });
        await db.GatheringTicket.destroy({ where: { id: ids }, transaction });
        await db.GivenTicket.destroy({ where: { ticket_id: ids }, transaction });
        for (const ticket of tickets) if (!free.has(ticket.id)) await db.StoreItem.increment('quantity_left', { by: 1, where: { id: ticket.item_id }, transaction });
    });
    await inTurn(() => retractVotes(tickets.map((ticket) => ticket.user_id)));
}

// Takes back a ticket that was given. One that was bought needs a refund instead.
async function takeBack(gathering_id, id) {
    const ticket = await db.GatheringTicket.findOne({ where: { id, gathering_id } });
    if (!ticket) throw refuse(404, 'That ticket is gone. Refresh the page');
    if (!await db.GivenTicket.count({ where: { ticket_id: ticket.id } })) throw refuse(400, 'This ticket was bought. Cancel or refund its order in Sales');
    await cancelTickets([ticket]);
}

module.exports = { ticketTypes, giveTicket, cancelTickets, takeBack };
