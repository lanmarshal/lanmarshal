const express = require('express');
const db = require('../database');
const { positiveInt } = require('../../lib/util');
const { currentWaiver, isPDF, addWaiver, useWaiver, deleteWaiver, sendWaiver, sendPhoto, deletePhoto } = require('../../lib/waiver_files');
const { keptNames } = require('../../lib/delete_data');
const { buildHeaderMenu } = require('../partials/header_menu');
const { buildFooter } = require('../partials/footer');

const server = module.exports = express.Router();

// Whose waivers were received at this event, or still have to be, with the photos of them.
async function signedWaivers(gathering_id) {
    const photos = await db.WaiverPhoto.findAll({ where: { gathering_id }, order: [['id', 'ASC']] });
    const pictured = new Set(photos.map((photo) => photo.user_id));
    const waivers = (await db.Waiver.findAll({ where: { gathering_id } })).filter((waiver) => waiver.under_18 || waiver.received_at || pictured.has(waiver.user_id));
    const names = new Map((await db.User.findAll({ attributes: ['id', 'name'], where: { id: waivers.flatMap((waiver) => [waiver.user_id, waiver.received_by]).filter(Boolean) } })).map((user) => [user.id, user.name]));
    for (const [id, name] of await keptNames([...names.keys()])) names.set(id, name);
    return waivers.map((waiver) => ({
        name: names.get(waiver.user_id) || 'Unknown',
        under_18: waiver.under_18,
        received: waiver.received_at,
        by: names.get(waiver.received_by) || 'Unknown',
        photos: photos.filter((photo) => photo.user_id === waiver.user_id).map(({ id }, i) => ({ id, number: i + 1 })),
    })).sort((a, b) => a.name.localeCompare(b.name));
}

server.get('/admin/waiver', async (req, res) => {
    if (!req.session.isSuperAdmin) return res.redirect('/');
    const current = await currentWaiver();
    const uploads = (await db.WaiverFile.findAll({ order: [['id', 'DESC']] })).filter((row) => row.file);
    const names = new Map((await db.User.findAll({ attributes: ['id', 'name'], where: { id: uploads.map((row) => row.created_by) } })).map((user) => [user.id, user.name]));
    res.render('admin_waiver', {
        layout: 'main',
        page_title: req.session.gatheringName,
        gatheringName: req.session.gatheringName,
        user_dropdown: buildHeaderMenu(req, res),
        footer: buildFooter(req, res),
        cartID: req.session.orderID,
        cartCount: req.session.orderCount,
        signed: await signedWaivers(req.session.gatheringID),
        waivers: uploads.map((row) => ({ id: row.id, name: row.name, by: row.created_by && (names.get(row.created_by) || 'Unknown'), date: row.createdAt, current: row.id === current?.id })),
    });
});

async function findWaiver(id) {
    const row = await db.WaiverFile.findByPk(positiveInt(id));
    return row?.file ? row : null;
}

server.get('/admin/waiver/:id', async (req, res) => {
    if (!req.session.isSuperAdmin) return res.redirect('/');
    const row = await findWaiver(req.params.id);
    if (!row) return res.redirect('/admin/waiver');
    sendWaiver(res, row);
});

server.get('/admin/waiver/photo/:id', async (req, res) => {
    if (!req.session.isSuperAdmin) return res.redirect('/');
    const photo = await db.WaiverPhoto.findByPk(positiveInt(req.params.id));
    if (!photo) return res.redirect('/admin/waiver');
    sendPhoto(res, photo);
});

server.post('/api/admin/waiver/photo/:id/delete', async (req, res) => {
    if (!req.session.isSuperAdmin) return res.status(403).send({ error: 'Super admins only' });
    const photo = await db.WaiverPhoto.findByPk(positiveInt(req.params.id));
    if (photo) await deletePhoto(photo);
    res.send({ saved: true });
});

server.post('/api/admin/waiver', async (req, res) => {
    if (!req.session.isSuperAdmin) return res.status(403).send({ error: 'Super admins only' });
    const file = req.files?.file;
    if (!await isPDF(file)) return res.status(400).send({ error: 'Choose a PDF of up to 10 MB' });
    await addWaiver(file, req.session.siteUID);
    res.send({ saved: true });
});

server.post('/api/admin/waiver/:id/:action', async (req, res) => {
    if (!req.session.isSuperAdmin) return res.status(403).send({ error: 'Super admins only' });
    const { id, action } = req.params;
    if (!['use', 'delete'].includes(action)) return res.status(404).send({ error: 'Unknown action' });
    const row = await findWaiver(id);
    if (!row) return res.status(404).send({ error: 'That waiver is gone. Refresh the page' });
    if (action === 'use') {
        await useWaiver(row);
    } else {
        if (row.id === (await currentWaiver()).id) return res.status(400).send({ error: 'This one is in use. Choose another one first' });
        await deleteWaiver(row);
    }
    res.send({ saved: true });
});
