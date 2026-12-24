const { Op } = require('sequelize');
const express = require('express');
const { randomUUID } = require('node:crypto');
const db = require('../database');
const paypal = require('../../lib/paypal');
const { announceSale } = require('../../lib/announce');
const { forSales } = require('../../lib/sales_webhooks');
const { formatCents } = require('../../lib/pricing');
const { refuse } = require('../../lib/signup');
const { positiveInt } = require('../../lib/util');
const { METHODS, takePayment, undoPayment, cancelReservation } = require('../../lib/door');
const { cancelTickets } = require('../../lib/tickets');
const { buildHeaderMenu } = require('../partials/header_menu');
const { buildFooter } = require('../partials/footer');

const server = module.exports = express.Router();

const isAdmin = (session) => Boolean(session.isAdmin || session.isSuperAdmin);
const toCents = (amount) => Math.round(Number(amount) * 100);
const money = (cents) => `${cents < 0 ? '-' : ''}$${formatCents(Math.abs(cents))}`;

// Orders at this gathering that were paid through PayPal or at the door, or still have to be. Free admin checkouts have no payment type.
const paidOrders = (req, extra = {}) => ({ gathering_id: req.session.gatheringID, paid: true, payment_type: ['paypal', 'door'], ...extra });

const COUNTED = ['completed', 'pending']; // refunds that have been, or are about to be, paid out

server.get('/admin/sales', async (req, res) => {
    if (!isAdmin(req.session)) return res.redirect('/');

    const orders = await db.StoreOrder.findAll({ where: paidOrders(req), order: [['paid_date', 'DESC'], ['id', 'DESC']] });
    const lines = await db.StoreOrderDetailLine.findAll({ where: { order_id: orders.map((order) => order.id) }, order: [['id', 'ASC']] });
    const users = new Map((await db.User.findAll({ where: { id: orders.map((order) => order.user_id) } })).map((user) => [user.id, user]));
    const names = new Map((await db.StoreItem.findAll({ attributes: ['id', 'name'] })).map((item) => [item.id, item.name]));

    const refunds = new Map(); // order ID to { cents, fee_cents }
    for (const refund of await db.StoreRefund.findAll({ where: { order_id: orders.map((order) => order.id), status: COUNTED } })) {
        const sum = refunds.get(refund.order_id) || { cents: 0, fee_cents: 0 };
        refunds.set(refund.order_id, { cents: sum.cents + refund.cents, fee_cents: sum.fee_cents + refund.fee_cents });
    }

    const door = new Map((await db.StoreOrderDoor.findAll({ where: { order_id: orders.map((order) => order.id) } })).map((row) => [row.order_id, row]));
    const isDue = (order) => door.has(order.id) && !door.get(order.id).paid_at;
    const staff = new Map((await db.User.findAll({ where: { id: [...door.values()].map((row) => row.received_by).filter(Boolean) } })).map((user) => [user.id, user.name]));
    const methodOf = (order) => (door.has(order.id) ? METHODS[door.get(order.id).method] : 'PayPal');
    const byMethod = new Map(); // what came in and wasn't given back

    const totals = { gross: 0, fees: 0, refunded: 0, missing: 0, due: 0 };
    const all = orders.map((order) => {
        const due = isDue(order);
        const gross = toCents(order.total);
        const refund = refunds.get(order.id) || { cents: 0, fee_cents: 0 };
        const fee = order.fee == null ? null : toCents(order.fee) - refund.fee_cents;
        if (due) totals.due += gross;
        else byMethod.set(methodOf(order), (byMethod.get(methodOf(order)) || 0) + gross - refund.cents);
        totals.gross += due ? 0 : gross;
        totals.refunded += refund.cents;
        totals.fees += fee || 0;
        if (fee == null) totals.missing++;
        const user = users.get(order.user_id);
        return {
            id: order.id,
            due,
            date: due ? door.get(order.id).createdAt : order.paid_date,
            method: methodOf(order),
            door: door.has(order.id),
            receivedBy: staff.get(door.get(order.id)?.received_by) || null,
            buyer: user?.name || 'Unknown',
            steamID: /^\d+$/.test(user?.steamID || '') ? user.steamID : null,
            // From PayPal. Private, so only show these to admins. Staff also see the names when checking people in.
            firstName: order.payer_first_name,
            lastName: order.payer_last_name,
            email: order.payer_email,
            items: lines.filter((line) => line.order_id === order.id)
                .map((line) => `${line.quantity} × ${names.get(line.item_id) || 'Deleted item'}`),
            gross: money(gross),
            fee: fee == null ? null : money(fee),
            net: fee == null ? null : money(gross - fee - refund.cents),
            refunded: refund.cents ? money(refund.cents) : null,
            fullyRefunded: refund.cents >= gross,
        };
    });

    const sales = all.filter((sale) => !sale.due);
    const waiting = all.filter((sale) => sale.due);
    res.render('admin_sales', {
        layout: 'main',
        page_title: req.session.gatheringName,
        gatheringName: req.session.gatheringName,
        user_dropdown: buildHeaderMenu(req, res),
        footer: buildFooter(req, res),
        cartID: req.session.orderID,
        cartCount: req.session.orderCount,
        sales,
        waiting,
        due: money(totals.due),
        methods: byMethod.size > 1 || !byMethod.has('PayPal') ? [...byMethod].map(([name, cents]) => ({ name, amount: money(cents) })) : [],
        count: sales.length,
        gross: money(totals.gross),
        fees: money(totals.fees),
        refunded: money(totals.refunded),
        net: money(totals.gross - totals.fees - totals.refunded),
        missingFees: totals.missing,
        canAnnounce: (await forSales()).length > 0,
        testMode: !paypal.live,
    });
});

