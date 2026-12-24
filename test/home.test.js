const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, db } = require('./helpers');

let app, gathering, item;
const hours = (count) => new Date(Date.now() + count * 3600000);

test.before(async () => {
    app = await startApp();
    gathering = await db.Gathering.create({ name: 'LAN <b>', visible: true, date_start: hours(100), date_stop: hours(150), address1: '1 Main St', city: 'Carlisle', state: 'PA', zip: '17013' });
    item = await db.StoreItem.create({ gathering_id: gathering.id, name: 'Seat', is_seat: true, visible: true, base_price: 60, quantity_left: 5, sale_start: hours(-1), sale_end: hours(50) });
});
test.after(() => app.close());

const home = async () => (await (await app.visitor())('/')).text;

test('the home page shows when and where the event is', async () => {
    const page = await home();
    assert.match(page, new RegExp(`data-start="${gathering.date_start.toISOString()}"`));
    assert.match(page, /1 Main St[^]*Carlisle, PA 17013/);
    assert.doesNotMatch(page, /LAN <b>/);
    await gathering.update({ address1: null, city: null, state: null, zip: null });
    assert.doesNotMatch(await home(), /href="\/directions" target/);
});

test('the ticket button follows what the store sells', async () => {
    assert.match(await home(), /Get Tickets from \$60</);
    await db.StoreItemPricing.create({ item_id: item.id, price: 49.5, item_count: 1, price_until: hours(5) });
    await db.StoreItemPricing.create({ item_id: item.id, price: 40, item_count: 4 }); // only for groups
    assert.match(await home(), /Get Tickets from \$49\.50</);

    await item.update({ quantity_left: 0 });
    let page = await home();
    assert.match(page, /sold out/);
    assert.doesNotMatch(page, /Get Tickets/);

    await item.update({ quantity_left: 5, sale_start: hours(10) });
    page = await home();
    assert.match(page, /Tickets go on sale/);
    assert.doesNotMatch(page, /Get Tickets|sold out/);

    await item.update({ visible: false });
    assert.doesNotMatch(await home(), /Get Tickets|sold out|go on sale/);
});
