// The computers people keep on their profile, and which ones they brought to each event.
//
// A computer can change after an event, but what is kept with the event must not. So the site makes a copy of what someone
// brought. That happens right before a computer changes or is deleted, and when they look at their profile. Nothing changed
// between the end of the event and that moment, so the copy is how the computer was at the event.
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Op } = require('sequelize');
const db = require('../routes/database');
const { refuse } = require('./signup');
const { isOver } = require('./events');

// Inside the gallery's folder, so it is in the same backups. The gallery itself never shows these.
const folder = path.resolve('gallery', 'computers');
fs.mkdirSync(folder, { recursive: true });

const MAX_COMPUTERS = 30; // for each person
const MAX_BROUGHT = 10; // to one event
const MAX_PHOTOS = 5; // of each computer
// What people can fill in, and how long it can be.
const SPECS = { name: 60, cpu: 100, gpu: 100, memory: 100, storage: 200, motherboard: 100, case: 100, monitor: 200, peripherals: 200, story: 2000 };

// "photos" are [{ file, hidden }]. Both kinds of rows, computers and what was brought, have the same specs and photos.
const show = (row) => ({ id: row.id, specs: JSON.parse(row.specs), photos: JSON.parse(row.photos) });

function readSpecs(body) {
    const specs = {};
    for (const [name, most] of Object.entries(SPECS)) {
        const value = typeof body?.[name] === 'string' ? body[name].trim() : '';
        if (value.length > most) throw refuse(400, `That is too long. "${name}" can be up to ${most} characters`);
        specs[name] = value;
    }
    if (!specs.name) throw refuse(400, 'Give the computer a name');
    for (const name of ['from', 'to']) {
        const year = body?.[name] || null;
        if (year !== null && (!Number.isInteger(year) || year < 1970 || year > new Date().getFullYear() + 1)) throw refuse(400, 'Enter a year, such as 2019');
        specs[name] = year;
    }
    if (specs.from && specs.to && specs.to < specs.from) throw refuse(400, 'The last year must be after the first one');
    return specs;
}

// Makes the copies for events that are over. "where" can narrow it down to one person.
async function keepCopies(where) {
    const rows = await db.ComputerBrought.findAll({ where });
    if (!rows.length) return;
    const events = new Map((await db.Gathering.findAll({ where: { id: rows.map((row) => row.gathering_id) } })).map((event) => [event.id, event]));
    const computers = new Map((await db.Computer.findAll({ where: { id: rows.map((row) => row.computer_id) } })).map((computer) => [computer.id, computer]));
    for (const row of rows) {
        const event = events.get(row.gathering_id);
        const computer = computers.get(row.computer_id);
        if (!event || !computer) continue;
        if (!row.specs && isOver(event)) await row.update({ specs: computer.specs, photos: computer.photos });
        // The event's dates were changed, and it isn't over after all.
        else if (row.specs && !isOver(event)) await row.update({ specs: null, photos: null });
    }
}

// Everything for someone's own profile: { computers, brought }. "brought" has the IDs of their computers for events that
// aren't over, and the copies for the others.
async function computersOf(user_id) {
    await keepCopies({ user_id });
    const order = [['id', 'ASC']];
    const brought = {};
    for (const row of await db.ComputerBrought.findAll({ where: { user_id }, order })) {
        (brought[row.gathering_id] ||= []).push(row.specs ? { ...show(row), computer_id: row.computer_id } : { computer_id: row.computer_id });
    }
    return {
        computers: (await db.Computer.findAll({ where: { user_id }, order })).map((row) => ({ ...show(row), shared: row.shared, retired: row.retired, hidden: row.hidden })),
        brought,
    };
}

// What others see of someone's computers at an event: the ones they share, with what they brought first. Staff also get what
// they hid, so they can show it again.
async function sharedComputers(user_id, gathering_id, isStaff) {
    const here = new Set((await db.ComputerBrought.findAll({ where: { user_id, gathering_id } })).map((row) => row.computer_id));
    return (await db.Computer.findAll({ where: { user_id, shared: true, ...!isStaff && { hidden: false } }, order: [['id', 'ASC']] }))
        .map((row) => {
            const { photos, ...rest } = show(row);
            return { ...rest, photos: photos.filter((photo) => isStaff || !photo.hidden), retired: row.retired, brought: here.has(row.id), hidden: row.hidden };
        })
        .sort((a, b) => b.brought - a.brought || a.retired - b.retired || a.id - b.id);
}

async function needOwn(model, id, user_id) {
    const row = await model.findOne({ where: { id, user_id } });
    if (!row) throw refuse(404, 'That computer is gone. Refresh the page');
    if (model === db.ComputerBrought && !row.specs) throw refuse(409, 'The event is not over yet. Change the computer itself');
    return row;
}

// ---- Pictures ----

const nameOf = (file, small) => `${file}${small ? '_small' : ''}.jpg`;
const withFile = (file) => ({ where: { photos: { [Op.like]: `%${file}%` } } });

async function savePhoto(photo, small) {
    const file = randomUUID();
    await photo.mv(path.join(folder, nameOf(file)));
    await small.mv(path.join(folder, nameOf(file, true)));
    return file;
}
// Deletes the pictures among these that no computer or copy has anymore.
async function tidyPhotos(photos) {
    for (const { file } of photos) {
        if (await db.Computer.count(withFile(file)) || await db.ComputerBrought.count(withFile(file))) continue;
        for (const small of [false, true]) await fs.promises.rm(path.join(folder, nameOf(file, small)), { force: true });
    }
}
// Whether someone may open a picture: their own, or one of a computer that is shared. Copies are only for their owner.
async function maySee({ siteUID, isStaff }, file) {
    if (!siteUID) return false;
    const computers = await db.Computer.findAll(withFile(file));
    if ([...computers, ...await db.ComputerBrought.findAll(withFile(file))].some((row) => row.user_id === siteUID)) return true;
    return computers.some((row) => row.shared && (isStaff || (!row.hidden && !JSON.parse(row.photos).find((photo) => photo.file === file).hidden)));
}
const sendPhoto = (res, file, small) => res.sendFile(nameOf(file, small), { root: folder }, (error) => {
    if (error && !res.headersSent) res.status(404).send('Not found');
});

module.exports = { MAX_COMPUTERS, MAX_BROUGHT, MAX_PHOTOS, readSpecs, keepCopies, computersOf, sharedComputers, needOwn, savePhoto, tidyPhotos, maySee, sendPhoto };
