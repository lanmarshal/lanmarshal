// The Discord webhooks that ticket sales are posted to. Super admins add them on the Settings page. This works without the bot.
// Whoever has the address of a webhook can post in its channel, so pages only show the end of it.
const db = require('../routes/database');
const { live } = require('./paypal');
const { refuse } = require('./signup');

const MOST = 10; // of each kind
// PAYPAL_MODE decides which kind this copy of the site uses. The page never shows or changes the others, so a development copy can't reach the real channels.
const test = !live;
const ADDRESS = /^https:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d{15,21}\/[\w-]{20,120}(?:\?thread_id=\d{15,21})?$/;
// Where they were before. These are copied once, and after that .env doesn't matter.
const EARLIER = { LIVE_SALES_ANNOUNCEMENT_WEBHOOK_URL: false, SANDBOX_SALES_ANNOUNCEMENT_WEBHOOK_URL: true };

const forSales = () => db.SalesWebhook.findAll({ where: { test }, order: [['id', 'ASC']] });

// Runs when the site starts.
async function moveFromEnv() {
    const row = await db.SiteSetting.findByPk('moved_webhooks');
    const moved = row ? JSON.parse(row.value) : [];
    const found = Object.keys(EARLIER).filter((name) => !moved.includes(name) && (process.env[name] || '').trim());
    if (!found.length) return;
    await db.sequelize.transaction(async (transaction) => {
        for (const name of found) await db.SalesWebhook.create({ test: EARLIER[name], name: 'From .env', url: process.env[name].trim() }, { transaction });
        await db.SiteSetting.upsert({ name: 'moved_webhooks', value: JSON.stringify([...moved, ...found]) }, { transaction });
    });
    console.log(`Copied ${found.join(' and ')} to the Settings page. You can remove ${found.length === 1 ? 'it' : 'them'} from .env`);
}

// For the page.
const list = async () => (await forSales()).map(({ id, name, url }) => ({ id, name, end: url.slice(-4) }));

async function add({ name, url } = {}) {
    const [label, address] = [name, url].map((value) => String(value ?? '').trim());
    if (!label || label.length > 60) throw refuse(400, 'Enter a name of up to 60 characters, such as the channel');
    if (!ADDRESS.test(address)) throw refuse(400, 'That is not the address of a Discord webhook. Copy it from the settings of the channel in Discord');
    const all = await forSales();
    if (all.some((row) => row.url === address)) throw refuse(409, 'That webhook is already in the list');
    if (all.length >= MOST) throw refuse(409, `There can be up to ${MOST} webhooks`);
    await db.SalesWebhook.create({ test, name: label, url: address });
}
const remove = (id) => db.SalesWebhook.destroy({ where: { id, test } });

// Returns whether Discord took it. The address is a secret, so it isn't logged. An error can have it in its message.
async function post({ id, url }, message, about) {
    try {
        const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(message), signal: AbortSignal.timeout(10000) });
        if (response.ok) return true;
        console.error(`Could not post ${about} with webhook ${id}: status ${response.status}`);
    } catch (error) {
        console.error(`Could not post ${about} with webhook ${id}: ${error.cause?.code || error.name}`);
    }
    return false;
}

async function tryOut(id) {
    const row = await db.SalesWebhook.findOne({ where: { id, test } });
    if (!row) throw refuse(404, 'That webhook is gone. Refresh the page');
    const message = { content: `This is a test. ${test ? 'Test sales' : 'Ticket sales'} are posted here.`, allowed_mentions: { parse: [] } };
    if (!await post(row, message, 'a test')) throw refuse(502, 'Discord did not accept it. The webhook may have been deleted there');
}

module.exports = { forSales, moveFromEnv, list, add, remove, post, tryOut };
