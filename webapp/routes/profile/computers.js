// Changes to the computers on someone's profile.
const express = require('express');
const db = require('../database');
const { positiveInt } = require('../../lib/util');
const { inTurn, refuse } = require('../../lib/signup');
const { isJPEG } = require('../../lib/waiver_files');
const { listEvents } = require('../../lib/events');
const { MAX_COMPUTERS, MAX_BROUGHT, MAX_PHOTOS, readSpecs, keepCopies, computersOf, needOwn, savePhoto, tidyPhotos, maySee, sendPhoto } = require('../../lib/computers');

const server = module.exports = express.Router();

const MAX_BYTES = 10 * 1024 * 1024; // the page shrinks pictures to well below this

server.get('/computers/photo/:name', async (req, res) => {
    const [, file, small] = /^([0-9a-f-]{36})(_small)?\.jpg$/.exec(req.params.name) || [];
    if (!file || !await maySee(req.session, file)) return res.status(404).send('Not found');
    res.set({ 'Cache-Control': 'private, max-age=0', 'X-Content-Type-Options': 'nosniff' });
    sendPhoto(res, file, small);
});

// Runs a change, and answers with everything the profile shows. Copies for events that are over are always made first.
const change = (action) => (req, res, next) => {
    inTurn(async () => {
        const user_id = req.session.siteUID;
        if (!user_id) throw refuse(401, 'Please log in first');
        await keepCopies({ user_id });
        const extra = await action(req, user_id);
        res.send({ ...extra, ...await computersOf(user_id) });
    }).catch((error) => {
        if (error.forVisitor) res.status(error.status).send({ error: error.message });
        else next(error);
    });
};

// Saves the specs, and drops the pictures that aren't in "photos" anymore.
async function save(row, body, values) {
    const before = JSON.parse(row.photos);
    const keep = Array.isArray(body.photos) ? body.photos : before.map((photo) => photo.file);
    const photos = before.filter((photo) => keep.includes(photo.file));
    await row.update({ ...values, specs: JSON.stringify(readSpecs(body)), photos: JSON.stringify(photos) });
    await tidyPhotos(before.filter((photo) => !photos.includes(photo)));
}
async function addPhoto(row, files) {
    const photos = JSON.parse(row.photos);
    if (photos.length >= MAX_PHOTOS) throw refuse(400, `A computer can have up to ${MAX_PHOTOS} pictures`);
    const { photo, small } = files || {};
    for (const upload of [photo, small]) {
        if (!upload || Array.isArray(upload) || upload.truncated || upload.size > MAX_BYTES || !await isJPEG(upload)) throw refuse(400, 'That picture could not be used');
    }
    const file = await savePhoto(photo, small);
    await row.update({ photos: JSON.stringify([...photos, { file, hidden: false }]) });
}

// Adds a computer, or changes the one with this ID.
server.post('/api/computers', change(async (req, user_id) => {
    const body = req.body || {};
    const values = { shared: body.shared === true, retired: body.retired === true };
    if (body.id) {
        const row = await needOwn(db.Computer, positiveInt(body.id), user_id);
        await save(row, body, values);
        return { id: row.id };
    }
    const specs = JSON.stringify(readSpecs(body));
    if (await db.Computer.count({ where: { user_id } }) >= MAX_COMPUTERS) throw refuse(400, `You can add up to ${MAX_COMPUTERS} computers`);
    return { id: (await db.Computer.create({ user_id, specs, photos: '[]', ...values, hidden: false })).id };
}));

server.post('/api/computers/:id/photos', change(async (req, user_id) => addPhoto(await needOwn(db.Computer, positiveInt(req.params.id), user_id), req.files)));

// What was kept with past events stays.
server.post('/api/computers/:id/delete', change(async (req, user_id) => {
    const row = await needOwn(db.Computer, positiveInt(req.params.id), user_id);
    await db.ComputerBrought.destroy({ where: { computer_id: row.id, specs: null } });
    await row.destroy();
    await tidyPhotos(JSON.parse(row.photos));
}));

// Chooses what someone brings to an event: { computers: [id] }. For an event that is over, it adds copies of these instead.
server.post('/api/computers/events/:gatheringID', change(async (req, user_id) => {
    const { upcoming, past } = await listEvents(user_id);
    const event = [...upcoming, ...past].find((entry) => entry.id === positiveInt(req.params.gatheringID));
    if (!event) throw refuse(403, 'That event is not on your profile');
    const ids = Array.isArray(req.body?.computers) ? [...new Set(req.body.computers.map(positiveInt))] : [];
    if (await db.Computer.count({ where: { id: ids, user_id } }) !== ids.length) throw refuse(404, 'That computer is gone. Refresh the page');

    const where = { gathering_id: event.id, user_id };
    const rows = await db.ComputerBrought.findAll({ where });
    const added = ids.filter((id) => !rows.some((row) => row.computer_id === id));
    if ((event.over ? rows.length + added.length : ids.length) > MAX_BROUGHT) throw refuse(400, `You can choose up to ${MAX_BROUGHT} computers for each event`);
    if (!event.over) await db.ComputerBrought.destroy({ where: { ...where, id: rows.filter((row) => !ids.includes(row.computer_id)).map((row) => row.id) } });
    await db.ComputerBrought.bulkCreate(added.map((computer_id) => ({ ...where, computer_id })));
}));

// Corrects, adds to or removes what was kept with an event that is over.
const needCopy = (req, user_id) => needOwn(db.ComputerBrought, positiveInt(req.params.id), user_id);
server.post('/api/computers/brought/:id', change(async (req, user_id) => save(await needCopy(req, user_id), req.body || {})));
server.post('/api/computers/brought/:id/photos', change(async (req, user_id) => addPhoto(await needCopy(req, user_id), req.files)));
server.post('/api/computers/brought/:id/delete', change(async (req, user_id) => {
    const row = await needCopy(req, user_id);
    await row.destroy();
    await tidyPhotos(JSON.parse(row.photos));
}));

// Lets staff hide a shared computer, or one picture of it, from others: { hidden, file }. Also shows it again.
server.post('/api/computers/:id/hide', (req, res, next) => {
    inTurn(async () => {
        if (!req.session.isStaff) return res.status(403).send({ error: 'Staff only' });
        const row = await db.Computer.findOne({ where: { id: positiveInt(req.params.id), shared: true } });
        if (!row) return res.status(404).send({ error: 'That computer is gone. Refresh the page' });
        await keepCopies({ user_id: row.user_id });
        const { file } = req.body || {};
        const hidden = req.body?.hidden === true;
        if (file) await row.update({ photos: JSON.stringify(JSON.parse(row.photos).map((photo) => (photo.file === file ? { ...photo, hidden } : photo))) });
        else await row.update({ hidden });
        console.log(`User ${req.session.siteUID} ${hidden ? 'hid' : 'showed'} ${file ? 'a picture of ' : ''}computer ${row.id}`);
        res.send({ ok: true });
    }).catch(next);
});
