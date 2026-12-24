// Adds settings that are missing to .env. It never shows or replaces one that is already there: for that, someone has to be on the server.
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const { PLACES } = require('./restore');
const { refuse } = require('./signup');

const DISCORD = 'https://discord.com/developers/applications';
const PAYPAL = 'https://developer.paypal.com/dashboard/applications';
// The keys that pages can ask for. "about" is what doesn't work without them.
const KEYS = [
    { name: 'AUTH_STEAM_API_KEY', label: 'Steam API key', about: 'Nobody can log in without it', link: 'https://steamcommunity.com/dev/apikey', needed: true },
    { name: 'PAYPAL_SANDBOX_CLIENT_ID', label: 'PayPal client ID, for testing', about: 'For test payments', link: PAYPAL },
    { name: 'PAYPAL_SANDBOX_SECRET', label: 'PayPal secret, for testing', about: 'For test payments', link: PAYPAL },
    { name: 'PAYPAL_LIVE_CLIENT_ID', label: 'PayPal client ID, for real payments', about: 'For selling tickets', link: PAYPAL },
    { name: 'PAYPAL_LIVE_SECRET', label: 'PayPal secret, for real payments', about: 'For selling tickets', link: PAYPAL },
    { name: 'AUTH_DISCORD_KEY', label: 'Discord client ID', about: 'For linking Discord accounts', link: DISCORD },
    { name: 'AUTH_DISCORD_SECRET', label: 'Discord client secret', about: 'For linking Discord accounts', link: DISCORD },
    { name: 'AUTH_DISCORD_TOKEN', label: 'Discord bot token', about: 'For announcements, tournament channels and pictures from Discord', link: DISCORD },
];

const has = (name) => Boolean((process.env[name] || '').trim());
// Where Steam and PayPal send people back to. The name in .env.example is not a real one.
const hasAddress = () => has('SITE_URL') || has('SITE_URL_FROM_REQUEST') || (has('HTTPS_DOMAIN') && process.env.HTTPS_DOMAIN !== 'lan.example.com');
// For the pages: which keys there are, without what they are.
const listKeys = () => KEYS.map((key) => ({ ...key, set: has(key.name) }));

function readAddress(value) {
    const url = URL.parse(String(value ?? '').trim());
    if (!url || !/^https?:$/.test(url.protocol) || !url.hostname || url.pathname !== '/' || url.search || url.hash || url.username) throw refuse(400, 'Enter the address of the site, such as https://lan.example.com');
    return url.protocol === 'https:' && !url.port ? { HTTPS_DOMAIN: url.hostname } : { SITE_URL: url.origin };
}

// Saves the keys that were filled in, and the address if there is none yet. Returns the names of what was added. The site has to restart to use them.
// "replace" is one that may be set already.
function addKeys(body = {}, replace = null) {
    const values = {};
    for (const { name, label } of KEYS) {
        const value = typeof body[name] === 'string' ? body[name].trim() : '';
        if (!value) continue;
        if (has(name) && name !== replace) throw refuse(409, `${label} is already set. Change it in .env on the server`);
        // Nothing that could end the value early, and add other settings.
        if (value.length > 500 || !/^[\x21-\x7e]+$/.test(value) || /['"`\\]/.test(value)) throw refuse(400, `${label}: that doesn't look right. Copy it again, without spaces or quotes`);
        values[name] = value;
    }
    if (!hasAddress() && body.address) Object.assign(values, readAddress(body.address));
    if (!has('SESSION_SECRET')) values.SESSION_SECRET = randomBytes(32).toString('hex');
    const names = Object.keys(values);
    if (names.length) write(values);
    return names;
}

function write(values) {
    let file = PLACES['.env'];
    let text = '';
    try {
        file = fs.realpathSync(file); // it can be a link
        text = fs.readFileSync(file, 'utf8');
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
    }
    const lines = text.split('\n');
    while (lines.length && !lines.at(-1).trim()) lines.pop();
    for (const [name, value] of Object.entries(values)) {
        const line = `${name}='${value}'`;
        const at = lines.findLastIndex((entry) => new RegExp(`^\\s*(export\\s+)?${name}\\s*=`).test(entry)); // the last one counts
        if (at < 0) lines.push(line);
        else lines[at] = line;
    }
    fs.writeFileSync(`${file}.new`, `${lines.join('\n')}\n`, { mode: 0o600 });
    fs.renameSync(`${file}.new`, file);
}

module.exports = { listKeys, hasAddress, has, addKeys };
