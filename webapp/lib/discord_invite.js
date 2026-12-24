// Getting the bot into a Discord server, for the Settings page: the link to invite it, and what it can see once it is there.
const { bot, hasBot, setting } = require('./discord');
const { refuse } = require('./signup');

// What the bot uses, by the names people see in Discord.
const PERMISSIONS = {
    'View Channels': 10, 'Send Messages': 11, 'Embed Links': 14, 'Attach Files': 15, 'Read Message History': 16, 'Mention @everyone, @here, and All Roles': 17,
    'Manage Channels': 4, 'Manage Roles': 28, Connect: 20, 'Move Members': 24, Speak: 21, 'Use Soundboard': 42, 'Create Expressions': 43, 'Pin Messages': 51,
};
const ADMINISTRATOR = 1n << 3n;
const bit = (name) => 1n << BigInt(PERMISSIONS[name]);
const ALL = Object.keys(PERMISSIONS).reduce((sum, name) => sum | bit(name), 0n);
const READS_MESSAGES = 1 << 18 | 1 << 19; // the Message Content Intent, for big and small bots

// Opens a page in Discord where someone chooses the server. They need the Manage Server permission there. Doing it again for the
// same server gives the bot what it is missing.
function inviteLink(client_id, guild_id) {
    const query = new URLSearchParams({ client_id, scope: 'bot applications.commands', permissions: String(ALL), ...guild_id && { guild_id } });
    return `https://discord.com/oauth2/authorize?${query}`;
}

const missingIn = ({ permissions }) => {
    const has = BigInt(permissions);
    return has & ADMINISTRATOR ? [] : Object.keys(PERMISSIONS).filter((name) => !(has & bit(name)));
};

// A development copy uses the same bot, but must stay away from the real server.
const offLimits = () => (process.env.DISCORD_MODE === 'test' ? setting('DISCORD_SERVER_ID', 'LIVE') : null);

// Everything the page shows. "server" is the one that is chosen there, which may not be saved yet.
async function look(server, redirect) {
    if (!hasBot()) throw refuse(409, 'Add the Discord bot token under Keys first');
    try {
        const [app, guilds] = await Promise.all([bot('GET', '/applications/@me'), bot('GET', '/users/@me/guilds')]);
        const servers = guilds.filter((guild) => guild.id !== offLimits()).map((guild) => ({ id: guild.id, name: guild.name, missing: missingIn(guild), invite: inviteLink(app.id, guild.id) }));
        const chosen = servers.some((entry) => entry.id === server);
        const channels = chosen ? (await bot('GET', `/guilds/${server}/channels`)).filter(({ type }) => type === 0 || type === 5).sort((a, b) => a.position - b.position) : [];
        return {
            name: app.name, invite: inviteLink(app.id), servers,
            channels: channels.map(({ id, name }) => ({ id, name })),
            reads: Boolean(app.flags & READS_MESSAGES),
            redirect: (app.redirect_uris || []).includes(redirect) ? null : redirect, // still to add, for linking accounts
            portal: `https://discord.com/developers/applications/${app.id}`,
        };
    } catch (error) {
        if (error.status === 401) throw refuse(502, 'Discord does not accept the bot token. Correct AUTH_DISCORD_TOKEN in .env on the server, and restart the site');
        console.error(`Could not ask Discord about the bot: ${error.status || error.cause?.code || error.name}`);
        throw refuse(502, 'Discord did not answer. Try again in a moment');
    }
}

module.exports = { PERMISSIONS, inviteLink, look };