// What admins do with orders that are paid at the door: "paid", "unpaid" to undo that, or "cancel" while they are not paid.
const doorActions = {
    paid: ({ gatheringID, siteUID }, id, { method }) => takePayment(gatheringID, id, String(method), siteUID),
    unpaid: ({ gatheringID }, id) => undoPayment(gatheringID, id),
    async cancel({ gatheringID }, id) {
        const order = await db.StoreOrder.findOne({ where: { id, gathering_id: gatheringID, payment_type: 'door' } });
        if (!order) throw refuse(404, 'That reservation is gone. Refresh the page');
        await cancelReservation(order);
    },
};
server.post('/api/admin/sales/:orderID/door/:action', async (req, res) => {
    if (!isAdmin(req.session)) return res.status(403).send({ error: 'Admins only' });
    if (!req.is('json')) return res.status(400).send({ error: 'Send this as JSON' });
    const id = positiveInt(req.params.orderID);
    const { action } = req.params;
    if (!id || !Object.hasOwn(doorActions, action)) return res.status(404).send({ error: 'Order not found' });
    try {
        await doorActions[action](req.session, id, req.body);
    } catch (error) {
        if (!error.forVisitor) throw error;
        return res.status(error.status).send({ error: error.message });
    }
    console.log(`User ${req.session.siteUID}: order ${id}, paid at the door: ${action}`);
    res.send({});
});

// Posts an order in Discord again.
server.post('/api/admin/sales/:orderID/announce', async (req, res) => {
    if (!isAdmin(req.session)) return res.status(403).send({ error: 'Admins only' });
    const id = positiveInt(req.params.orderID);
    const order = id && await db.StoreOrder.findOne({ where: paidOrders(req, { id }) });
    if (!order) return res.status(404).send({ error: 'Order not found' });
    const error = await announceSale(order, order.total);
    return error ? res.status(502).send({ error }) : res.send({});
});

