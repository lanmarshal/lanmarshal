// The Settings page, the first setup of a new site, and what the site says about privacy.
const { version } = require('../../../package.json');
const { randomUUID } = require('node:crypto');
const express = require('express');
const db = require('../database');
const { isOver } = require('../../lib/events');
const settings = require('../../lib/settings');
const webhooks = require('../../lib/sales_webhooks');
const identity = require('../../lib/identity');
const { SIGNS } = require('../../lib/signs');
const features = require('../../lib/features');
const { live } = require('../../lib/paypal');
const setup = require('../../lib/setup');
const { listKeys, hasAddress, has, addKeys } = require('../../lib/env_file');
const { needIdle, restartSite } = require('../../lib/backups');
const { run } = require('../../lib/cleanup');
const { look } = require('../../lib/discord_invite');
const { imageTypes, positiveInt, siteURL } = require('../../lib/util');
const { buildHeaderMenu } = require('../partials/header_menu');
const { buildFooter } = require('../partials/footer');

const server = module.exports = express.Router();
const boot = randomUUID(); // another one after each start, so that a page can tell when the site is back

const pageData = (req, res) => ({
    layout: 'main',
    page_title: req.session.gatheringName,
    gatheringName: req.session.gatheringName,
    user_dropdown: buildHeaderMenu(req, res),
    footer: buildFooter(req, res),
    cartID: req.session.orderID,
    cartCount: req.session.orderCount,
});
// Only takes JSON, because other sites can't send that with someone's login.
const answer = (work) => async (req, res) => {
    if (!req.is('json')) return res.status(400).send({ error: 'Send this as JSON' });
    try {
        const { restart, next } = await work(req, res) || {};
        if (restart) restartSite();
        res.send({ boot: restart ? boot : undefined, next });
    } catch (error) {
        if (!error.forVisitor) throw error;
        res.status(error.status).send({ error: error.message });
    }
};

// ---- A new site ----

// Goes before the pages: there is nothing to show until someone has set it up.
const waitForSetup = (req, res, next) => {
    if (!setup.state.blocked || ['/setup', '/api/setup', '/api/started'].includes(req.path)) return next();
    if (req.path.startsWith('/api/')) return res.status(503).send({ error: 'This site is not set up yet' });
    res.redirect('/setup');
};
const setupServer = express.Router();
setupServer.use(waitForSetup);
setupServer.get('/api/started', (req, res) => res.set('Cache-Control', 'no-store').send({ boot }));
setupServer.get('/setup', async (req, res) => {
    if (!setup.state.code) return res.redirect('/');
    const [steam, ...others] = listKeys().filter((key) => !key.set || key.needed);
    const claim = !await setup.hasAdmin();
    // While nobody could log in yet, the Steam key can be wrong, so then it can be replaced.
    const again = steam.set && claim && { ...steam, needed: false, label: 'Another Steam API key', about: 'There is one already. Only fill this in if logging in did not work' };
    res.render('setup', { layout: false, steam: steam.set ? again : steam, others, askAddress: !hasAddress(), claim, askName: claim && !settings.isSaved('group_name'), askContact: claim && !settings.isSaved('contact_email') });
});
setupServer.post('/api/setup', answer(async (req, res) => {
    setup.checkCode(req.body.code);
    needIdle();
    const steam = has('AUTH_STEAM_API_KEY');
    if (!steam && !String(req.body.AUTH_STEAM_API_KEY || '').trim()) throw Object.assign(new Error('Enter a Steam API key'), { status: 400, forVisitor: true });
    if (!hasAddress() && !req.body.address) throw Object.assign(new Error('Enter the address of the site'), { status: 400, forVisitor: true });
    const claims = !await setup.hasAdmin();
    const missing = claims ? ['group_name', 'contact_email'].filter((name) => !settings.isSaved(name)) : [];
    for (const name of missing) settings.check(name, req.body[name]);
    const added = addKeys(req.body, claims ? 'AUTH_STEAM_API_KEY' : null);
    if (missing.length) await settings.set(Object.fromEntries(missing.map((name) => [name, req.body[name]])));
    if (claims) res.cookie(setup.COOKIE, setup.state.code, { httpOnly: true, sameSite: 'lax', maxAge: 3600000 });
    return { restart: added.length > 0, next: claims ? '/auth/steam' : '/' };
}));

// ---- Settings ----

