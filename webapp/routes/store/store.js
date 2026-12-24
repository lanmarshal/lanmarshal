const express = require('express');
const { randomUUID } = require('node:crypto');
const { Op } = require('sequelize');
const db = require('../database');
const paypal = require('../../lib/paypal');
const { announceSale } = require('../../lib/announce');
const { summarizeCart, unitPriceCents, formatCents, stockUsed, shortages } = require('../../lib/pricing');
const settings = require('../../lib/settings');
const { doorState, checkLimit } = require('../../lib/door');
const { refuse, inTurn } = require('../../lib/signup');
const { currentPolicy, mustAgree } = require('../../lib/policy');
const { siteURL, scriptJSON, positiveInt } = require('../../lib/util');
const { buildHeaderMenu } = require('../partials/header_menu');
const { buildFooter } = require('../partials/footer');

const server = module.exports = express.Router();

const byID = [['id', 'ASC']];
const byItemCount = [['item_count', 'ASC']];
const money = (cents) => `$${formatCents(cents)}`;

// Values every store page needs.
function pageData(req, res) {
    res.locals.session = req.session;
    return {
        layout: 'main',
        page_title: req.session.gatheringName,
        gatheringName: req.session.gatheringName,
        gatheringID: req.session.gatheringID,
        user_dropdown: buildHeaderMenu(req, res),
        footer: buildFooter(req, res),
        cartID: req.session.orderID,
        cartCount: req.session.orderCount,
    };
}

// Items in this gathering's catalog. Gathering 0 means "every gathering".
function visibleItems(req) {
    return { visible: true, gathering_id: { [Op.or]: [0, req.session.gatheringID] } };
}

// The visitor's open order, its lines, and the catalog needed to price it.
async function loadCart(req) {
    const order = req.session.orderID
        ? await db.StoreOrder.findOne({ where: { id: req.session.orderID, paid: false } })
        : null;
    const lines = order
        ? await db.StoreOrderDetailLine.findAll({ where: { order_id: order.id }, order: byID })
        : [];
    req.session.orderCount = lines.length;

    const items = await db.StoreItem.findAll({ where: visibleItems(req), order: byID });
    const itemIDs = items.map((item) => item.id);
    const addons = await db.StoreItemAddon.findAll({ where: { item_id: itemIDs }, order: byID });
    const pricing = await db.StoreItemPricing.findAll({ where: { item_id: itemIDs }, order: byItemCount });
    return { order, lines, items, addons, pricing };
}

// Marks an order paid, creates its tickets and takes what was sold out of stock.
// Returns the tickets, or null if the order had already been processed.
// "also" is extra work that has to succeed with it.
async function fulfillOrder(order, details, userID, also) {
    return db.sequelize.transaction(async (transaction) => {
        // Only one request can switch paid from false to true, so a page refresh can't create tickets twice.
        const [updated] = await db.StoreOrder.update(
            { ...details, paid: true },
            { where: { id: order.id, paid: false }, transaction });
        if (!updated) return null;

        const tickets = [];
        const lines = await db.StoreOrderDetailLine.findAll({ where: { order_id: order.id }, order: byID, transaction });
        for (const line of lines) {
            const item = await db.StoreItem.findByPk(line.item_id, { transaction });
            if (!item || !item.is_seat) continue;
            for (let i = 0; i < line.quantity; i++) {
                tickets.push(await db.GatheringTicket.create({
                    user_id: userID,
                    gathering_id: order.gathering_id,
                    item_id: item.id,
                    seats: 1,
                    checked_in: false,
                    ticket_uuid: randomUUID(),
                }, { transaction }));
            }
        }

        await db.StoreOrderTicket.bulkCreate(tickets.map((ticket) => ({ order_id: order.id, ticket_id: ticket.id })), { transaction });

        const addons = await db.StoreItemAddon.findAll({ where: { item_id: lines.map((line) => line.item_id) }, transaction });
        const used = stockUsed(lines, addons);
        for (const [model, counts] of [[db.StoreItem, used.items], [db.StoreItemAddon, used.addons]]) {
            for (const [id, by] of counts) await model.decrement('quantity_left', { by, where: { id }, transaction });
        }
        await also?.(transaction);
        return tickets;
    });
}