// Asks PayPal for the fees of orders that don't have one saved.
server.post('/api/admin/sales/fees', async (req, res) => {
    if (!isAdmin(req.session)) return res.status(403).send({ error: 'Admins only' });
    const orders = await db.StoreOrder.findAll({ where: paidOrders(req, { fee: null }) });
    let found = 0;
    const lookUp = async () => {
        for (let order = orders.pop(); order; order = orders.pop()) {
            try {
                const fee = order.api_token ? await paypal.getFee(order.api_token) : null;
                if (fee == null) continue;
                await order.update({ fee });
                found++;
            } catch (error) {
                console.error(`Could not look up the PayPal fee for order ${order.id}: ${error.statusCode || error.message}`);
            }
        }
    };
    const total = orders.length;
    await Promise.all(Array.from({ length: 5 }, lookUp)); // five at a time
    res.send({ found, missing: total - found });
});

// Saves what PayPal says about an order's refunds, including any made on PayPal's own site.
async function saveRefunds(orderID, refunds, userID = null) {
    for (const { id, status, cents, feeCents, date } of refunds) {
        const [saved, created] = await db.StoreRefund.findOrCreate({
            where: { paypal_id: id },
            defaults: { order_id: orderID, status, cents, fee_cents: feeCents, refunded_by: userID, refund_date: date || new Date() },
        });
        // The older API only mentions the returned fee once, when refunding, so don't replace it with 0.
        if (!created) await saved.update({ status, fee_cents: feeCents || saved.fee_cents });
    }
}

// The tickets that can be cancelled along with an order. Older orders don't say which tickets they created, so
// for those it is the buyer's tickets, and any made right after the payment, as they may have been passed on.
async function orderTickets(order) {
    const lines = await db.StoreOrderDetailLine.findAll({ where: { order_id: order.id } });
    const seatItems = new Map((await db.StoreItem.findAll({ where: { id: lines.map((line) => line.item_id), is_seat: true } })).map((item) => [item.id, item.name]));
    const bought = lines.reduce((sum, line) => sum + (seatItems.has(line.item_id) ? line.quantity : 0), 0);
    const linked = (await db.StoreOrderTicket.findAll({ where: { order_id: order.id } })).map((link) => link.ticket_id);

    const paid = new Date(order.paid_date).getTime();
    const sameTime = (ticket) => Math.abs(new Date(ticket.createdAt).getTime() - paid) <= 120000;
    const where = { gathering_id: order.gathering_id };
    if (linked.length) {
        where.id = linked;
    } else {
        const others = [...await db.StoreOrderTicket.findAll(), ...await db.GivenTicket.findAll()].map((link) => link.ticket_id);
        where.id = { [Op.notIn]: others };
        where.item_id = [...seatItems.keys()];
        where[Op.or] = [{ createdAt: { [Op.between]: [new Date(paid - 120000), new Date(paid + 120000)] } }];
        if (order.user_id) where[Op.or].push({ user_id: order.user_id });
    }
    const tickets = bought ? await db.GatheringTicket.findAll({ where, order: [['id', 'ASC']] }) : [];
    if (!linked.length) tickets.sort((a, b) => sameTime(b) - sameTime(a) || a.id - b.id); // the likeliest first
    return { tickets, bought, exact: linked.length > 0, seatItems, sameTime };
}

const findOrder = async (req) => {
    const id = positiveInt(req.params.orderID);
    return id && db.StoreOrder.findOne({ where: paidOrders(req, { id }) });
};

// PayPal's own explanation of an error, if it gave one.
function paypalReason(error) {
    try {
        const body = JSON.parse(error.body);
        return body.details?.[0]?.description || body.message || '';
    } catch {
        return '';
    }
}

