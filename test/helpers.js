// Runs the real app against an empty database in a temporary folder.
// .env is never read.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-marshal-test-'));
process.chdir(folder);
Object.assign(process.env, {
    SESSION_SECRET: 'test',
    HTTPS_DOMAIN: 'example.test',
    AUTH_STEAM_API_KEY: 'test',
    PAYPAL_MODE: 'sandbox',
});

const express = require('express');
const app = require('../server');
const db = require('../webapp/routes/database');

// Lets a test give a visitor roles without storing them. Other visitors get their real ones.
const findRoles = db.findRoles;
db.findRoles = async (session) => {
    const roles = session.testRoles;
    if (!roles) return findRoles(session);
    return { superAdmin: Boolean(roles.isSuperAdmin), isAdmin: () => Boolean(roles.isAdmin), isStaff: () => Boolean(roles.isStaff) };
};

async function startApp() {
    await db.ready;
    // Test-only login: a wrapper app sets session values before the real routes run.
    const wrapper = express();
    const logins = new Map();
    const session = require('express-session');
    const store = new session.MemoryStore();
    wrapper.use(session({ secret: 'test', resave: false, saveUninitialized: true, store }));
    wrapper.use(express.json());
    wrapper.post('/test/login', (req, res) => {
        const { isSuperAdmin, isAdmin, isStaff, ...values } = req.body;
        Object.assign(req.session, values);
        if (isSuperAdmin || isAdmin || isStaff) req.session.testRoles = { isSuperAdmin, isAdmin, isStaff };
        res.send('ok');
    });
    wrapper.use(app); // express-session skips itself when a session already exists
    const listener = await new Promise((resolve) => {
        const instance = wrapper.listen(0, '127.0.0.1', () => resolve(instance));
    });
    const base = `http://127.0.0.1:${listener.address().port}`;

    // A visitor with their own cookies.
    async function visitor(sessionValues, ip) {
        let cookie = '';
        async function request(url, { method = 'GET', json, form } = {}) {
            const headers = { cookie, ...ip && { 'x-forwarded-for': ip } };
            let body;
            if (json) { headers['content-type'] = 'application/json'; body = JSON.stringify(json); }
            if (form) body = form;
            const response = await fetch(base + url, { method: json || form ? 'POST' : method, headers, body, redirect: 'manual' });
            const setCookie = response.headers.getSetCookie()[0];
            if (setCookie) cookie = setCookie.split(';')[0];
            return { status: response.status, location: response.headers.get('location'), text: await response.text() };
        }
        await request('/');
        if (sessionValues) await request('/test/login', { json: sessionValues });
        return request;
    }

    return { visitor, close: () => new Promise((resolve) => { listener.closeAllConnections(); listener.close(resolve); }) };
}

module.exports = { startApp, db };
