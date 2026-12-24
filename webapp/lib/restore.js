// Puts a backup in place of what is there. That happens while the site starts, before it opens the database or reads .env, so
// nothing in here can use those. The backup waits in backups/pending: "files" has its contents and plan.json says what to do.
const fs = require('node:fs');
const path = require('node:path');

const images = path.join(__dirname, '../static/images');
// Everything that a backup contains, by its name in there. All but the first and last are folders.
const PLACES = {
    'database.sqlite': path.resolve('database.sqlite'),
    gallery: path.resolve('gallery'),
    waivers: path.resolve('waivers'),
    sponsors: path.join(images, 'sponsors'),
    news: path.join(images, 'news'),
    '.env': path.resolve('.env'),
};
const FOLDERS = ['gallery', 'waivers', 'sponsors', 'news'];
const root = path.resolve('backups');

// Renames, or copies when it is on another disk, such as a folder that is mounted in a container.
function move(from, to) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    try {
        fs.renameSync(from, to);
    } catch (error) {
        if (error.code !== 'EXDEV') throw error;
        fs.cpSync(from, to, { recursive: true, preserveTimestamps: true });
        fs.rmSync(from, { recursive: true });
    }
}

function writeJSON(file, value) {
    fs.writeFileSync(`${file}.new`, JSON.stringify(value), { mode: 0o600 });
    fs.renameSync(`${file}.new`, file);
}

// The files to move for one name: pairs of where it is, and its path below the folder it goes to.
function parts(name, place) {
    if (FOLDERS.includes(name)) return fs.existsSync(place) ? fs.readdirSync(place).map((file) => [path.join(place, file), path.join(name, file)]) : [];
    // The others next to a database belong to it, and would damage another one.
    return (name === '.env' ? [''] : ['', '-wal', '-shm', '-journal']).map((end) => [place + end, name + end]).filter(([file]) => fs.existsSync(file));
}

// Does nothing when no restore is waiting. When something goes wrong, everything is put back as it was. A restore
// that was cut off, such as by a power failure, goes on where it stopped.
function applyPending({ places = PLACES, folder = root, sessions = path.resolve('sessions') } = {}) {
    const pending = path.join(folder, 'pending');
    const planFile = path.join(pending, 'plan.json');
    if (!fs.existsSync(planFile)) return;
    const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
    const names = Object.keys(places).filter((name) => name !== '.env' || plan.env);
    const [files, old] = ['files', 'old'].map((part) => path.join(pending, part));
    // The folders themselves stay, because they can be links or mounted.
    const real = Object.fromEntries(names.map((name) => {
        if (!FOLDERS.includes(name)) return [name, places[name]];
        if (!fs.existsSync(places[name])) fs.mkdirSync(places[name], { recursive: true });
        return [name, fs.realpathSync(places[name])];
    }));
    const placeOf = (part) => {
        const [name, ...rest] = part.split(path.sep);
        return FOLDERS.includes(name) ? path.join(real[name], ...rest) : path.join(path.dirname(real[name.replace(/-(wal|shm|journal)$/, '')]), part);
    };
    const resumed = Boolean(plan.phase);
    const moved = [];
    const step = (from, to) => { move(from, to); moved.push([from, to]); };
    console.log(`Restoring the backup of ${plan.at}`);
    try {
        if (plan.phase !== 'in') {
            writeJSON(planFile, { ...plan, phase: 'out' });
            for (const name of names) for (const [file, part] of parts(name, real[name])) step(file, path.join(old, part));
            writeJSON(planFile, { ...plan, phase: 'in' });
        }
        for (const name of names) for (const [file, part] of parts(name, path.join(files, name))) step(file, placeOf(part));
    } catch (error) {
        // What was moved before a power failure isn't known any more, so starting now could mix two sites.
        if (resumed) throw new Error(`Could not finish restoring a backup. The files from before are in ${old}`, { cause: error });
        for (const [from, to] of moved.reverse()) move(to, from);
        writeJSON(path.join(folder, 'last-restore.json'), { at: new Date(), backup: plan.at, by: plan.by, problem: error.message });
        fs.rmSync(pending, { recursive: true });
        console.error('Could not restore the backup, so everything was put back:', error);
        return;
    }
    // Everyone has to log in again, because an account can have another number in the backup.
    for (const file of [sessions, `${sessions}-journal`]) fs.rmSync(file, { force: true });
    if (plan.env) {
        fs.chmodSync(places['.env'], 0o600);
        const before = path.join(old, '.env');
        if (fs.existsSync(before)) {
            move(before, `${places['.env']}.before-restore`);
            fs.chmodSync(`${places['.env']}.before-restore`, 0o600);
        }
    }
    writeJSON(path.join(folder, 'last-restore.json'), { at: new Date(), backup: plan.at, by: plan.by, env: plan.env });
    fs.rmSync(pending, { recursive: true });
    console.log('The backup was restored');
}

module.exports = { PLACES, FOLDERS, root, writeJSON, applyPending };