// Asks PayPal about an order's payment. Returns { payment, left } with the cents that can still be refunded, or { error }.
async function readPayment(order) {
    if (order.payment_type === 'door') {
        const { paid_at, cents } = await db.StoreOrderDoor.findOne({ where: { order_id: order.id } }) || {};
        if (!paid_at) return { error: 'This order is not paid yet, so there is nothing to give back' };
        const refunds = await db.StoreRefund.findAll({ where: { order_id: order.id } });
        return { payment: { cents, status: 'completed', refunds }, left: Math.max(0, cents - refunds.reduce((sum, refund) => sum + refund.cents, 0)) };
    }
    try {
        const payment = order.api_token ? await paypal.getPayment(order.api_token) : null;
        if (!payment) return { error: 'PayPal has no payment for this order' };
        await saveRefunds(order.id, payment.refunds);
        // Count the saved ones too, in case a refund that was just made isn't in PayPal's list yet.
        const listed = new Set(payment.refunds.map((refund) => refund.id));
        for (const saved of await db.StoreRefund.findAll({ where: { order_id: order.id } })) {
            if (!listed.has(saved.paypal_id)) payment.refunds.push({ id: saved.paypal_id, status: saved.status, cents: saved.cents, feeCents: saved.fee_cents, date: saved.refund_date });
        }
        const refunded = payment.refunds.reduce((sum, refund) => sum + (COUNTED.includes(refund.status) ? refund.cents : 0), 0);
        const open = ['completed', 'partially_refunded'].includes(payment.status);
        return { payment, left: open ? Math.max(0, payment.cents - refunded) : 0 };
    } catch (error) {
        console.error(`Could not read the PayPal payment for order ${order.id}: ${error.statusCode || error.message}`);
        if (error.statusCode === 404) return { error: 'PayPal does not know this payment. It may have been made with a different PayPal account or mode' };
        return { error: 'Could not reach PayPal. Please try again' };
    }
}

// What the refund window shows.
server.get('/api/admin/sales/:orderID/refund', async (req, res) => {
    if (!isAdmin(req.session)) return res.status(403).send({ error: 'Admins only' });
    const order = await findOrder(req);
    if (!order) return res.status(404).send({ error: 'Order not found' });
    const { payment, left, error } = await readPayment(order);
    if (error) return res.status(502).send({ error });

    const { tickets, bought, exact, seatItems, sameTime } = await orderTickets(order);
    const refunds = await db.StoreRefund.findAll({ where: { order_id: order.id }, order: [['refund_date', 'ASC'], ['id', 'ASC']] });
    const userIDs = [...tickets.map((ticket) => ticket.user_id), ...refunds.map((refund) => refund.refunded_by)];
    const names = new Map((await db.User.findAll({ where: { id: userIDs.filter(Boolean) } })).map((user) => [user.id, user.name]));
    const seats = new Map((await db.SeatingSeatUsers.findAll({ where: { ticket_id: tickets.map((ticket) => ticket.id) } })).map((seat) => [seat.ticket_id, seat]));
    const rooms = new Map((await db.SeatingRoom.findAll({ where: { gathering_id: order.gathering_id } })).map((room) => [room.id, room.name]));
    res.send({
        paid: payment.cents,
        door: order.payment_type === 'door',
        left,
        status: payment.status,
        seen: payment.refunds.length,
        refunds: refunds.map((refund) => ({
            cents: refund.cents, status: refund.status, date: refund.refund_date, by: names.get(refund.refunded_by) || null,
        })),
        bought,
        exact,
        tickets: tickets.map((ticket) => {
            const seat = seats.get(ticket.id);
            return {
                id: ticket.id,
                item: seatItems.get(ticket.item_id) || 'Ticket',
                holder: names.get(ticket.user_id) || 'Unknown',
                likely: !exact && sameTime(ticket),
                transferred: ticket.user_id !== order.user_id,
                checked_in: Boolean(ticket.checked_in),
                seat: seat ? `${rooms.get(seat.room_id) || 'Seat'} ${seat.x} x ${seat.y}` : null,
            };
        }),
    });
});

const refunding = new Set(); // orders with a refund on its way to PayPal

