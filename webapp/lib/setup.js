// The first start of a new site. Without a Steam key nobody can log in, so /setup asks for it before anything else. After that,
// the first login becomes the super admin.
//
// Anyone on the internet could get there first, so it takes a code that is only in the log of the site, and in a file next to
// the database. The browser that entered it gets a cookie, so that only that login counts.
const { randomInt, timingSafeEqual } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const db = require('../routes/database');
const { has } = require('./env_file');
const { refuse } = require('./signup');

const FILE = path.resolve('setup-code.txt');
const COOKIE = 'lan_marshal_setup';
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // without those that look alike
const MAX_WRONG = 10; // in ten minutes
const state = { code: null, blocked: false }; // "blocked" is when there is no site to show yet
let wrong = [];

const hasAdmin = async () => await db.User.count({ where: { superAdmin: true } }) > 0;

// Runs when the site starts.
async function prepare() {
    const admin = await hasAdmin();
    const steam = has('AUTH_STEAM_API_KEY');
    state.code = null;
    state.blocked = !admin && !steam;
    if (admin && steam) return fs.rmSync(FILE, { force: true });
    try { state.code = fs.readFileSync(FILE, 'utf8').trim() || null; } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (!state.code) {
        state.code = Array.from({ length: 12 }, (_, i) => (i && i % 4 === 0 ? '-' : '') + LETTERS[randomInt(LETTERS.length)]).join('');
        fs.writeFileSync(FILE, `${state.code}\n`, { mode: 0o600 });
    }
    console.log(`${steam ? 'This site has no super admin yet' : 'There is no Steam key, so nobody can log in'}. Open /setup on the site, and enter this code: ${state.code}`);
}

const clean = (code) => String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
function matches(code) {
    const [given, real] = [Buffer.from(clean(code)), Buffer.from(clean(state.code))];
    return Boolean(state.code) && given.length === real.length && timingSafeEqual(given, real);
}
function checkCode(code, now = Date.now()) {
    wrong = wrong.filter((time) => now - time < 600000);
    if (wrong.length >= MAX_WRONG) throw refuse(429, 'Too many wrong codes. Wait ten minutes, or restart the site');
    if (matches(code)) return;
    wrong.push(now);
    throw refuse(403, 'That code is not correct. It is in the log of the site, and in setup-code.txt next to the database');
}

// After a login. Makes them the super admin if they entered the code, and there is none yet. Returns whether it did.
async function claim(req, res, user) {
    const code = req.cookies?.[COOKIE];
    if (!code || !matches(code) || await hasAdmin()) return false;
    await user.update({ superAdmin: true });
    res.clearCookie(COOKIE);
    state.code = null;
    fs.rmSync(FILE, { force: true });
    console.log(`User ${user.id} set up the site and is now the super admin`);
    return true;
}

module.exports = { FILE, COOKIE, state, hasAdmin, prepare, checkCode, claim };
