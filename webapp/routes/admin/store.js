const express = require('express');
const db = require('../database');
const { formatCents } = require('../../lib/pricing');
const { parseDate, positiveInt } = require('../../lib/util');
const { buildHeaderMenu } = require('../partials/header_menu');
const { buildFooter } = require('../partials/footer');

const server = module.exports = express.Router();

const byID = [['id', 'ASC']];
const toCents = (price) => Math.round(Number(price) * 100);
const money = (price) => `$${formatCents(toCents(price))}`;

server.use('/admin/store', (req, res, next) => {
    if (!req.session.isAdmin) return res.redirect('/');
    next();
});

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

// A value typed into a form that can't be saved. The message is shown above the form.
class FormProblem extends Error {}

function readText(value, label) {
    const text = String(value ?? '').trim();
    if (!text) throw new FormProblem(`Enter a ${label}`);
    return text;
}

function readPrice(value, label) {
    const text = String(value ?? '').trim();
    if (!/^\d{1,6}(\.\d{1,2})?$/.test(text)) throw new FormProblem(`Enter a ${label}, such as 45 or 45.50`);
    return Number(text);
}

function readCount(value, label, least = 0) {
    const text = String(value ?? '').trim();
    if (!/^\d{1,9}$/.test(text) || Number(text) < least) throw new FormProblem(`Enter a whole number of at least ${least} for ${label}`);
    return Number(text);
}

function readDate(value, label) {
    try {
        return parseDate(value);
    } catch {
        throw new FormProblem(`Enter a date and time for ${label}`);
    }
}

// Runs a form's code. Returns its problem as text, or null if it worked.
async function problemWith(save) {
    try {
        await save();
        return null;
    } catch (error) {
        if (error instanceof FormProblem) return error.message;
        throw error;
    }
}

// Older items have a copy of their regular price among the special prices. It changes nothing, so it isn't shown.
const isRegularPrice = (tier) => !tier.item_count && !tier.price_until;

function saleStatus(item, now = new Date()) {
    if (!item.visible) return { label: 'Hidden', style: 'secondary' };
    if (!item.sale_start || !item.sale_end) return { label: 'No sale dates', style: 'warning' };
    if (item.sale_start > now) return { label: 'Not on sale yet', style: 'info' };
    if (item.sale_end < now) return { label: 'Sales ended', style: 'secondary' };
    if (item.quantity_left < 1) return { label: 'Sold out', style: 'warning' };
    return { label: 'On sale', style: 'success' };
}

server.get('/admin/store', async (req, res) => {
    const gatherings = new Map((await db.Gathering.findAll()).map((gathering) => [gathering.id, gathering.name]));
    const [prices, extras] = [await db.StoreItemPricing.findAll(), await db.StoreItemAddon.findAll()];
    const count = (list, item) => list.filter((entry) => entry.item_id === item.id).length;
    const items = (await db.StoreItem.findAll({ order: [['id', 'DESC']] })).map((item) => ({
        ...item.toJSON(),
        price: money(item.base_price),
        status: saleStatus(item),
        prices: count(prices.filter((tier) => !isRegularPrice(tier)), item),
        extras: count(extras, item),
        event: item.gathering_id ? gatherings.get(item.gathering_id) || 'Deleted event' : 'Every event',
        isHere: [0, req.session.gatheringID].includes(item.gathering_id),
    }));
    res.render('admin_store', {
        ...pageData(req, res),
        items: items.filter((item) => item.isHere),
        otherItems: items.filter((item) => !item.isHere),
    });
});

// The page for one item, or for a new one when item is null.
// After a problem, "typed" has what was entered in the details form, so it isn't lost.
async function renderItem(req, res, item, problem, typed) {
    const gatherings = await db.Gathering.findAll({ order: [['createdAt', 'DESC'], ['id', 'DESC']] });
    const now = new Date();
    let shown = item?.toJSON();
    if (!shown) {
        // Suggest selling until the event starts, or for a year if it already has.
        const start = gatherings.find((gathering) => gathering.id === req.session.gatheringID)?.date_start;
        const nextYear = new Date(now);
        nextYear.setFullYear(now.getFullYear() + 1);
        shown = {
            gathering_id: req.session.gatheringID, image: '/images/lanparty.png', is_seat: true, visible: false,
            sale_start: now, sale_end: start > now ? start : nextYear,
        };
    }
    const values = { ...shown, quantity_left: Math.max(0, shown.quantity_left), ...typed };
    const events = [{ id: 0, name: 'Every event' }, ...gatherings.map(({ id, name }) => ({ id, name }))];
    if (!events.some(({ id }) => id == values.gathering_id)) events.push({ id: values.gathering_id, name: 'Deleted event' });

    const tiers = item ? await db.StoreItemPricing.findAll({ where: { item_id: item.id }, order: [['item_count', 'ASC'], ['id', 'ASC']] }) : [];
    const extras = item ? await db.StoreItemAddon.findAll({ where: { item_id: item.id }, order: byID }) : [];

    if (problem) res.status(400);
    res.render('admin_store_item', {
        ...pageData(req, res),
        problem,
        saved: !problem && 'saved' in req.query,
        item: item && { ...item.toJSON(), status: saleStatus(item), price: money(item.base_price) },
        values,
        events,
        prices: tiers.filter((tier) => !isRegularPrice(tier)).map((tier) => ({
            ...tier.toJSON(),
            item_count: Math.max(1, tier.item_count),
            label: tier.item_count > 1 ? `${tier.item_count} or more` : 'Any quantity',
            price_text: money(tier.price),
            ended: Boolean(tier.price_until && tier.price_until < now),
            noEffect: toCents(tier.price) >= toCents(item.base_price),
        })),
        extras: extras.map((extra) => ({ ...extra.toJSON(), left: Math.max(0, extra.quantity_left), price_text: money(extra.price) })),
    });
}