// The page shown after an order is finished, made to be printed.
// Pass the tickets when they have just been created. They are remembered so the page can be refreshed.
async function renderReceipt(req, res, order, tickets) {
    if (tickets) {
        req.session.receipt = { orderID: order.id, tickets: tickets.map(({ id, ticket_uuid }) => ({ id, ticket_uuid })) };
        await order.reload();
    } else if (!req.session.siteUID || order.user_id != req.session.siteUID) {
        // Anyone could have followed the link, so only the buyer gets the details.
        return renderMessage(req, res, 'Order Complete', 'This order has already been paid. Log in as the buyer to see the receipt.');
    }

    const lines = await db.StoreOrderDetailLine.findAll({ where: { order_id: order.id }, order: byID });
    const itemIDs = lines.map((line) => line.item_id);
    const cart = cartView({
        lines,
        items: await db.StoreItem.findAll({ where: { id: itemIDs } }),
        addons: await db.StoreItemAddon.findAll({ where: { item_id: itemIDs } }),
        pricing: await db.StoreItemPricing.findAll({ where: { item_id: itemIDs } }),
    });
    const paid = order.total == null ? null : money(Math.round(order.total * 100));
    const door = order.payment_type === 'door' ? await db.StoreOrderDoor.findOne({ where: { order_id: order.id } }) : null;
    const buyer = await db.User.findByPk(order.user_id);
    const gathering = await db.Gathering.findByPk(order.gathering_id);

    res.render('store_receipt', {
        ...pageData(req, res),
        order: order.toJSON(),
        buyer: buyer?.name,
        gathering: gathering?.toJSON(),
        lines: cart.lines,
        paid,
        due: Boolean(door && !door.paid_at),
        // Prices can change after an order is paid. Only show them if they still add up to what was paid.
        showPrices: paid === cart.total,
        tickets: req.session.receipt?.orderID === order.id ? req.session.receipt.tickets : null,
    });
}

function renderMessage(req, res, heading, message) {
    res.render('store_message', { ...pageData(req, res), heading, message });
}

function renderPaymentProblem(req, res, message) {
    res.status(502);
    renderMessage(req, res, 'Payment Problem', message);
}

function clearCart(req) {
    req.session.orderID = null;
    req.session.orderCount = 0;
}

server.get('/store', async (req, res) => {
    const now = new Date();
    const items = await db.StoreItem.findAll({
        where: { ...visibleItems(req), sale_start: { [Op.lt]: now }, sale_end: { [Op.gt]: now } },
        order: byID,
    });
    res.render('store', {
        ...pageData(req, res),
        storeItemsOnDisplay: items.map((item) => item.toJSON()),
    });
});

// What the cart and receipt pages show. Prices come from the same code that decides what PayPal charges.
function cartView(cart) {
    const isValid = (line) => {
        try {
            return Boolean(summarizeCart({ ...cart, lines: [line] }));
        } catch {
            return false;
        }
    };
    const valid = cart.lines.filter(isValid);
    const { items: entries, totalCents } = summarizeCart({ ...cart, lines: valid });
    const show = (entry) => ({
        name: entry.name,
        quantity: entry.quantity,
        unitPrice: money(entry.unitCents),
        total: money(entry.unitCents * entry.quantity),
    });

    return {
        total: money(totalCents),
        // Either of these means checking out would fail.
        hasUnavailable: valid.length < cart.lines.length, // removed from the store after it was added
        shortages: shortages({ ...cart, lines: valid }),
        lines: cart.lines.map((line) => {
            if (!valid.includes(line)) return { id: line.id, unavailable: true };
            const item = cart.items.find((candidate) => candidate.id == line.item_id);
            const entry = entries.find(({ sku }) => sku === String(line.id));
            const regularCents = Math.round(item.base_price * 100);
            return {
                id: line.id,
                ...show(entry),
                description: item.description,
                image: item.image,
                regularPrice: entry.unitCents < regularCents ? money(regularCents) : null,
                addons: entries.filter(({ sku }) => sku.startsWith(`${line.id}.`)).map(show),
            };
        }),
    };
}

// Whether the buyer has to agree to the event's policy first. Only for tickets.
async function needsPolicy(req, lines) {
    const tickets = await db.StoreItem.count({ where: { id: lines.map((line) => line.item_id), is_seat: true } });
    return tickets > 0 && mustAgree(req.session);
}

