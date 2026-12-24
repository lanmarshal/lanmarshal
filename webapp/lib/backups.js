// Makes backups, and gets one ready to be restored. Everything is in the "backups" folder:
//   automatic/   one folder for each automatic backup, with the database and a list of the other files
//   files/       those other files, by what is in them, so a picture that is in every backup is only there once
//   download/    the last full backup, until it has been downloaded
//   staged/      a backup that was unpacked and checked, and waits for someone to confirm it
//   pending/     a backup that was confirmed. lib/restore.js puts it in place when the site starts
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { promisify } = require('node:util');
const { parse } = require('dotenv');
const sqlite3 = require('sqlite3');
const db = require('../routes/database');
const { refuse } = require('./signup');
const { MIN_PASSWORD, writeArchive, readArchive } = require('./backup_format');
const { PLACES, FOLDERS, root, writeJSON } = require('./restore');

const KEEP = { nightly: 5, restore: 2 }; // automatic backups, by why they were made
const HOUR = 3600000;
const NIGHT = 4; // o'clock, in the server's time zone
const CHUNK = 8 * 1024 * 1024; // how much of a file is uploaded at once, which has to be less than a proxy allows
const SPARE = 300 * 1024 * 1024; // always leave this much of the disk free
const at = (...parts) => path.join(root, ...parts);
const { mkdir, rm, rename, readdir, stat, readFile, writeFile } = fs.promises;
const clear = (...parts) => rm(at(...parts), { recursive: true, force: true });

const state = {
    job: null, // what is running, or ran last: { kind, state: working | done | failed, problem }
    download: null, // the full backup that is ready: { token, name, size, date }
    upload: null, // the file that is being uploaded: { id, size, received }
    staged: null, // what the page shows about the backup that waits to be confirmed
    problem: null, // why the last nightly backup failed
    closed: false, // the site is being restored or restarted, so nobody can use it
};
const hooks = { restart() { throw new Error('The site can only restart itself once it was started'); }, wait: 20000 };

async function needSpace(bytes) {
    await mkdir(root, { recursive: true, mode: 0o700 });
    const { bavail, bsize } = await fs.promises.statfs(root);
    if (bavail * bsize < bytes + SPARE) throw refuse(507, 'There is not enough free space on the server for this');
}

// Only one thing at a time. The page asks how it is going, because it can take longer than a browser waits.
function run(kind, work) {
    if (state.job?.state === 'working') throw refuse(409, 'The site is still busy with another backup. Try again in a moment');
    const job = state.job = { kind, state: 'working', problem: null };
    job.finished = (async () => {
        try {
            await work();
            job.state = 'done';
        } catch (error) {
            if (!error.forVisitor) console.error(`Backup (${kind}) failed:`, error);
            job.problem = error.forVisitor ? error.message : error.code === 'ENOSPC' ? 'The disk of the server is full' : 'Something went wrong. The log of the site says what';
            job.state = 'failed';
        }
    })();
    return job;
}

// ---- What goes in ----

// A copy of the database that is complete, even while people use the site.
const copyDatabase = (file) => db.sequelize.query('VACUUM INTO ?', { replacements: [file] });

// All uploaded files, as [name in the backup, path].
async function uploadedFiles() {
    const found = [];
    for (const folder of FOLDERS) {
        const entries = await readdir(PLACES[folder], { recursive: true, withFileTypes: true }).catch((error) => { if (error.code === 'ENOENT') return []; throw error; });
        for (const entry of entries) {
            if (!entry.isFile()) continue;
            const file = path.join(entry.parentPath, entry.name);
            found.push([`${folder}/${path.relative(PLACES[folder], file).split(path.sep).join('/')}`, file]);
        }
    }
    return found;
}
// Someone can delete a picture while the backup is being made.
const readIfThere = (file) => readFile(file).catch((error) => { if (error.code === 'ENOENT') return null; throw error; });
const sizeOf = async (files) => (await Promise.all(files.map(([, file]) => stat(file).then(({ size }) => size, () => 0)))).reduce((sum, size) => sum + size, 0);

// ---- Automatic backups ----

