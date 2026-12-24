const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const db = require('../database');
const { scriptJSON, positiveInt } = require('../../lib/util');
const { hasGallery, isHidden, showPhotos } = require('../../lib/gallery');
const { buildHeaderMenu } = require('../partials/header_menu');
const { buildFooter } = require('../partials/footer');

const server = module.exports = express.Router();

// Next to the database, not with the public files, so pictures waiting for approval can't be opened by just anyone.
const folder = path.resolve('gallery');
fs.mkdirSync(folder, { recursive: true });

const MAX_PER_PERSON = 200; // for each event
const MAX_BYTES = 10 * 1024 * 1024; // the page shrinks pictures to well below this

const hasStarted = (gathering) => Boolean(gathering.date_start && gathering.date_start <= new Date());

// The IDs of the events someone had a ticket or a seat for, and of those they helped at.
async function eventsOf(userID) {
    if (!userID) return { attended: new Set(), helped: new Set() };
    const ids = async (model, user_id = userID) => (await model.findAll({ attributes: ['gathering_id'], where: { user_id } })).map((row) => row.gathering_id);
    return {
        attended: new Set([...await ids(db.GatheringTicket), ...await ids(db.SeatingSeatUsers, String(userID))]),
        helped: new Set([...await ids(db.GatheringStaff), ...await ids(db.GatheringAdmin)]),
    };
}

// This event's staff look after the galleries of earlier events too.
const isHelper = (session, mine, gatheringID) => Boolean(session.isStaff || mine.helped.has(gatheringID));
const canUpload = (session, mine, gathering) => Boolean(session.siteUID && hasGallery(gathering) && hasStarted(gathering)
    && (isHelper(session, mine, gathering.id) || mine.attended.has(gathering.id)));

server.get('/gallery{/:gatheringID}', async (req, res) => {
    const { session } = req;
    const mine = await eventsOf(session.siteUID);
    const photos = await db.GalleryPhoto.findAll({ order: [['id', 'DESC']] });
    const events = (await db.Gathering.findAll({ order: [['date_start', 'DESC'], ['id', 'DESC']] }))
        .filter(hasGallery)
        .map((gathering) => {
            const own = photos.filter((photo) => photo.gathering_id === gathering.id);
            return {
                id: gathering.id,
                name: gathering.name,
                photos: own,
                approved: own.filter((photo) => photo.approved).length,
                waiting: session.isStaff ? own.filter((photo) => !photo.approved && !isHidden(photo)).length : 0,
                hidden: session.isStaff ? own.filter(isHidden).length : 0,
                canUpload: canUpload(session, mine, gathering),
            };
        })
        .filter((event) => event.approved || event.waiting || event.hidden || event.canUpload);

    const wanted = req.params.gatheringID;
    const event = wanted ? events.find((entry) => String(entry.id) === wanted) : events.find((entry) => entry.approved) || events[0];
    if (wanted && !event) return res.redirect('/gallery');

    res.render('gallery', {
        layout: 'main',
        page_title: session.gatheringName,
        gatheringName: session.gatheringName,
        user_dropdown: buildHeaderMenu(req, res),
        footer: buildFooter(req, res),
        cartID: session.orderID,
        cartCount: session.orderCount,
        events: events.map((entry) => ({ id: entry.id, name: entry.name, waiting: entry.waiting, selected: entry === event })),
        severalEvents: events.length > 1,
        event,
        loggedIn: Boolean(session.siteUID),
        isStaff: session.isStaff,
        photos: scriptJSON(event ? await showPhotos(session, event.photos) : []),
    });
});