server.get('/store/cart', async (req, res) => {
    const cart = await loadCart(req);
    if (!cart.lines.length) return res.redirect('/store');

    const view = cartView(cart);
    const { paypal_on: takesPayPal } = settings.current();
    const door = doorState(await db.Gathering.findByPk(req.session.gatheringID));
    res.render('store_cart', {
        ...pageData(req, res),
        cart: view,
        blocked: view.hasUnavailable || view.shortages.length > 0,
        takesPayPal,
        doorOpen: door.open,
        doorLater: takesPayPal ? null : door.later,
        cannotPay: !takesPayPal && !door.open,
        paypalClientID: scriptJSON(paypal.clientID),
        user_id: req.session.siteUID,
        policyID: await needsPolicy(req, cart.lines) ? (await currentPolicy(req.session.gatheringID)).id : null,
    });
});

// Starts a PayPal payment for the visitor's cart. Returns null if the cart is empty,
// { soldOut: true } if there isn't enough left, or { policy: true } if they have to agree to the policy. The cart page says more.
async function startPayment(req) {
    if (!settings.current().paypal_on) return { off: true };
    const cart = await loadCart(req);
    if (!cart.lines.length) return null;
    if (shortages(cart).length) return { soldOut: true };
    if (await needsPolicy(req, cart.lines)) return { policy: true };
    const payment = await paypal.createOrder(summarizeCart(cart), {
        returnUrl: `${siteURL(req)}/store/ipn`,
        cancelUrl: `${siteURL(req)}/store/cart`,
    });
    // The order may have been started before the visitor logged in.
    await cart.order.update({ api_token: payment.id, user_id: req.session.siteUID });
    return payment;
}

// Used by the PayPal button, which opens PayPal in a popup.
server.post('/api/store/checkout', async (req, res) => {
    if (!req.session.siteUID) return res.status(401).send({ error: 'Please log in first' });
    try {
        const payment = await startPayment(req);
        if (!payment) return res.status(400).send({ error: 'Your cart is empty' });
        if (payment.off) return res.status(409).send({ error: 'PayPal is switched off here' });
        if (payment.soldOut) return res.status(409).send({ error: 'Something in your cart has sold out' });
        if (payment.policy) return res.status(409).send({ error: 'Agree to the event policy first' });
        res.send({ id: payment.id });
    } catch (error) {
        console.error('Could not start PayPal checkout:', error);
        res.status(502).send({ error: 'Could not start the PayPal checkout' });
    }
});

// Used when the PayPal button can't load. Sends the visitor to PayPal's own page instead.
server.get('/store/checkout', async (req, res) => {
    if (!req.session.siteUID) return res.redirect('/auth/steam');
    try {
        const payment = await startPayment(req);
        if (payment?.off || payment?.soldOut || payment?.policy) return res.redirect('/store/cart');
        res.redirect(payment ? payment.approvalUrl : '/store');
    } catch (error) {
        console.error('Could not start PayPal checkout:', error);
        renderPaymentProblem(req, res, "We couldn't start the PayPal checkout, and you have not been charged. <a href='/store/cart'>Return to your cart</a> and try again.");
    }
});

// Reserves the visitor's cart, to pay for it at the event. They get their tickets right away.
server.post('/api/store/door', async (req, res) => {
    if (!req.is('json')) return res.status(400).send({ error: 'Send this as JSON' }); // other sites can't send that with someone's login
    const { siteUID, gatheringID } = req.session;
    if (!siteUID) return res.status(401).send({ error: 'Please log in first' });
    if (!doorState(await db.Gathering.findByPk(gatheringID)).open) return res.status(409).send({ error: "You can't pay at the door right now" });
    try {
        const { order, tickets } = await inTurn(async () => {
            const cart = await loadCart(req);
            if (!cart.lines.length) throw refuse(400, 'Your cart is empty');
            const view = cartView(cart);
            if (view.hasUnavailable || view.shortages.length) throw refuse(409, 'Something in your cart has sold out');
            if (await needsPolicy(req, cart.lines)) throw refuse(409, 'Agree to the event policy first');
            await checkLimit(siteUID, gatheringID, cart.lines);
            const { totalCents: cents } = summarizeCart(cart);
            // Without its PayPal ID, a payment that was started for this cart can't go through any more.
            const details = { user_id: siteUID, api_token: null, payment_type: 'door', total: cents / 100, fee: 0 };
            const made = await fulfillOrder(cart.order, details, siteUID, (transaction) => db.StoreOrderDoor.create({ order_id: cart.order.id, cents }, { transaction }));
            if (!made) throw refuse(409, 'This order is already finished');
            return { order: await cart.order.reload(), tickets: made };
        });
        clearCart(req);
        req.session.receipt = { orderID: order.id, tickets: tickets.map(({ id, ticket_uuid }) => ({ id, ticket_uuid })) };
        announceSale(order, order.total); // not awaited, so a slow Discord can't hold up the receipt
        res.send({ order: order.id });
    } catch (error) {
        if (!error.forVisitor) throw error;
        res.status(error.status).send({ error: error.message });
    }
});