// How much the number left was changed by. Saving the change, and not the number itself,
// keeps count of anything sold while the form was open.
function readLeftChange(body) {
    const left = readCount(body.quantity_left, 'how many are left');
    const was = Number.parseInt(body.quantity_left_was, 10);
    if (Number.isNaN(was)) throw new FormProblem('Refresh the page and try again');
    return left - was;
}

async function readItem(body) {
    const values = {
        name: readText(body.name, 'name'),
        description: String(body.description ?? '').trim(),
        image: String(body.image ?? '').trim(),
        gathering_id: readCount(body.gathering_id, 'the event'),
        base_price: readPrice(body.base_price, 'price'),
        quantity_start: readCount(body.quantity_start, 'how many there are to sell'),
        sale_start: readDate(body.sale_start, 'when sales start'),
        sale_end: readDate(body.sale_end, 'when sales end'),
        visible: body.visible === '1',
        is_seat: body.is_seat === '1',
    };
    if (!values.sale_start || !values.sale_end) throw new FormProblem('Choose when sales start and end');
    if (values.sale_end <= values.sale_start) throw new FormProblem('Sales must end after they start');
    return values;
}

// What was typed, to show again after a problem. A date that can't be read is left empty.
function typedItem(body) {
    const date = (value) => { try { return parseDate(value); } catch { return null; } };
    return {
        ...body, visible: body.visible === '1', is_seat: body.is_seat === '1',
        sale_start: date(body.sale_start), sale_end: date(body.sale_end),
    };
}

server.get('/admin/store/new', (req, res) => renderItem(req, res, null));

server.post('/admin/store/new', async (req, res) => {
    const body = req.body || {};
    let item;
    const problem = await problemWith(async () => {
        const values = await readItem(body);
        item = await db.StoreItem.create({ ...values, quantity_left: values.quantity_start, locked: false });
    });
    if (problem) return renderItem(req, res, null, problem, typedItem(body));
    res.redirect(`/admin/store/${item.id}?saved`);
});

// Every address below is about one item.
server.use('/admin/store/:itemID', async (req, res, next) => {
    const id = positiveInt(req.params.itemID);
    res.locals.item = id && await db.StoreItem.findByPk(id);
    if (!res.locals.item) return res.redirect('/admin/store');
    next();
});

// Saves one form, then shows the item again. "typed" is only for the details form.
async function saveForm(req, res, save, typed) {
    const { item } = res.locals;
    const problem = await problemWith(save);
    if (!problem) return res.redirect(`/admin/store/${item.id}?saved`);
    await item.reload();
    return renderItem(req, res, item, problem, typed);
}

server.get('/admin/store/:itemID', (req, res) => renderItem(req, res, res.locals.item));

server.post('/admin/store/:itemID', (req, res) => {
    const { item } = res.locals;
    const body = req.body || {};
    return saveForm(req, res, async () => {
        const values = await readItem(body);
        const change = readLeftChange(body);
        await db.sequelize.transaction(async (transaction) => {
            await item.update(values, { transaction });
            if (change) await item.increment('quantity_left', { by: change, transaction });
            // The regular price is on the item itself. See isRegularPrice.
            const where = { item_id: item.id };
            await db.StoreItemPricing.destroy({ where: { ...where, item_count: 0, price_until: null }, transaction });
            await db.StoreItemPricing.update({ gathering_id: item.gathering_id }, { where, transaction });
            await db.StoreItemAddon.update({ gathering_id: item.gathering_id }, { where, transaction });
        });
    }, typedItem(body));
});

const readTier = (body) => ({
    item_count: readCount(body.item_count, 'how many must be bought', 1),
    price: readPrice(body.price, 'price'),
    price_until: readDate(body.price_until, 'when the price ends'),
});

const readExtra = (body) => ({
    name: readText(body.name, 'name'),
    description: String(body.description ?? '').trim(),
    price: readPrice(body.price, 'price'),
    quantity_start: readCount(body.quantity_start, 'how many there are to sell'),
    quantity_limit: readCount(body.quantity_limit, 'the most per item', 1),
    is_seat: body.is_seat === '1',
});

// Special prices and extras are added, changed and deleted the same way.
for (const [kind, model, read] of [['prices', db.StoreItemPricing, readTier], ['extras', db.StoreItemAddon, readExtra]]) {
    const isExtra = kind === 'extras';
    server.post(`/admin/store/:itemID/${kind}`, (req, res) => saveForm(req, res, async () => {
        const { id, gathering_id } = res.locals.item;
        const values = read(req.body || {});
        if (isExtra) values.quantity_left = values.quantity_start;
        await model.create({ ...values, item_id: id, gathering_id });
    }));

    const entry = (req, res) => ({ id: positiveInt(req.params.entryID), item_id: res.locals.item.id });
    server.post(`/admin/store/:itemID/${kind}/:entryID`, (req, res) => saveForm(req, res, async () => {
        const body = req.body || {};
        const values = read(body);
        const change = isExtra && readLeftChange(body);
        const where = entry(req, res);
        await db.sequelize.transaction(async (transaction) => {
            await model.update(values, { where, transaction });
            if (change) await model.increment('quantity_left', { by: change, where, transaction });
        });
    }));
    server.post(`/admin/store/:itemID/${kind}/:entryID/delete`, (req, res) => saveForm(req, res, async () => {
        await model.destroy({ where: entry(req, res) });
    }));
}
