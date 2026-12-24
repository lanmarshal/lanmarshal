const test = require('node:test');
const assert = require('node:assert/strict');
const { summarizeCart, unitPriceCents } = require('../webapp/lib/pricing');

const item = { id: 1, name: 'Seat', base_price: 50 };
const day = 24 * 60 * 60 * 1000;

test('uses the cheapest tier that applies', () => {
    const pricing = [
        { item_id: 1, item_count: 0, price: 50, price_until: null },
        { item_id: 1, item_count: 3, price: 40, price_until: null },
        { item_id: 1, item_count: 0, price: 10, price_until: new Date(Date.now() - day) },
        { item_id: 2, item_count: 0, price: 1, price_until: null },
    ];
    assert.equal(unitPriceCents(item, pricing, 1), 5000);
    assert.equal(unitPriceCents(item, pricing, 3), 4000);
});

test('charges addons once per item and adds up without rounding errors', () => {
    const { items, totalCents } = summarizeCart({
        items: [{ ...item, base_price: 19.99 }],
        addons: [{ id: 7, item_id: 1, name: 'Monitor', price: 0.1 }],
        pricing: [],
        lines: [{ id: 1, item_id: 1, quantity: 3, options: '{"7":2}' }],
    });
    assert.equal(totalCents, 3 * 1999 + 6 * 10);
    assert.equal(items.reduce((sum, entry) => sum + entry.unitCents * entry.quantity, 0), totalCents);
});

test('rejects quantities that are not whole numbers', () => {
    for (const quantity of ['process.exit()', '1.5', -1, 0]) {
        assert.throws(() => summarizeCart({ items: [item], addons: [], pricing: [], lines: [{ id: 1, item_id: 1, quantity, options: '{}' }] }));
    }
});