// An earlier order's receipt, for its buyer.
server.get('/store/receipt/:orderID', async (req, res) => {
    const id = positiveInt(req.params.orderID);
    const order = id && req.session.siteUID ? await db.StoreOrder.findOne({ where: { id, user_id: req.session.siteUID, paid: true } }) : null;
    if (!order) return res.redirect('/profile');
    await renderReceipt(req, res, order, null);
});

// PayPal sends the buyer back here, with ?token=<PayPal order ID>, after they approve the payment.
server.get('/store/ipn', async (req, res) => {
    const token = typeof req.query.token === 'string' ? req.query.token : '';
    const order = token ? await db.StoreOrder.findOne({ where: { api_token: token } }) : null;
    if (!order) {
        return renderPaymentProblem(req, res, "Your cart changed after you started paying, so no payment was taken. <a href='/store/cart'>Return to your cart</a> and check out again.");
    }
    if (order.paid) return renderReceipt(req, res, order, null);

    let capture;
    try {
        // The last chance to stop before the buyer is charged.
        const lines = await db.StoreOrderDetailLine.findAll({ where: { order_id: order.id } });
        const itemIDs = lines.map((line) => line.item_id);
        const items = await db.StoreItem.findAll({ where: { id: itemIDs } });
        const addons = await db.StoreItemAddon.findAll({ where: { item_id: itemIDs } });
        if (shortages({ lines, items, addons }).length) {
            return renderPaymentProblem(req, res, "Something in your cart sold out while you were paying, so you have not been charged. <a href='/store/cart'>Return to your cart</a> to change it.");
        }

        const payment = await paypal.captureOrder(token);
        capture = payment.purchaseUnits?.[0]?.payments?.captures?.[0];
        if (payment.status !== 'COMPLETED' || capture?.status !== 'COMPLETED') {
            console.error(`PayPal order ${token} was not completed: ${payment.status} / ${capture?.status}`);
            return renderPaymentProblem(req, res, 'PayPal has not completed this payment, so no tickets were created. Please contact us before paying again.');
        }

        const address = payment.purchaseUnits[0].shipping?.address || payment.payer?.address || {};
        const paidAt = new Date(capture.createTime || Date.now());
        const tickets = await fulfillOrder(order, {
            ipn_date: paidAt,
            paid_date: paidAt,
            payer_first_name: payment.payer?.name?.givenName,
            payer_last_name: payment.payer?.name?.surname,
            payer_email: payment.payer?.emailAddress,
            payer_address: address.addressLine1,
            payer_city: address.adminArea2,
            payer_state: address.adminArea1,
            payer_zip: address.postalCode,
            payer_country: address.countryCode,
            payment_type: 'paypal',
            total: capture.amount?.value,
            fee: paypal.captureFee(capture),
        }, order.user_id);
        // Not awaited, so a slow Discord can't hold up the receipt. No tickets means it was already processed.
        if (tickets) announceSale(order, capture.amount?.value);
        if (req.session.orderID == order.id) clearCart(req);
        return await renderReceipt(req, res, order, tickets);
    } catch (error) {
        console.error(`PayPal order ${token} failed${capture ? ' AFTER payment was taken' : ''}:`, error);
        return renderPaymentProblem(req, res, 'Something went wrong while finishing your order. Please contact us before paying again.');
    }
});

// Lets an admin complete their own cart without paying.
server.get('/store/admincheckout', async (req, res) => {
    if (!req.session.isAdmin || !req.session.siteUID) return res.redirect('/store');

    const { order, lines } = await loadCart(req);
    if (!lines.length) return res.redirect('/store');

    if (await needsPolicy(req, lines)) return res.redirect('/store/cart');

    const tickets = await fulfillOrder(order, { payer_first_name: 'admin' }, req.session.siteUID);
    clearCart(req);
    await renderReceipt(req, res, order, tickets);
});

