// Works out what a cart costs. All sums are done in cents to avoid rounding errors.

const toCents = (price) => Math.round(Number(price) * 100);
const formatCents = (cents) => (cents / 100).toFixed(2);

// Lowest price the item qualifies for, given how many are in the cart.
// A price tier with no end date never expires.
function unitPriceCents(item, pricing, count, now = Date.now()) {
    let best = toCents(item.base_price);
    for (const tier of pricing) {
        if (tier.item_id != item.id || tier.item_count > count) continue;
        if (tier.price_until != null && new Date(tier.price_until).getTime() < now) continue;
        best = Math.min(best, toCents(tier.price));
    }
    return best;
}

// Returns { items: [{ name, sku, unitCents, quantity }], totalCents }.
// Throws if the cart refers to something that is no longer for sale.
function summarizeCart({ lines, items, addons, pricing }) {
    const counts = {};
    for (const line of lines) {
        counts[line.item_id] = (counts[line.item_id] || 0) + Number(line.quantity);
    }

    const summary = [];
    for (const line of lines) {
        const item = items.find((candidate) => candidate.id == line.item_id);
        const quantity = Number(line.quantity);
        if (!item || !Number.isInteger(quantity) || quantity < 1) {
            throw new Error(`Cart line ${line.id} is not valid`);
        }
        summary.push({
            name: item.name,
            sku: String(line.id),
            unitCents: unitPriceCents(item, pricing, counts[line.item_id]),
            quantity,
        });

        for (const [addonID, value] of Object.entries(JSON.parse(line.options || '{}'))) {
            const addon = addons.find((candidate) => candidate.id == addonID && candidate.item_id == item.id);
            const perItem = Number(value);
            if (!addon || !Number.isInteger(perItem) || perItem < 1) {
                throw new Error(`Cart line ${line.id} has an invalid addon`);
            }
            summary.push({
                name: addon.name,
                sku: `${line.id}.${addonID}`,
                unitCents: toCents(addon.price),
                quantity: perItem * quantity,
            });
        }
    }

    const totalCents = summary.reduce((sum, entry) => sum + entry.unitCents * entry.quantity, 0);
    return { items: summary, totalCents };
}

// How many of each item and extra some cart lines use, as Maps of ID to count.
// An extra that is a seat also uses up one of the item it was added to.
function stockUsed(lines, addons) {
    const used = { items: new Map(), addons: new Map() };
    const add = (map, id, count) => map.set(id, (map.get(id) || 0) + count);
    for (const line of lines) {
        const quantity = Number(line.quantity);
        add(used.items, Number(line.item_id), quantity);
        for (const [addonID, perItem] of Object.entries(JSON.parse(line.options || '{}'))) {
            add(used.addons, Number(addonID), Number(perItem) * quantity);
            if (addons.find((addon) => addon.id == addonID)?.is_seat) add(used.items, Number(line.item_id), Number(perItem) * quantity);
        }
    }
    return used;
}

// What there isn't enough of, such as ["Only 2 left of Shirt"]. Empty when everything is in stock.
function shortages({ lines, items, addons }) {
    const used = stockUsed(lines, addons);
    const short = (list, counts) => list
        .filter((entry) => (counts.get(entry.id) || 0) > entry.quantity_left)
        .map((entry) => (entry.quantity_left > 0 ? `Only ${entry.quantity_left} left of ${entry.name}` : `${entry.name} is sold out`));
    return [...short(items, used.items), ...short(addons, used.addons)];
}

module.exports = { summarizeCart, unitPriceCents, formatCents, stockUsed, shortages };