server.get('/admin/settings', async (req, res) => {
    if (!req.session.isSuperAdmin) return res.redirect('/');
    const values = settings.current();
    const keys = listKeys();
    res.render('admin_settings', {
        ...pageData(req, res),
        values, signs: Object.entries(SIGNS).map(([name, { label }]) => ({ name, label, chosen: name === values.sign })), most: identity.MAX_PICTURE,
        discord: settings.currentDiscord(), minorYears: settings.minorYears(values),
        keys, askAddress: !hasAddress(), noSecret: !has('SESSION_SECRET'), missing: keys.some((key) => !key.set) || !hasAddress() || !has('SESSION_SECRET'),
        features: Object.entries(features.FEATURES).map(([name, { label, about }]) => ({ name, label, about, on: features.isOn(name) })),
        door: Object.entries({ off: 'Off', start: 'From the start of the event', always: 'Always' }).map(([name, label]) => ({ name, label, chosen: name === values.door_mode })),
        salesEndEarly: await salesEndEarly(req.session.gatheringID),
        hooks: await webhooks.list(),
        version,
        testServer: process.env.DISCORD_MODE === 'test', livePayments: live,
    });
});
server.use('/api/admin/settings', (req, res, next) => (req.session.isSuperAdmin ? next() : res.status(403).send({ error: 'Super admins only' })));
server.post('/api/admin/settings', answer(async (req) => {
    needIdle();
    const { changed, restart } = await settings.save(req.body);
    if (changed.length) console.log(`User ${req.session.siteUID} changed these settings: ${changed.join(', ')}`);
    run().catch((error) => console.error('Could not clean up old events:', error)); // so that Data Requests shows what this changes
    return { restart };
}));
server.post('/api/admin/settings/features', answer(async (req) => {
    await features.save(req.body);
    console.log(`User ${req.session.siteUID} switched off: ${settings.current().features_off.join(', ') || 'nothing'}`);
}));
server.post('/api/admin/settings/payments', answer(async (req) => {
    const { paypal_on, door_mode, door_limit } = req.body;
    if (!paypal_on && door_mode === 'off') throw Object.assign(new Error('Leave at least one way to pay on. To sell nothing, switch off the store'), { status: 400, forVisitor: true });
    await settings.set({ paypal_on, door_mode, door_limit });
    console.log(`User ${req.session.siteUID} set the ways to pay: PayPal ${paypal_on ? 'on' : 'off'}, at the door ${door_mode}`);
}));
// Whether nothing can be bought once the event has started, because the sale of its tickets ends before that.
async function salesEndEarly(id) {
    const event = await db.Gathering.findByPk(id);
    if (settings.current().door_mode === 'off' || !event?.date_start || isOver(event)) return false;
    const items = await db.StoreItem.findAll({ where: { gathering_id: [0, id], is_seat: true, visible: true } });
    return items.every((item) => new Date(item.sale_end) <= new Date(event.date_start));
}
// A picture arrives as it is, and not in a form. Other sites can't send that with someone's login either.
const readPicture = express.raw({ type: Object.keys(imageTypes), limit: identity.MAX_PICTURE });
const pictureReply = (kind) => ({ own: Boolean(identity.pictureOf(kind)), src: identity.addressOf(kind) });
server.post('/api/admin/settings/pictures/:kind', readPicture, async (req, res) => {
    const { kind } = req.params;
    try {
        needIdle();
        await identity.savePicture(kind, String(req.get('content-type')).split(';')[0].trim(), req.body);
        console.log(`User ${req.session.siteUID} changed the ${kind} of the site`);
        res.send(pictureReply(kind));
    } catch (error) {
        if (!error.forVisitor) throw error;
        res.status(error.status).send({ error: error.message });
    }
});
server.post('/api/admin/settings/pictures/:kind/remove', async (req, res) => {
    const { kind } = req.params;
    if (!req.is('json') || !Object.hasOwn(identity.KINDS, kind)) return res.status(400).send({ error: 'There is no such picture' });
    await identity.removePicture(kind);
    console.log(`User ${req.session.siteUID} removed the ${kind} of the site`);
    res.send(pictureReply(kind));
});
server.get('/api/admin/settings/discord', async (req, res) => {
    try {
        res.send(await look(String(req.query.server || ''), `${siteURL(req)}/auth/discord/authenticate`));
    } catch (error) {
        if (!error.forVisitor) throw error;
        res.status(error.status).send({ error: error.message });
    }
});
server.post('/api/admin/settings/keys', answer((req) => {
    needIdle();
    const added = addKeys(req.body);
    if (added.length) console.log(`User ${req.session.siteUID} added these keys to .env: ${added.join(', ')}`);
    return { restart: added.length > 0 };
}));

server.post('/api/admin/settings/webhooks', answer(async (req) => {
    await webhooks.add(req.body);
    console.log(`User ${req.session.siteUID} added a webhook for sales`);
}));
server.post('/api/admin/settings/webhooks/:id/test', answer((req) => webhooks.tryOut(positiveInt(req.params.id))));
server.post('/api/admin/settings/webhooks/:id/remove', answer(async (req) => {
    if (await webhooks.remove(positiveInt(req.params.id))) console.log(`User ${req.session.siteUID} removed a webhook for sales`);
}));

// ---- Privacy ----

server.get('/privacy', (req, res) => {
    const values = settings.current();
    res.render('privacy', { ...pageData(req, res), ...values, minorYears: settings.minorYears(values), loggedIn: Boolean(req.session.siteUID), oneYear: values.address_years === 1 });
});

module.exports.setupServer = setupServer;