async function listAutomatic() {
    const folders = await readdir(at('automatic')).catch(() => []);
    const all = await Promise.all(folders.map((id) => readFile(at('automatic', id, 'backup.json'), 'utf8').then(JSON.parse).catch(() => null)));
    return all.filter(Boolean).sort((a, b) => b.date.localeCompare(a.date));
}

// Deletes the oldest ones, and files that no backup has any more.
async function tidyAutomatic() {
    const all = await listAutomatic();
    const kept = all.filter((backup) => all.filter(({ kind }) => kind === backup.kind).indexOf(backup) < KEEP[backup.kind]);
    for (const { id } of all) if (!kept.some((backup) => backup.id === id)) await clear('automatic', id);
    const used = new Set(kept.flatMap(({ files }) => Object.values(files)));
    for (const file of await readdir(at('files')).catch(() => [])) if (!used.has(file)) await clear('files', file);
}

// These stay on the server, so they don't have .env in them.
async function makeAutomatic(kind) {
    await clear('making');
    const uploads = await uploadedFiles();
    await needSpace((await stat(PLACES['database.sqlite'])).size);
    for (const folder of ['making', 'files', 'automatic']) await mkdir(at(folder), { recursive: true, mode: 0o700 });
    await copyDatabase(at('making', 'database.sqlite'));
    const files = {};
    let size = (await stat(at('making', 'database.sqlite'))).size;
    for (const [name, file] of uploads) {
        const contents = await readIfThere(file);
        if (!contents) continue;
        size += contents.length;
        files[name] = createHash('sha256').update(contents).digest('hex');
        if (fs.existsSync(at('files', files[name]))) continue;
        await needSpace(contents.length);
        await writeFile(at('files', 'new'), contents, { mode: 0o600 });
        await rename(at('files', 'new'), at('files', files[name]));
    }
    const date = new Date().toISOString();
    const id = `${date.replace(/\D/g, '')}-${kind}`;
    writeJSON(at('making', 'backup.json'), { id, kind, date, size, files });
    await rename(at('making'), at('automatic', id));
    await tidyAutomatic();
    return id;
}

// When the last nightly backup should have been made.
function lastNight(now) {
    const night = new Date(now);
    night.setHours(NIGHT, 0, 0, 0);
    if (night > now) night.setDate(night.getDate() - 1);
    return night;
}
let retry = 0;
async function nightly(now = new Date()) {
    if (state.download && now - state.download.date > HOUR) await dropDownload();
    if (state.job?.state === 'working' || now < retry) return;
    const last = (await listAutomatic()).find(({ kind }) => kind === 'nightly');
    if (last && new Date(last.date) >= lastNight(now)) return;
    const job = run('nightly', () => makeAutomatic('nightly'));
    await job.finished;
    state.problem = job.problem;
    if (job.problem) retry = +now + HOUR;
}

// ---- Full backups ----

function checkPassword(password) {
    if (typeof password !== 'string' || password.length < MIN_PASSWORD) throw refuse(400, `Choose a password of at least ${MIN_PASSWORD} characters`);
    if (password.length > 200) throw refuse(400, 'The password can be up to 200 characters');
}

async function dropDownload() {
    state.download = null;
    await clear('download');
}

// Makes a file with everything, also .env. Only someone with the password can open it.
function makeFull(password, user_id) {
    checkPassword(password);
    return run('full', async () => {
        await dropDownload();
        await clear('making');
        const uploads = await uploadedFiles();
        const total = (await stat(PLACES['database.sqlite'])).size * 2 + await sizeOf(uploads);
        await needSpace(total);
        for (const folder of ['making', 'download']) await mkdir(at(folder), { recursive: true, mode: 0o700 });
        const copy = at('making', 'database.sqlite');
        const token = randomUUID();
        const date = new Date();
        try {
            await copyDatabase(copy);
            async function* entries() {
                const about = Buffer.from(JSON.stringify({ format: 1, date }));
                yield { name: 'backup.json', size: about.length, from: about };
                yield { name: 'database.sqlite', size: (await stat(copy)).size, from: copy };
                for (const [name, file] of [['.env', PLACES['.env']], ...uploads]) {
                    const contents = await readIfThere(file);
                    if (contents) yield { name, size: contents.length, from: contents };
                }
            }
            await writeArchive(at('download', token), password, entries());
        } catch (error) {
            await clear('download');
            throw error;
        } finally {
            await clear('making');
        }
        const two = (number) => String(number).padStart(2, '0');
        const name = `lan-marshal-${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}.lanbackup`;
        state.download = { token, name, size: (await stat(at('download', token))).size, date };
        console.log(`User ${user_id} made a full backup`);
    });
}
const downloadPath = (token) => (state.download && token === state.download.token ? at('download', token) : null);

