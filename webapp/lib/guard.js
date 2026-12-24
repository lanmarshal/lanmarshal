const { BlockList, isIP } = require('node:net');

// Slows down visitors who send too many requests, and blocks addresses that keep asking for things that aren't there.
// Everything is kept in memory, so restarting the site clears it.
const LIMITS = {
    requests: 300, // each minute, for each person who is logged in, or each address
    photos: 3000, // the same, for gallery pictures, because one page can show hundreds
    errors: 30, // different pages that gave an error, for each address, before it is blocked
    minute: 60 * 1000,
    errorWindow: 10 * 60 * 1000,
    blockTime: 60 * 60 * 1000,
};

// This server and its own network: the container's health check, and proxies that don't pass on who the visitor is.
// Blocking one of these could block everyone.
const local = new BlockList();
for (const [address, bits] of [['127.0.0.0', 8], ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['169.254.0.0', 16], ['100.64.0.0', 10]]) {
    local.addSubnet(address, bits, 'ipv4');
}
for (const [address, bits] of [['::1', 128], ['fc00::', 7], ['fe80::', 10]]) local.addSubnet(address, bits, 'ipv6');

// What to count an address as, or null if it must never be limited.
function addressKey(ip = '') {
    const address = ip.replace(/^::ffff:(?=\d+\.)/i, '').replace(/%.*$/, '');
    const version = isIP(address);
    if (!version || local.check(address, `ipv${version}`)) return null;
    if (version === 4) return address;
    // One home or phone has a whole /64 of IPv6 addresses, so count those together.
    const [start, end] = address.split('::').map((part) => part.split(':').filter(Boolean));
    const groups = end ? [...start, ...Array(Math.max(0, 8 - start.length - end.length)).fill('0'), ...end] : start;
    return `${groups.slice(0, 4).map((group) => parseInt(group, 16).toString(16)).join(':')}::/64`;
}

// Goes after the session, because people who are logged in are counted by account and never blocked. At the event,
// everyone shares one internet address, and one of them must not be able to lock out the rest.
function createGuard(options = {}) {
    const limits = { ...LIMITS, ...options };
    const requests = new Map(); // who: number of requests
    const errors = new Map(); // address: Set of pages
    const blocked = new Map(); // address: when the block ends
    let warned = false;

    setInterval(() => requests.clear(), limits.minute).unref();
    setInterval(() => {
        errors.clear();
        for (const [address, until] of blocked) if (until <= Date.now()) blocked.delete(address);
    }, limits.errorWindow).unref();

    function refuse(req, res, milliseconds, message, html = '') {
        req.session = null; // so that a flood of visitors isn't saved as sessions
        res.status(429).set({ 'Retry-After': String(Math.ceil(milliseconds / 1000)), 'Cache-Control': 'no-store' });
        if (req.path.startsWith('/api/')) return res.send({ error: message });
        res.send(`<!doctype html><title>Too many requests</title><p>${message}</p>${html}`);
    }

    return (req, res, next) => {
        const address = addressKey(req.ip);
        if (!address) return next();

        const cloudflare = addressKey(req.get('cf-connecting-ip'));
        if (!warned && cloudflare && cloudflare !== address) {
            warned = true;
            console.warn(`Cloudflare says a visitor is ${cloudflare}, but the site sees ${address}. If you use Cloudflare in front of another proxy, set TRUSTED_PROXIES=2 in .env, or many visitors could be blocked together.`);
        }

        const user = req.session?.siteUID;
        const kind = req.path.startsWith('/gallery/photo/') ? 'photos' : 'requests';
        const who = `${kind} ${user ? `user ${user}` : address}`;
        const count = (requests.get(who) || 0) + 1;
        requests.set(who, count);
        if (count > limits[kind]) {
            if (count === limits[kind] + 1) console.warn(`Slowing down ${user ? `user ${user} at ` : ''}${address}: more than ${limits[kind]} ${kind} in a minute`);
            return refuse(req, res, limits.minute, 'Too many requests. Please wait a minute and try again.');
        }
        if (user) return next();

        const until = blocked.get(address);
        // Logging in still works, so someone who shares the address isn't stuck.
        if (until > Date.now() && !['/auth/steam', '/auth/steam/authenticate'].includes(req.path)) {
            return refuse(req, res, until - Date.now(), 'Too many errors came from your internet address, so it is blocked for a while. Log in to continue.', '<p><a href="/auth/steam">Log in with Steam</a></p>');
        }

        // Different pages, because a scanner tries many, while a broken picture is the same one each time.
        // The path is read now, as routers change it. Errors from 500 up are the site's own fault.
        const page = req.path.slice(0, 200);
        res.on('finish', () => {
            if (res.statusCode < 400 || res.statusCode >= 500 || req.session?.siteUID || blocked.get(address) > Date.now()) return;
            const pages = errors.get(address) || new Set();
            errors.set(address, pages.add(page));
            if (pages.size < limits.errors) return;
            blocked.set(address, Date.now() + limits.blockTime);
            errors.delete(address);
            console.warn(`Blocked ${address} for ${Math.round(limits.blockTime / 60000)} minutes: errors on ${pages.size} different pages. The last was ${JSON.stringify(page)}`);
        });
        next();
    };
}

module.exports = { createGuard, addressKey };
