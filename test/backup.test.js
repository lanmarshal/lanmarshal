const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startApp, db } = require('./helpers');
const { PLACES, applyPending } = require('../webapp/lib/restore');
const backups = require('../webapp/lib/backups');
const { writeArchive } = require('../webapp/lib/backup_format');

// These two are in the project, so the tests use other folders for them.
PLACES.sponsors = path.resolve('images/sponsors');
PLACES.news = path.resolve('images/news');

const PASSWORD = 'correct horse battery';
let app, boss, admin, restarted;
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const call = async (visit, url, json) => { const { status, text } = await visit(`/api/admin/backup${url}`, json && { json }); return { status, ...JSON.parse(text) }; };
// Starts something, and waits until it is done.
async function work(url, json) {
    const { status, error } = await call(boss, url, json);
    if (status !== 200) return { status, problem: error };
    await backups.state.job.finished;
    return { status, problem: backups.state.job.problem };
}

test.before(async () => {
    app = await startApp();
    await db.Gathering.create({ name: 'LAN', visible: true });
    const user = await db.User.create({ name: 'Boss', steamID: '123', superAdmin: true });
    boss = await app.visitor({ siteUID: user.id, steamID: '123' });
    admin = await app.visitor({ siteUID: 5, steamID: '5', isAdmin: true });
    write(path.join(PLACES.gallery, 'screenshots/a.jpg'), 'picture');
    write(path.join(PLACES.gallery, 'same.jpg'), 'picture');
    write(path.join(PLACES.waivers, 'signed/w.jpg'), 'signature');
    write(path.join(PLACES.sponsors, '1_banner.png'), 'banner');
    write(PLACES['.env'], 'AUTH_STEAM_API_KEY=very-secret\nHTTPS_DOMAIN=old.test\n');
    backups.hooks.restart = async () => { restarted = true; };
    backups.hooks.wait = 200;
});
test.after(() => app.close());

test('only super admins can use it', async () => {
    assert.equal((await boss('/admin/backup')).status, 200);
    assert.equal((await admin('/admin/backup')).status, 302);
    assert.equal((await admin('/admin/backup/download/x')).status, 302);
    for (const [url, json] of [[''], ['/full', { password: PASSWORD }], ['/upload', { size: 5 }], ['/check', {}], ['/cancel', {}], ['/restore', { confirm: 'RESTORE' }]]) assert.equal((await call(admin, url, json)).status, 403, url);
});