// Refunds an order, in full or in part, and cancels the chosen tickets. The amount can be 0 once something
// has been refunded, to cancel tickets afterwards.
server.post('/api/admin/sales/:orderID/refund', async (req, res) => {
    if (!isAdmin(req.session)) return res.status(403).send({ error: 'Admins only' });
    const order = await findOrder(req);
    if (!order) return res.status(404).send({ error: 'Order not found' });
    // Other sites can't send JSON here with an admin's login.
    if (!req.is('json')) return res.status(400).send({ error: 'Send the refund as JSON' });

    const { amount, tickets: chosen, seen } = req.body || {};
    if (typeof amount !== 'string' || !/^\d{1,6}(\.\d{1,2})?$/.test(amount)) return res.status(400).send({ error: 'Enter an amount such as 60 or 59.50' });
    const cents = toCents(amount);
    const ids = Array.isArray(chosen) ? [...new Set(chosen.map(positiveInt))] : [];
    if (!cents && !ids.length) return res.status(400).send({ error: 'Enter an amount, or choose a ticket to cancel' });

    if (refunding.has(order.id)) return res.status(409).send({ error: 'This order is already being refunded' });
    refunding.add(order.id);
    try {
        const { payment, left, error } = await readPayment(order);
        if (error) return res.status(502).send({ error });
        if (payment.refunds.length !== seen) return res.status(409).send({ error: 'This order was refunded in the meantime. Close this window and open it again' });
        if (cents > left) return res.status(400).send({ error: `Only ${money(left)} can still be refunded` });
        if (!cents && !payment.refunds.some((refund) => COUNTED.includes(refund.status))) return res.status(400).send({ error: 'Nothing has been refunded yet, so enter an amount' });

        const { tickets, bought } = await orderTickets(order);
        const cancel = tickets.filter((ticket) => ids.includes(ticket.id));
        if (cancel.length < ids.length) return res.status(409).send({ error: 'Those tickets have changed. Close this window and open it again' });
        if (cancel.length > bought) return res.status(400).send({ error: `This order only had ${bought} ${bought === 1 ? 'ticket' : 'tickets'}` });

        let refund = null;
        if (cents) {
            try {
                // The site can't give back cash, so for the door it only writes down that someone did.
                refund = order.payment_type === 'door'
                    ? { id: `door-${randomUUID()}`, status: 'completed', cents, feeCents: 0, date: new Date() }
                    : await paypal.refundPayment(order.api_token, payment, cents);
            } catch (failure) {
                const reason = paypalReason(failure);
                console.error(`PayPal refund for order ${order.id} failed: ${failure.statusCode || failure.message} ${reason}`);
                // With any other error, PayPal may have made the refund without managing to say so.
                const refused = failure.statusCode >= 400 && failure.statusCode < 500 && ![408, 409].includes(failure.statusCode);
                return res.status(502).send({ error: refused
                    ? `PayPal refused the refund, and nothing was changed. ${reason}`.trim()
                    : 'PayPal did not confirm the refund, so it may or may not have gone through. No tickets were cancelled. Close this window and open it again to check' });
            }
            console.log(`Order ${order.id}: user ${req.session.siteUID} refunded ${money(refund.cents)} (${refund.status}, ${refund.id})`);
        }

        // The money has been sent, so from here on a problem must not look like a failed refund.
        try {
            if (refund) await saveRefunds(order.id, [refund], req.session.siteUID);
            if (refund && !COUNTED.includes(refund.status)) return res.status(502).send({ error: `PayPal says the refund ${refund.status}. No tickets were cancelled` });
            if (cancel.length) {
                await cancelTickets(cancel);
                console.log(`Order ${order.id}: user ${req.session.siteUID} cancelled tickets ${cancel.map((ticket) => ticket.ticket_uuid).join(', ')}`);
            }
        } catch (failure) {
            console.error(`Order ${order.id}: could not finish after the refund: ${failure.message}`);
            return res.status(500).send({ error: `${refund ? 'The money was refunded, but the' : 'The'} tickets could not be cancelled. Close this window and open it again to retry` });
        }
        res.send({ refunded: refund ? money(refund.cents) : null, pending: refund?.status === 'pending', cancelled: cancel.length });
    } finally {
        refunding.delete(order.id);
    }
});