// ---- Uploading one ----

async function startUpload(size) {
    if (!Number.isSafeInteger(size) || size < 1) throw refuse(400, 'Choose a backup');
    if (state.job?.state === 'working') throw refuse(409, 'The site is still busy with another backup. Try again in a moment');
    await dropStaged();
    await needSpace(size * 2.5); // it is unpacked next to the upload
    await writeFile(at('upload'), '', { mode: 0o600 });
    state.upload = { id: randomUUID(), size, received: 0 };
    return { id: state.upload.id, chunk: CHUNK };
}
async function addToUpload(id, from, contents) {
    const { upload } = state;
    if (!upload || upload.id !== id) throw refuse(409, 'This upload was stopped. Start again');
    if (!Buffer.isBuffer(contents) || from !== upload.received || from + contents.length > upload.size) throw refuse(409, 'Something went wrong with the upload. Start again');
    upload.received = NaN; // so that the same part can't be written twice at once
    try {
        const handle = await fs.promises.open(at('upload'), 'r+');
        try { await handle.write(contents, 0, contents.length, from); } finally { await handle.close(); }
        upload.received = from + contents.length;
    } catch (error) {
        upload.received = from;
        throw error;
    }
    return { received: upload.received };
}

// ---- Getting one ready ----

async function dropStaged() {
    state.staged = null;
    state.upload = null;
    await clear('staged');
    await clear('upload');
}

// Whether a file in a backup is one that belongs there. Anything else could overwrite other files on the server.
function isExpected(name) {
    if (['backup.json', 'database.sqlite', '.env'].includes(name)) return true;
    const [folder, ...rest] = name.split('/');
    return FOLDERS.includes(folder) && rest.length > 0 && rest.every((part) => part && part !== '.' && part !== '..' && !/[\\\0]/.test(part));
}

async function unpack(file, password) {
    let about = null;
    const seen = new Set();
    await readArchive(file, password, async ({ name, type, size }, stream) => {
        if (type !== 'file' || !isExpected(name) || seen.has(name)) throw refuse(400, 'This backup has something in it that does not belong there, so it was not opened');
        seen.add(name);
        await needSpace(size);
        const to = at('staged', 'files', ...name.split('/'));
        await mkdir(path.dirname(to), { recursive: true, mode: 0o700 });
        await pipeline(stream, fs.createWriteStream(to, { mode: 0o600 }));
        if (name === 'backup.json') about = JSON.parse(await readFile(to, 'utf8'));
    });
    if (about?.format !== 1) throw refuse(400, 'This backup was made by another version of the site');
    await clear('staged', 'files', 'backup.json');
    return about.date;
}

async function collect(id) {
    const backup = (await listAutomatic()).find((entry) => entry.id === id);
    if (!backup) throw refuse(404, 'That backup is gone. Refresh the page');
    await needSpace(backup.size);
    await mkdir(at('staged', 'files'), { recursive: true, mode: 0o700 });
    await fs.promises.copyFile(at('automatic', id, 'database.sqlite'), at('staged', 'files', 'database.sqlite'));
    for (const [name, hash] of Object.entries(backup.files)) {
        const contents = await readIfThere(at('files', hash));
        if (!contents || createHash('sha256').update(contents).digest('hex') !== hash) throw refuse(409, `This backup is damaged: ${name} is missing or has changed`);
        const to = at('staged', 'files', ...name.split('/'));
        await mkdir(path.dirname(to), { recursive: true, mode: 0o700 });
        await writeFile(to, contents, { mode: 0o600 });
    }
    return backup.date;
}