test('it keeps the last 5 nightly backups, without .env, and each file once', async () => {
    for (let day = 1; day <= 7; day++) {
        write(path.join(PLACES.gallery, 'changes.jpg'), `day ${day}`);
        await backups.makeAutomatic('nightly');
    }
    await backups.makeAutomatic('restore');
    const list = await backups.listAutomatic();
    assert.deepEqual(list.map(({ kind }) => kind), ['restore', ...Array(5).fill('nightly')]);
    // picture, signature, banner, and the last 5 versions of the one that changes
    assert.equal(fs.readdirSync('backups/files').length, 8);
    const everything = fs.readdirSync('backups', { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => fs.readFileSync(path.join(entry.parentPath, entry.name), 'latin1')).join();
    assert.ok(!everything.includes('very-secret'));
    assert.equal(fs.statSync('backups').mode & 0o777, 0o700);
    for (const { id } of list) assert.equal((await boss(`/admin/backup/download/${id}`)).status, 302); // never downloaded
});

test('one is made each night, or later when the site was off', async () => {
    const newest = async () => (await backups.listAutomatic()).find(({ kind }) => kind === 'nightly').id;
    const before = await newest();
    await backups.nightly(new Date());
    assert.equal(await newest(), before);
    await backups.nightly(new Date(Date.now() + 25 * 3600000));
    assert.notEqual(await newest(), before);
});

test('a full backup needs its password, and comes back whole', async () => {
    assert.match((await work('/full', { password: 'short' })).problem, /at least 10/);
    assert.equal((await work('/full', { password: PASSWORD })).problem, null);
    const { token, name } = backups.state.download;
    assert.match(name, /^lan-marshal-\d{4}-\d\d-\d\d-\d{4}\.lanbackup$/);
    const file = fs.readFileSync(`backups/download/${token}`);
    assert.equal((await boss(`/admin/backup/download/${token}`)).status, 200);
    assert.ok(!file.includes('very-secret') && !file.includes('SQLite'));
    const send = async (contents) => {
        const { id } = await call(boss, '/upload', { size: contents.length });
        const half = Math.ceil(contents.length / 2);
        for (const from of [0, half]) await backups.addToUpload(id, from, contents.subarray(from, from + half));
    };

    await send(file);
    assert.match((await work('/check', { password: 'something else' })).problem, /not the password/);
    assert.equal((await work('/check', { password: PASSWORD })).problem, null); // without uploading it again
    const { staged } = await call(boss, '');
    assert.deepEqual([staged.you, staged.settings, staged.counts.find(({ label }) => label === 'People')], [true, [], { label: 'People', now: 1, then: 1 }]);
    assert.equal(fs.readFileSync('backups/staged/files/.env', 'utf8'), fs.readFileSync(PLACES['.env'], 'utf8'));
    assert.equal(fs.readFileSync('backups/staged/files/waivers/signed/w.jpg', 'utf8'), 'signature');

    const changed = Buffer.from(file);
    changed[changed.length - 20] ^= 1;
    for (const broken of [changed, file.subarray(0, -1), Buffer.from('not a backup at all, but long enough')]) {
        await send(broken);
        assert.match((await work('/check', { password: PASSWORD })).problem, /damaged|not a full backup/);
    }
    assert.equal((await call(boss, '')).staged, null);
});

test('files that do not belong in a backup are refused', async () => {
    for (const name of ['../evil', 'gallery/../../evil', 'gallery/', 'gallery', '/etc/passwd', 'server.js', 'gallery/a\\b', 'gallery//a']) assert.equal(backups.isExpected(name), false, name);
    async function* entries() { yield { name: 'gallery/../../evil', size: 1, from: Buffer.from('x') }; }
    await writeArchive('evil.lanbackup', PASSWORD, entries());
    const contents = fs.readFileSync('evil.lanbackup');
    const { id } = await call(boss, '/upload', { size: contents.length });
    await backups.addToUpload(id, 0, contents);
    assert.match((await work('/check', { password: PASSWORD })).problem, /does not belong/);
    assert.ok(!fs.existsSync('evil') && !fs.existsSync('backups/evil'));
});

test('restoring puts everything back, and closes the site meanwhile', async () => {
    await db.DiscordScheduled.create({ server_id: '1', channel_id: '1', card: '{}', send_at: new Date(), started: false });
    await work('/full', { password: PASSWORD });
    const contents = fs.readFileSync(`backups/download/${backups.state.download.token}`);
    // What happened after the backup.
    await db.User.create({ name: 'Newer' });
    write(path.join(PLACES.gallery, 'newer.jpg'), 'newer');
    fs.rmSync(path.join(PLACES.sponsors, '1_banner.png'));
    write(PLACES['.env'], 'HTTPS_DOMAIN=new.test\nPAYPAL_MODE=live\n');
    write('sessions', 'old logins');

    const { id: upload } = await call(boss, '/upload', { size: contents.length });
    await backups.addToUpload(upload, 0, contents);
    await work('/check', { password: PASSWORD });
    const { staged } = await call(boss, '');
    assert.deepEqual(staged.settings, [{ name: 'HTTPS_DOMAIN', change: 'changed' }, { name: 'PAYPAL_MODE', change: 'removed' }, { name: 'AUTH_STEAM_API_KEY', change: 'added' }]);
    assert.equal(staged.paused, 1);
    assert.equal((await work('/restore', { id: staged.id, env: true, confirm: 'restore' })).status, 400);
    assert.equal((await work('/restore', { id: 'another', env: true, confirm: 'RESTORE' })).status, 409);
    assert.equal((await work('/restore', { id: staged.id, env: true, confirm: 'RESTORE' })).problem, null);
    assert.ok(restarted);
    assert.equal((await boss('/')).status, 503);
    assert.equal(JSON.parse((await boss('/api/admin/backup')).text).restoring, true);
    backups.state.closed = false;

    // What the site does when it starts. On copies, because the database is still open here.
    const places = Object.fromEntries(Object.keys(PLACES).map((name) => [name, path.resolve('after', name)]));
    for (const [name, place] of Object.entries(places)) fs.cpSync(PLACES[name], place, { recursive: true, force: true, errorOnExist: false, filter: () => fs.existsSync(PLACES[name]) });
    applyPending({ places, folder: 'backups', sessions: path.resolve('sessions') });
    assert.equal(fs.existsSync('backups/pending'), false);
    assert.equal(fs.existsSync('sessions'), false);
    assert.equal(fs.existsSync(path.join(places.gallery, 'newer.jpg')), false);
    assert.equal(fs.readFileSync(path.join(places.gallery, 'screenshots/a.jpg'), 'utf8'), 'picture');
    assert.equal(fs.readFileSync(path.join(places.sponsors, '1_banner.png'), 'utf8'), 'banner');
    assert.match(fs.readFileSync(places['.env'], 'utf8'), /very-secret/);
    assert.match(fs.readFileSync(`${places['.env']}.before-restore`, 'utf8'), /new\.test/);
    await db.sequelize.query('ATTACH ? AS after', { replacements: [places['database.sqlite']] });
    const [[{ people }]] = await db.sequelize.query('SELECT count(*) AS people FROM after.users');
    const [[{ problem }]] = await db.sequelize.query('SELECT problem FROM after.discordScheduleds');
    await db.sequelize.query('DETACH after');
    assert.deepEqual([people, problem], [1, 'A backup was restored. Choose a new time']);
    const { last, automatic } = await call(boss, '');
    assert.deepEqual([last.env, last.problem, automatic[0].kind], [true, undefined, 'restore']);
});

test('when restoring fails, everything stays as it was', () => {
    const places = { gallery: path.resolve('fail/gallery'), waivers: path.resolve('fail/waivers') };
    write('fail/gallery/now.jpg', 'now');
    write('fail/waivers/now.jpg', 'now');
    write('fail/backups/pending/files/gallery/then.jpg', 'then');
    write('fail/backups/pending/files/waivers/then.jpg', 'then');
    write('fail/backups/pending/plan.json', JSON.stringify({ at: new Date(), env: false }));
    const { renameSync } = fs;
    fs.renameSync = (from, to) => { if (to.endsWith('waivers/then.jpg')) throw Object.assign(new Error('Disk trouble'), { code: 'EIO' }); return renameSync(from, to); };
    try { applyPending({ places, folder: path.resolve('fail/backups') }); } finally { fs.renameSync = renameSync; }
    assert.deepEqual([fs.readdirSync('fail/gallery'), fs.readdirSync('fail/waivers')], [['now.jpg'], ['now.jpg']]);
    assert.equal(JSON.parse(fs.readFileSync('fail/backups/last-restore.json', 'utf8')).problem, 'Disk trouble');

    // After a power failure, it goes on where it stopped.
    write('fail/backups/pending/old/gallery/now.jpg', 'now');
    fs.rmSync('fail/gallery/now.jpg');
    write('fail/backups/pending/files/gallery/then.jpg', 'then');
    write('fail/backups/pending/files/waivers/then.jpg', 'then');
    write('fail/backups/pending/plan.json', JSON.stringify({ at: new Date(), env: false, phase: 'out' }));
    applyPending({ places, folder: path.resolve('fail/backups') });
    assert.deepEqual([fs.readdirSync('fail/gallery'), fs.readdirSync('fail/waivers')], [['then.jpg'], ['then.jpg']]);
});

test('the page warns about what will be lost', () => {
    const page = vm.createContext({ window: {}, document: {} });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../webapp/static/js/backup.js'), 'utf8'), page);
    const text = page.backupWarnings({ counts: [{ label: 'Paid orders', now: 9, then: 7 }], paused: 1, admins: 1, you: false, settings: [], uploaded: true }).join('\n');
    assert.match(text, /2 paid orders will be gone[\s\S]*You are not a super admin[\s\S]*1 scheduled announcement is paused/);
    assert.deepEqual([900, 5 * 1024 * 1024, 40 * 1024 ** 3].map(page.formatSize), ['900 bytes', '5.0 MB', '40 GB']);
});