// Checks a cart line sent by the browser. Returns the values to save, or an error message.
async function validateLine(req, order) {
    const quantity = positiveInt(req.body.order_quantity);
    const itemID = positiveInt(req.body.order_item);
    const now = new Date();
    const item = itemID && await db.StoreItem.findOne({
        where: { id: itemID, ...visibleItems(req), sale_start: { [Op.lt]: now }, sale_end: { [Op.gt]: now } },
    });
    if (!item) return { error: 'That item is not for sale' };
    if (!quantity || quantity > item.quantity_left) return { error: 'That quantity is not available' };

    const options = {};
    for (const [addonID, value] of Object.entries(req.body.addons || {})) {
        const count = positiveInt(value);
        const addon = positiveInt(addonID) && await db.StoreItemAddon.findOne({ where: { id: addonID, item_id: item.id } });
        if (!addon || !count || count > Math.min(addon.quantity_limit, addon.quantity_left)) {
            return { error: 'That addon is not available' };
        }
        options[addon.id] = count;
    }
    const values = { item_id: item.id, quantity, options: JSON.stringify(options) };

    // Counts what is already in the cart too.
    const inCart = order ? await db.StoreOrderDetailLine.findAll({ where: { order_id: order.id, item_id: item.id } }) : [];
    const addons = await db.StoreItemAddon.findAll({ where: { item_id: item.id } });
    const [short] = shortages({ lines: [...inCart, values], items: [item], addons });
    if (short) return { error: inCart.length ? `${short}, counting what is in your cart` : short };
    return { values };
}

server.post('/api/store/cart', async (req, res) => {
    const action = String(req.body?.order_action || '');
    // Always use the order in the visitor's own session, never an ID sent by the browser.
    let order = req.session.orderID
        ? await db.StoreOrder.findOne({ where: { id: req.session.orderID, paid: false } })
        : null;

    if (action === 'addDetailLine') {
        const { error, values } = await validateLine(req, order);
        if (error) return res.status(400).send(error);
        if (!order) {
            order = await db.StoreOrder.create({
                user_id: req.session.siteUID,
                gathering_id: req.session.gatheringID,
                paid: false,
            });
            req.session.orderID = order.id;
        }
        // Forgetting the PayPal ID cancels any checkout already started, so nobody can
        // approve a small payment and then add more to the same order.
        await order.update({ api_token: null });
        await db.StoreOrderDetailLine.create({ order_id: order.id, ...values });
    } else if (action === 'removeLine' && order) {
        await order.update({ api_token: null });
        await db.StoreOrderDetailLine.destroy({ where: { id: req.body.cartLineID, order_id: order.id } });
    }

    req.session.orderCount = order ? await db.StoreOrderDetailLine.count({ where: { order_id: order.id } }) : 0;
    res.send('ok');
});

server.get('/store/item/:itemID', async (req, res) => {
    const item = await db.StoreItem.findByPk(req.params.itemID);
    if (!item || (!item.visible && !req.session.isAdmin)) return res.redirect('/store');

    const addons = await db.StoreItemAddon.findAll({ where: { item_id: item.id }, order: byID });
    const pricing = await db.StoreItemPricing.findAll({ where: { item_id: item.id }, order: byItemCount });
    const now = new Date();
    const regularCents = Math.round(item.base_price * 100);
    const eachCents = unitPriceCents(item, pricing, 1);
    // Tiers that are cheaper than the regular price and haven't ended.
    const deals = pricing.filter((tier) => Math.round(tier.price * 100) < regularCents && (!tier.price_until || tier.price_until >= now));
    const status = item.sale_start > now ? 'early' : item.sale_end < now ? 'ended' : item.quantity_left < 1 ? 'soldOut' : null;

    res.render('store_item', {
        ...pageData(req, res),
        item: item.toJSON(),
        price: money(eachCents),
        regularPrice: eachCents < regularCents ? money(regularCents) : null,
        deals: deals.map((tier) => ({
            label: tier.item_count > 1 ? `${tier.item_count} or more` : 'Special price',
            price: money(Math.round(tier.price * 100)),
            until: tier.price_until,
        })),
        addons: addons.map((addon) => {
            const most = Math.max(0, Math.min(addon.quantity_limit, addon.quantity_left));
            return {
                ...addon.toJSON(),
                price: money(Math.round(addon.price * 100)),
                choices: Array.from({ length: most }, (_, index) => index + 1),
            };
        }),
        notOnSale: status && { [status]: true },
        // Used to add up the total as choices change.
        itemJSON: scriptJSON({
            id: item.id,
            name: item.name,
            left: item.quantity_left,
            regularCents,
            tiers: deals.map((tier) => ({ count: tier.item_count, cents: Math.round(tier.price * 100) })),
            addons: addons.map((addon) => ({ id: addon.id, name: addon.name, cents: Math.round(addon.price * 100), left: addon.quantity_left, isSeat: Boolean(addon.is_seat) })),
        }),
    });
});