// Opens the database of a backup, and calls "work" with a function that runs SQL.
async function withDatabase(file, work) {
    const source = await new Promise((resolve, reject) => { const opened = new sqlite3.Database(file, sqlite3.OPEN_READWRITE, (error) => (error ? reject(error) : resolve(opened))); });
    try { return await work(promisify(source.all.bind(source))); } finally { await promisify(source.close.bind(source))(); }
}

const tableOf = (model) => model.getTableName();
// What people compare before they restore: [label, model, filter].
const COUNTED = [['People', db.User, ''], ['Events', db.Gathering, ''], ['Tickets', db.GatheringTicket, ''], ['Paid orders', db.StoreOrder, 'WHERE paid = 1'], ['Tournaments', db.Tournament, ''], ['Gallery pictures', db.GalleryPhoto, '']];

// Checks the database of a backup, and gets it ready for use. Returns what the page shows about it.
async function checkDatabase(file, steamID) {
    try {
        return await withDatabase(file, async (all) => {
            const [{ quick_check }] = await all('PRAGMA quick_check');
            if (quick_check !== 'ok') throw refuse(400, 'The database in this backup is damaged');
            const tables = new Set((await all("SELECT name FROM sqlite_master WHERE type = 'table'")).map((row) => row.name));
            if (!tables.has(tableOf(db.User)) || !tables.has(tableOf(db.Gathering))) throw refuse(400, 'This backup has no database of this site in it');
            // Missing tables are made when the site starts, but missing columns are not.
            for (const model of Object.values(db.sequelize.models)) {
                const table = tableOf(model);
                if (!tables.has(table)) continue;
                const columns = new Set((await all(`PRAGMA table_info("${table}")`)).map((row) => row.name));
                const missing = Object.values(model.getAttributes()).find((attribute) => attribute.type.key !== 'VIRTUAL' && !columns.has(attribute.field));
                if (missing) throw refuse(400, `This backup is from an older version of the site: ${table} has no ${missing.field}. Restore it with that version, and then update`);
            }
            // Otherwise the bot could post old announcements, or post some again.
            const scheduled = tableOf(db.DiscordScheduled);
            let paused = 0;
            if (tables.has(scheduled)) {
                [{ paused }] = await all(`SELECT count(*) AS paused FROM "${scheduled}"`);
                await all(`UPDATE "${scheduled}" SET started = 0, problem = 'A backup was restored. Choose a new time'`);
            }
            const count = async ([label, model, filter]) => {
                const table = tableOf(model);
                const sql = `SELECT count(*) AS number FROM "${table}" ${filter}`;
                return { label, now: (await db.sequelize.query(sql, { type: db.sequelize.QueryTypes.SELECT }))[0].number, then: tables.has(table) ? (await all(sql))[0].number : 0 };
            };
            const counts = [];
            for (const entry of COUNTED) counts.push(await count(entry));
            const admins = (await all(`SELECT steamID FROM "${tableOf(db.User)}" WHERE superAdmin = 1`)).map((row) => row.steamID);
            return { counts, paused, admins: admins.length, you: admins.includes(steamID) };
        });
    } catch (error) {
        if (error.forVisitor) throw error;
        console.error('Could not open the database of a backup:', error);
        throw refuse(400, 'The database in this backup could not be opened');
    }
}

// Which settings would change. Only their names, because the values are secret.
async function compareSettings() {
    const contents = await readIfThere(at('staged', 'files', '.env'));
    if (!contents) return null;
    const [now, then] = [parse(await readIfThere(PLACES['.env']) || ''), parse(contents)];
    return [...new Set([...Object.keys(now), ...Object.keys(then)])].filter((name) => (now[name] || '') !== (then[name] || ''))
        .map((name) => ({ name, change: !then[name] ? 'removed' : !now[name] ? 'added' : 'changed' }));
}

