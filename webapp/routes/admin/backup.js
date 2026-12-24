const express = require('express');
const { scriptJSON } = require('../../lib/util');
const backups = require('../../lib/backups');
const { MIN_PASSWORD } = require('../../lib/backup_format');
const { buildHeaderMenu } = require('../partials/header_menu');
const { buildFooter } = require('../partials/footer');

const server = module.exports = express.Router();

server.get('/admin/backup', async (req, res) => {
    if (!req.session.isSuperAdmin) return res.redirect('/');
    res.render('admin_backup', {
        layout: 'main',
        page_title: req.session.gatheringName,
        gatheringName: req.session.gatheringName,
        user_dropdown: buildHeaderMenu(req, res),
        footer: buildFooter(req, res),
        cartID: req.session.orderID,
        cartCount: req.session.orderCount,
        MIN_PASSWORD,
        backupJSON: scriptJSON(await backups.overview()),
    });
});

// Only full backups, and only the one that was made last. Automatic ones never leave the server.
server.get('/admin/backup/download/:token', (req, res) => {
    if (!req.session.isSuperAdmin) return res.redirect('/');
    const file = backups.downloadPath(req.params.token);
    if (!file) return res.redirect('/admin/backup');
    res.set('Cache-Control', 'no-store');
    res.download(file, backups.state.download.name, { dotfiles: 'allow' });
});

server.use('/api/admin/backup', (req, res, next) => {
    if (!req.session.isSuperAdmin) return res.status(403).send({ error: 'Super admins only' });
    next();
});

// Answers with how things are after "action", or with why it was refused.
const answer = (action) => async (req, res) => {
    try {
        const reply = await action(req);
        res.send(reply || await backups.overview());
    } catch (error) {
        if (!error.forVisitor) throw error;
        res.status(error.status).send({ error: error.message });
    }
};
const who = ({ session }) => ({ user_id: session.siteUID, steamID: session.steamID });

server.get('/api/admin/backup', answer(() => null));
server.post('/api/admin/backup/full', answer((req) => { backups.makeFull(req.body?.password, req.session.siteUID); }));
server.post('/api/admin/backup/upload', answer((req) => backups.startUpload(req.body?.size)));
server.post('/api/admin/backup/upload/:id', express.raw({ type: 'application/octet-stream', limit: backups.CHUNK }), answer((req) => backups.addToUpload(req.params.id, Number(req.query.from), req.body)));
server.post('/api/admin/backup/check', answer((req) => { backups.stage(req.body || {}, who(req)); }));
server.post('/api/admin/backup/cancel', answer(async () => {
    if (backups.state.job?.state !== 'working') await backups.dropStaged();
}));
server.post('/api/admin/backup/restore', answer((req) => {
    const { id, env, confirm } = req.body || {};
    if (confirm !== 'RESTORE') return Promise.reject(Object.assign(new Error('Type RESTORE to confirm'), { status: 400, forVisitor: true }));
    backups.restore({ id, env: env === true }, req.session.siteUID);
    return { restoring: true };
}));
