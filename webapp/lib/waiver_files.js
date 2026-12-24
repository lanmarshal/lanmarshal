// The files of the waiver for people under 18: the empty PDF, and photos of the ones that were signed.
// The PDF is at /waiver.pdf, once a super admin has uploaded one.
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Op } = require('sequelize');
const db = require('../routes/database');

// Next to the database, so updating the site leaves them alone, and only super admins can open earlier ones.
const folder = path.resolve('waivers');
const signedFolder = path.join(folder, 'signed');
fs.mkdirSync(signedFolder, { recursive: true });
const MAX_BYTES = 10 * 1024 * 1024;

const pathOf = (row) => path.join(folder, `${row.file}.pdf`);

// The one that was put into use last. Null when there is none yet.
const currentWaiver = () => db.WaiverFile.findOne({ where: { file: { [Op.ne]: null } }, order: [['used_at', 'DESC'], ['id', 'DESC']] });

// Whether an upload is small enough and starts the way files of its kind do.
async function startsWith(file, start) {
    if (!file || Array.isArray(file) || file.truncated || file.size > MAX_BYTES) return false;
    const handle = await fs.promises.open(file.tempFilePath);
    try {
        const { buffer } = await handle.read(Buffer.alloc(start.length), 0, start.length, 0);
        return buffer.toString('latin1') === start;
    } finally {
        await handle.close();
    }
}

const isPDF = (file) => startsWith(file, '%PDF-');
const isJPEG = (file) => startsWith(file, '\xff\xd8\xff');

// Saves an upload, and puts it into use.
async function addWaiver(upload, created_by) {
    const file = randomUUID();
    await upload.mv(path.join(folder, `${file}.pdf`));
    const name = Buffer.from(upload.name, 'latin1').toString('utf8').slice(0, 255); // how the name of an upload arrives
    return db.WaiverFile.create({ file, name, created_by, used_at: new Date() });
}

// Puts an earlier one into use again.
const useWaiver = (row) => row.update({ used_at: new Date() });

async function deleteWaiver(row) {
    await row.destroy();
    await fs.promises.rm(pathOf(row), { force: true });
}

function sendWaiver(res, row) {
    if (!row) return res.status(404).send('There is no waiver here yet. Please ask our staff');
    res.set({ 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' }); // a new one shows right away
    res.sendFile(path.basename(pathOf(row)), { root: path.dirname(pathOf(row)) }, (error) => {
        if (!error || res.headersSent) return;
        console.error(`Waiver: could not send ${pathOf(row)}: ${error.message}`);
        res.status(404).send('The waiver is missing. Please tell our staff');
    });
}

const photoPath = (photo) => path.join(signedFolder, `${photo.file}.jpg`);

async function addPhoto(upload, values) {
    const file = randomUUID();
    await upload.mv(photoPath({ file }));
    return db.WaiverPhoto.create({ ...values, file });
}

async function deletePhoto(photo) {
    await photo.destroy();
    await fs.promises.rm(photoPath(photo), { force: true });
}

function sendPhoto(res, photo) {
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); // private, so browsers don't keep it
    res.sendFile(`${photo.file}.jpg`, { root: signedFolder, cacheControl: false }, (error) => {
        if (error && !res.headersSent) res.status(404).send('This photo is missing');
    });
}

module.exports = { isJPEG, addPhoto, deletePhoto, sendPhoto, currentWaiver, isPDF, addWaiver, useWaiver, deleteWaiver, sendWaiver };