// Unpacks a backup and checks it: an automatic one with this ID, or the one that was uploaded. Nothing on the site changes yet.
function stage({ id, password }, { user_id, steamID }) {
    const uploaded = !id;
    if (uploaded && (!state.upload || state.upload.received !== state.upload.size)) throw refuse(409, 'The upload is not complete. Start again');
    if (uploaded && (typeof password !== 'string' || !password)) throw refuse(400, 'Enter the password of this backup');
    return run('check', async () => {
        state.staged = null;
        await clear('staged');
        try {
            const date = uploaded ? await unpack(at('upload'), password) : await collect(id);
            const file = at('staged', 'files', 'database.sqlite');
            if (!fs.existsSync(file)) throw refuse(400, 'This backup has no database in it');
            state.staged = { id: randomUUID(), date, uploaded, ...await checkDatabase(file, steamID), settings: await compareSettings(), by: user_id };
        } catch (error) {
            await clear('staged');
            throw error; // the upload stays, so that another password can be tried
        }
        await clear('upload');
        state.upload = null;
    });
}

// ---- Restoring it ----

let active = 0; // requests that are being answered
const pause = (milliseconds) => new Promise((resolve) => { setTimeout(resolve, milliseconds); });

// Goes before everything that reads or changes something. Nobody can order a ticket while the site is being replaced.
function gate(req, res, next) {
    if (state.closed) {
        res.status(503).set({ 'Retry-After': '5', 'Cache-Control': 'no-store' });
        const message = `${state.job?.kind === 'restore' ? 'We are restoring a backup of the site.' : 'The site is restarting.'} It will be back in a moment.`;
        if (req.path.startsWith('/api/')) return res.send({ error: message, restoring: true });
        return res.send(`<!doctype html><meta http-equiv="refresh" content="5"><title>Back in a moment</title><p>${message}</p>`);
    }
    active++;
    res.on('close', () => { active--; });
    next();
}

// Closes the site, makes a backup of how it is now, and restarts with the one that was checked. "env" is whether to use its .env too.
function restore({ id, env }, user_id) {
    const { staged } = state;
    if (!staged || staged.id !== id) throw refuse(409, 'That backup is no longer ready. Check it again');
    return run('restore', async () => {
        state.closed = true;
        try {
            for (let waited = 0; active > 0 && waited < hooks.wait; waited += 100) await pause(100); // such as someone who is paying
            await makeAutomatic('restore');
            await clear('pending');
            await rename(at('staged'), at('pending'));
            writeJSON(at('pending', 'plan.json'), { at: staged.date, by: user_id, env: Boolean(env && staged.settings) });
            state.staged = null;
            console.log(`User ${user_id} restores the backup of ${staged.date}. Restarting`);
        } catch (error) {
            state.closed = false;
            throw error;
        }
        await hooks.restart();
    });
}

// ---- Restarting ----

function needIdle() {
    if (state.closed || state.job?.state === 'working') throw refuse(409, 'The site is busy with a backup. Try again in a moment');
}
// Restarts to use new settings, once the requests that are being answered are done.
function restartSite() {
    needIdle();
    state.closed = true;
    return (async () => {
        try {
            for (let waited = 0; active > 0 && waited < hooks.wait; waited += 100) await pause(100);
            await hooks.restart();
        } catch (error) {
            state.closed = false;
            console.error('Could not restart the site. Restart it yourself to use the new settings:', error);
        }
    })();
}

// ---- For the page ----

async function overview() {
    const last = await readFile(at('last-restore.json'), 'utf8').then(JSON.parse).catch(() => null);
    const { job, download, staged, problem } = state;
    return {
        job: job && { kind: job.kind, state: job.state, problem: job.problem },
        download, staged, problem, last,
        automatic: (await listAutomatic()).map(({ id, kind, date, size }) => ({ id, kind, date, size })),
    };
}

// Starts the nightly backups, and removes what an earlier run left behind.
async function start(restart) {
    hooks.restart = restart;
    for (const folder of ['making', 'download', 'staged', 'upload']) await clear(folder);
    const tick = () => nightly().catch((error) => console.error('Could not look after the backups:', error));
    setInterval(tick, 10 * 60000).unref();
}

module.exports = { CHUNK, state, hooks, gate, start, nightly, makeAutomatic, listAutomatic, makeFull, downloadPath, startUpload, addToUpload, stage, dropStaged, restore, needIdle, restartSite, overview, isExpected };