// The picture itself. Small versions end in _small.
server.get('/gallery/photo/:name', async (req, res) => {
    const [, file, small] = /^([0-9a-f-]{36})(_small)?\.jpg$/.exec(req.params.name) || [];
    const photo = file && await db.GalleryPhoto.findOne({ where: { file } });
    const { session } = req;
    const allowed = photo && (photo.approved || session.isStaff || (session.siteUID && photo.user_id === session.siteUID));
    if (!allowed) return res.status(404).send('Not found');
    res.set({ 'Cache-Control': `private, max-age=${photo.approved ? 86400 : 0}`, 'X-Content-Type-Options': 'nosniff' });
    res.sendFile(`${file}${small || ''}.jpg`, { root: folder }, (error) => {
        if (error && !res.headersSent) res.status(404).send('Not found');
    });
});

async function isJPEG(file) {
    if (!file || Array.isArray(file) || file.truncated || file.size > MAX_BYTES) return false;
    const handle = await fs.promises.open(file.tempFilePath);
    try {
        const { buffer } = await handle.read(Buffer.alloc(3), 0, 3, 0);
        return buffer.equals(Buffer.from([0xff, 0xd8, 0xff]));
    } finally {
        await handle.close();
    }
}

// Adds one picture. The page has already made it a JPEG, in two sizes.
server.post('/api/gallery/photos', async (req, res) => {
    const { session } = req;
    if (!session.siteUID) return res.status(401).send({ error: 'Please log in first' });
    const id = positiveInt(req.body?.gathering_id);
    const gathering = id && await db.Gathering.findByPk(id);
    const mine = await eventsOf(session.siteUID);
    if (!gathering || !canUpload(session, mine, gathering)) return res.status(403).send({ error: 'Only people who were at this event can add pictures' });
    const { photo, small } = req.files || {};
    if (!await isJPEG(photo) || !await isJPEG(small)) return res.status(400).send({ error: 'That picture could not be used' });

    const helper = isHelper(session, mine, gathering.id);
    if (!helper && await db.GalleryPhoto.count({ where: { user_id: session.siteUID, gathering_id: gathering.id } }) >= MAX_PER_PERSON) {
        return res.status(400).send({ error: `You can add up to ${MAX_PER_PERSON} pictures for each event` });
    }
    const file = randomUUID();
    await photo.mv(path.join(folder, `${file}.jpg`));
    await small.mv(path.join(folder, `${file}_small.jpg`));
    const saved = await db.GalleryPhoto.create({
        gathering_id: gathering.id, user_id: session.siteUID, file, approved: helper, approved_by: helper ? session.siteUID : null,
    });
    res.send((await showPhotos(session, [saved]))[0]);
});

// Approves, hides or deletes pictures. Approving a hidden picture shows it again. People can also delete their own.
server.post('/api/gallery/:action', async (req, res) => {
    const { session } = req;
    const { action } = req.params;
    if (!['approve', 'hide', 'delete'].includes(action)) return res.status(404).send({ error: 'Unknown action' });
    if (!session.siteUID) return res.status(401).send({ error: 'Please log in first' });
    if (action !== 'delete' && !session.isStaff) return res.status(403).send({ error: 'Staff only' });
    const ids = req.is('json') && Array.isArray(req.body?.ids) ? [...new Set(req.body.ids.map(positiveInt))] : [];
    if (!ids.length || ids.includes(null)) return res.status(400).send({ error: 'Choose a picture' });

    const photos = await db.GalleryPhoto.findAll({ where: { id: ids } });
    if (action === 'approve') {
        await db.GalleryPhoto.update({ approved: true, approved_by: session.siteUID }, { where: { id: ids, approved: false } });
    } else if (action === 'hide') {
        await db.GalleryPhoto.update({ approved: false, approved_by: session.siteUID }, { where: { id: ids, approved: true } });
    } else {
        if (!session.isStaff && photos.some((photo) => photo.user_id !== session.siteUID)) return res.status(403).send({ error: 'That is not your picture' });
        await db.GalleryPhoto.destroy({ where: { id: ids } });
        for (const { file } of photos) {
            for (const name of [`${file}.jpg`, `${file}_small.jpg`]) await fs.promises.rm(path.join(folder, name), { force: true });
        }
    }
    res.send({ ids: photos.map((photo) => photo.id) });
});
