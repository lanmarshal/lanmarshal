// Paying at the door: people reserve with their cart, get their tickets right away, and staff take the money at the event.
// Such an order counts as "paid" for the store, because it is finished. Its row in StoreOrderDoor says whether the money is in.
const { Op } = require('sequelize');
const db = require('../routes/database');
const { isOver } = require('./events');
const { isOn } = require('./features');
const { stockUsed } = require('./pricing');
const { retractVotes } = require('./scores');
const settings = require('./settings');
const { refuse, inTurn } = require('./signup');

const METHODS = { cash: 'Cash', other: 'Other' };

// Whether people can reserve for this event now. "Later" is when that starts, if it still has to.
function doorState(event, now = new Date()) {
    const { door_mode: mode } = settings.current();
    if (!event || mode === 'off' || !isOn('store') || isOver(event)) return { open: false, later: null };
    if (mode === 'always') return { open: true, later: null };
    const start = event.date_start && new Date(event.date_start);
    return { open: Boolean(start && start <= now), later: start && start > now ? start : null };
}

// Reserving costs nothing, so there is a limit to what one person can keep from others. Counts what they still have to pay for.
async function checkLimit(user_id, gathering_id, lines) {
    const most = settings.current().door_limit;
    const orders = await db.StoreOrder.findAll({ where: { user_id, gathering_id, payment_type: 'door' } });
    const unpaid = await db.StoreOrderDoor.findAll({ where: { order_id: orders.map((order) => order.id), paid_at: null } });
    const all = [...lines, ...await db.StoreOrderDetailLine.findAll({ where: { order_id: unpaid.map((row) => row.order_id) } })];
    const tickets = new Set((await db.StoreItem.findAll({ where: { id: all.map((line) => line.item_id), is_seat: true } })).map((item) => item.id));
    const count = (wanted) => all.filter((line) => tickets.has(line.item_id) === wanted).reduce((sum, line) => sum + line.quantity, 0);
    if (count(true) > most) throw refuse(409, `You can reserve up to ${most} ${most === 1 ? 'ticket' : 'tickets'} that you haven't paid for yet`);
    if (count(false) > most) throw refuse(409, `You can reserve up to ${most} other ${most === 1 ? 'item' : 'items'} that you haven't paid for yet`);
}

// Notes that the money for an order is in.
async function takePayment(gathering_id, order_id, method, received_by) {
    if (!Object.hasOwn(METHODS, method)) throw refuse(400, 'Choose how they paid');
    const order = order_id && await db.StoreOrder.findOne({ where: { id: order_id, gathering_id, payment_type: 'door' } });
    if (!order) throw refuse(404, 'That reservation is gone. Refresh the page');
    const now = new Date();
    await db.sequelize.transaction(async (transaction) => {
        // Only one desk can do this, and not while it is being cancelled.
        const [changed] = await db.StoreOrderDoor.update({ paid_at: now, method, received_by }, { where: { order_id, paid_at: null }, transaction });
        if (!changed) throw refuse(409, 'That was already paid, maybe at another desk. Refresh the page');
        await order.update({ paid_date: now }, { transaction });
    });
    return order;
}

// For a mistake. Money that was given back is a refund instead.
async function undoPayment(gathering_id, order_id) {
    const order = order_id && await db.StoreOrder.findOne({ where: { id: order_id, gathering_id, payment_type: 'door' } });
    if (!order) throw refuse(404, 'That order is gone. Refresh the page');
    if (await db.StoreRefund.count({ where: { order_id } })) throw refuse(409, 'Money was given back for this order, so it was paid');
    const [changed] = await db.StoreOrderDoor.update({ paid_at: null, method: null, received_by: null }, { where: { order_id, paid_at: { [Op.ne]: null } } });
    if (!changed) throw refuse(409, 'That is not paid yet. Refresh the page');
    await order.update({ paid_date: null });
    const tickets = await db.GatheringTicket.findAll({ where: { id: await ticketsOf(order_id) } });
    await inTurn(() => retractVotes([...new Set(tickets.map((ticket) => ticket.user_id))]));
}
const ticketsOf = async (order_id, options) => (await db.StoreOrderTicket.findAll({ where: { order_id }, ...options })).map((link) => link.ticket_id);

// Cancels a reservation that isn't paid, with its tickets and seats, and puts everything back on sale.
async function cancelReservation(order) {
    const where = { order_id: order.id };
    const people = await db.sequelize.transaction(async (transaction) => {
        if (!await db.StoreOrderDoor.destroy({ where: { ...where, paid_at: null }, transaction })) throw refuse(409, 'That was paid or cancelled in the meantime. Refresh the page');
        const id = await ticketsOf(order.id, { transaction });
        const tickets = await db.GatheringTicket.findAll({ where: { id }, transaction });
        if (tickets.some((ticket) => ticket.checked_in)) throw refuse(409, 'Someone is already checked in with one of these tickets');
        const lines = await db.StoreOrderDetailLine.findAll({ where, transaction });
        const used = stockUsed(lines, await db.StoreItemAddon.findAll({ where: { item_id: lines.map((line) => line.item_id) }, transaction }));
        for (const [model, counts] of [[db.StoreItem, used.items], [db.StoreItemAddon, used.addons]]) {
            for (const [itemID, by] of counts) await model.increment('quantity_left', { by, where: { id: itemID }, transaction });
        }
        await db.SeatingSeatUsers.destroy({ where: { ticket_id: id }, transaction });
        await db.GatheringTicket.destroy({ where: { id }, transaction });
        for (const model of [db.StoreOrderTicket, db.StoreOrderDetailLine]) await model.destroy({ where, transaction });
        await order.destroy({ transaction });
        return [...new Set(tickets.map((ticket) => ticket.user_id))];
    });
    await inTurn(() => retractVotes(people));
}

// What still has to be paid at an event, as a Map of ticket ID to { order, cents, tickets, buyer }.
async function dueTickets(gathering_id) {
    const orders = new Map((await db.StoreOrder.findAll({ where: { gathering_id, payment_type: 'door' } })).map((order) => [order.id, order]));
    const rows = await db.StoreOrderDoor.findAll({ where: { order_id: [...orders.keys()], paid_at: null } });
    const links = await db.StoreOrderTicket.findAll({ where: { order_id: rows.map((row) => row.order_id) } });
    const buyers = new Map((await db.User.findAll({ attributes: ['id', 'name'], where: { id: rows.map((row) => orders.get(row.order_id).user_id) } })).map((user) => [user.id, user.name]));
    const due = new Map();
    for (const { order_id, cents } of rows) {
        const own = links.filter((link) => link.order_id === order_id);
        const { user_id } = orders.get(order_id);
        for (const { ticket_id } of own) due.set(ticket_id, { order: order_id, cents, tickets: own.length, buyer: { id: user_id, name: buyers.get(user_id) || 'Unknown' } });
    }
    return due;
}

module.exports = { METHODS, doorState, checkLimit, takePayment, undoPayment, cancelReservation, dueTickets };
