const express = require('express');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const db = require('../database');
const { siteURL, positiveInt } = require('../../lib/util');
const { ask, cancel, approve, decline, blockers, summary, daysLeft } = require('../../lib/delete_data');
const { collect, makeDownload } = require('../../lib/my_data');
const cleanup = require('../../lib/cleanup');
const { buildHeaderMenu } = require('../partials/header_menu');
const { buildFooter } = require('../partials/footer');

const server = module.exports = express.Router();

const busy = new Set(); // whose download is being made

// Only ever about whoever is logged in.
server.post('/profile/data', async (req, res) => {
    const user = req.session.siteUID ? await db.User.findByPk(req.session.siteUID) : null;
    if (!user) return res.redirect('/');
    if (busy.has(user.id)) return res.status(429).send('Your download is already on its way. Wait until it is done, and then try again.');
    busy.add(user.id);
    try {
        await db.DataDownload.create({ user_id: user.id });
        const data = await collect(user);
        res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="my-information-${new Date().toISOString().slice(0, 10)}.zip"`, 'Cache-Control': 'no-store' });
        await pipeline(Readable.from(makeDownload(data, siteURL(req)), { objectMode: false }), res);
    } catch (error) {
        if (!res.headersSent) throw error;
        // Cancelled, or it went wrong halfway. The browser then says that the download failed.
        if (error.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error(`Could not finish the download of user ${user.id}:`, error);
        res.destroy();
    } finally {
        busy.delete(user.id);
    }
});

// ---- Asking to delete it ----

// Runs a change, and sends what is in the way of it. These only take JSON, because other sites can't send that with someone's login.
const change = (work) => async (req, res) => {
    if (!req.is('json')) return res.status(400).send({ error: 'Send this as JSON' });
    try {
        await work(req);
        res.send({});
    } catch (error) {
        if (!error.forVisitor) throw error;
        res.status(error.status).send({ error: error.message });
    }
};
const loggedIn = (req, res, next) => (req.session.siteUID ? next() : res.status(401).send({ error: 'Please log in first' }));

server.post('/api/profile/delete', loggedIn, change(async (req) => {
    const user = await db.User.findByPk(req.session.siteUID);
    if (user && req.body.sure) await ask(user);
}));
server.post('/api/profile/delete/cancel', loggedIn, change((req) => cancel(req.session.siteUID)));

// ---- For super admins ----

const pageData = (req, res) => ({
    layout: 'main',
    page_title: req.session.gatheringName,
    gatheringName: req.session.gatheringName,
    user_dropdown: buildHeaderMenu(req, res),
    footer: buildFooter(req, res),
    cartID: req.session.orderID,
    cartCount: req.session.orderCount,
});
const showDays = (request) => {
    const days = daysLeft(request);
    return { days: Math.abs(days), late: days < 0, soon: days <= 7, today: days === 0, one: Math.abs(days) === 1 };
};
const STATES = { done: 'Deleted', refused: 'Refused', cancelled: 'Cancelled by them' };

server.get('/admin/data', async (req, res) => {
    if (!req.session.isSuperAdmin) return res.redirect('/');
    const newest = { order: [['id', 'DESC']], limit: 200 };
    const [downloads, waiting, decided] = await Promise.all([
        db.DataDownload.findAll(newest),
        db.DeletionRequest.findAll({ where: { state: 'waiting' }, order: [['id', 'ASC']] }),
        db.DeletionRequest.findAll({ where: { state: Object.keys(STATES) }, ...newest }),
    ]);
    const ids = [...downloads, ...waiting, ...decided].flatMap((row) => [row.user_id, row.decided_by]).filter(Boolean);
    const names = new Map((await db.User.findAll({ attributes: ['id', 'name'], where: { id: ids } })).map((user) => [user.id, user.name]));
    const nameOf = (id) => names.get(id) || 'Unknown';
    await db.CleanupNotice.update({ seen: true }, { where: { seen: false } });
    res.render('admin_data', {
        ...pageData(req, res),
        cleanup: await cleanup.overview(),
        waiting: waiting.map((row) => ({ id: row.id, name: nameOf(row.user_id), date: row.createdAt, ...showDays(row) })),
        decided: decided.map((row) => ({ name: nameOf(row.user_id), state: STATES[row.state], reason: row.reason, by: row.decided_by && nameOf(row.decided_by), date: row.decided_at })),
        downloads: downloads.map((row) => ({ name: nameOf(row.user_id), date: row.createdAt })),
    });
});

// What would happen with one person's information, to approve or refuse it.
server.get('/admin/data/:id', async (req, res) => {
    if (!req.session.isSuperAdmin) return res.redirect('/');
    const request = await db.DeletionRequest.findOne({ where: { id: positiveInt(req.params.id), state: 'waiting' } });
    const user = request && await db.User.findByPk(request.user_id);
    if (!user) return res.redirect('/admin/data');
    res.render('admin_data_request', {
        ...pageData(req, res),
        id: request.id, name: user.name, avatar: user.steamAvatar, date: request.createdAt, ...showDays(request),
        own: user.id === req.session.siteUID, blockers: await blockers(user), ...await summary(user),
    });
});

server.use('/api/admin/data', (req, res, next) => (req.session.isSuperAdmin ? next() : res.status(403).send({ error: 'Super admins only' })));
server.post('/api/admin/data/hold/:event', change((req) => cleanup.setHold(positiveInt(req.params.event), req.body.hold === 'yes')));
server.post('/api/admin/data/:id/approve', change(async (req) => { if (req.body.sure) await approve(positiveInt(req.params.id), req.session.siteUID); }));
server.post('/api/admin/data/:id/refuse', change((req) => decline(positiveInt(req.params.id), req.session.siteUID, req.body.reason)));
