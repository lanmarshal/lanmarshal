// Talks to Discord. For linking accounts, set AUTH_DISCORD_KEY and AUTH_DISCORD_SECRET in .env.
// For the bot to make channels and move people, set AUTH_DISCORD_TOKEN and LIVE_DISCORD_SERVER_ID.
const API = 'https://discord.com/api/v10';

// Which server and channel to use: LIVE_DISCORD_... on the site, and TEST_DISCORD_... on a development copy, which
// never uses the live ones. A name without LIVE_ or TEST_ is used when the full one is empty.
const settingName = (name) => `${process.env.DISCORD_MODE === 'test' ? 'TEST' : 'LIVE'}_${name}`;
const chosen = new Map(); // what super admins saved on the Settings page, by its full name. See settings.js
function setting(name, kind) { // "kind" is LIVE or TEST, to look at the other one
    const full = kind ? `${kind}_${name}` : settingName(name);
    return (chosen.get(full) ?? (process.env[full] || (kind ? '' : process.env[name]) || '')).trim();
}

const settings = () => ({
    id: (process.env.AUTH_DISCORD_KEY || '').trim(),
    secret: (process.env.AUTH_DISCORD_SECRET || '').trim(),
});
const canLink = () => Boolean(settings().id && settings().secret);

// Where to send someone to choose their Discord account. "state" comes back with them.
function linkURL(redirect_uri, state) {
    const query = new URLSearchParams({ client_id: settings().id, response_type: 'code', scope: 'identify', prompt: 'consent', redirect_uri, state });
    return `https://discord.com/oauth2/authorize?${query}`;
}

// Whose account it is: { id, name }. Discord's key to their account is only used for this, and never saved.
async function whoIs(code, redirect_uri) {
    const { id, secret } = settings();
    const answer = await fetch(`${API}/oauth2/token`, {
        method: 'POST',
        headers: { Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}` },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri }),
        signal: AbortSignal.timeout(10000),
    });
    if (!answer.ok) throw new Error(`Discord refused the login with status ${answer.status}`);
    const { access_token } = await answer.json();
    const user = await fetch(`${API}/users/@me`, { headers: { Authorization: `Bearer ${access_token}` }, signal: AbortSignal.timeout(10000) });
    if (!user.ok) throw new Error(`Discord did not say who it is, with status ${user.status}`);
    const { id: discordID, username, global_name } = await user.json();
    if (!/^\d{15,21}$/.test(discordID)) throw new Error('Discord gave an unusable ID');
    return { id: discordID, name: String(global_name || username) };
}

const hasBot = () => Boolean((process.env.AUTH_DISCORD_TOKEN || '').trim());
const serverID = () => { const id = setting('DISCORD_SERVER_ID'); return /^\d{15,21}$/.test(id) ? id : null; };

// Does something as the bot. The body is sent as JSON, or as it is when it is a FormData with files. Throws an error with the "status", and Discord's own "code", when Discord refuses.
async function bot(method, path, body) {
    const files = body instanceof FormData;
    for (let tries = 1; ; tries++) {
        const response = await fetch(API + path, {
            method,
            headers: { Authorization: `Bot ${process.env.AUTH_DISCORD_TOKEN.trim()}`, ...body && !files && { 'Content-Type': 'application/json' } },
            body: files ? body : body && JSON.stringify(body),
            signal: AbortSignal.timeout(files ? 30000 : 10000),
        });
        if (response.ok) return response.status === 204 ? null : response.json();
        const details = await response.json().catch(() => ({}));
        // Discord says how long to wait when the bot goes too fast.
        if (response.status === 429 && tries < 4 && details.retry_after <= 30) {
            await new Promise((resolve) => { setTimeout(resolve, details.retry_after * 1000 + 100); });
            continue;
        }
        throw Object.assign(new Error(`Discord refused with status ${response.status}`), { status: response.status, code: details.code });
    }
}

// Text that people typed, without Discord's formatting.
const plain = (text) => String(text ?? '').replace(/[\\*_~`|<>[\]#@:]/g, '\\$&');

module.exports = { chosen, setting, settingName, bot, hasBot, serverID, plain, canLink, linkURL, whoIs };
