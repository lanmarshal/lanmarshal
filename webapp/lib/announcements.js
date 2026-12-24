// Cards that people write on the Announcements page, and the bot posts in a Discord channel.
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { bot, hasBot, serverID } = require('./discord');
const settings = require('./settings');
const { imageTypes } = require('./util');

// Inside the gallery's folder, so it is in the same backups. The gallery itself never shows these.
const folder = path.resolve('gallery', 'announcements');
fs.mkdirSync(folder, { recursive: true });

const MAX_PICTURE = 8 * 1024 * 1024; // Discord takes a little more
// Discord's own limits.
const MAX = { text: 1900, title: 256, description: 4096, fields: 25, name: 256, value: 1024, footer: 2048, buttons: 5, label: 80, total: 6000 };

const refuse = (status, message) => Object.assign(new Error(message), { status, visitor: true });

function readText(value, most, what) {
    const text = typeof value === 'string' ? value.trim() : '';
    if (text.length > most) throw refuse(400, `${what} can be up to ${most} characters`);
    return text;
}
function readURL(value, what, most = 2000) {
    const text = readText(value, most, what);
    if (text && !/^https?:$/.test(URL.parse(text)?.protocol)) throw refuse(400, `${what} must be a web address that starts with https://`);
    return text;
}
const readList = (value) => (Array.isArray(value) ? value.filter((entry) => entry && typeof entry === 'object') : []);

// Checks a card from the page, and returns only what we know. "hasPicture" is for one that is uploaded.
function readCard(body, hasPicture) {
    const card = {
        text: readText(body?.text, MAX.text, 'The text above the card'),
        title: readText(body?.title, MAX.title, 'The title'),
        url: readURL(body?.url, 'The link of the title'),
        description: readText(body?.description, MAX.description, 'The message'),
        color: /^#[0-9a-f]{6}$/i.test(body?.color) ? body.color.toLowerCase() : settings.current().accent,
        fields: readList(body?.fields).map((field) => ({ name: readText(field.name, MAX.name, 'The name of a detail'), value: readText(field.value, MAX.value, 'A detail'), inline: field.inline === true })).filter((field) => field.name || field.value),
        image: hasPicture ? '' : readURL(body?.image, 'The big picture'),
        thumbnail: readURL(body?.thumbnail, 'The small picture'),
        footer: readText(body?.footer, MAX.footer, 'The small text at the bottom'),
        buttons: readList(body?.buttons).map((button) => ({ label: readText(button.label, MAX.label, 'The text on a button'), url: readURL(button.url, 'The link of a button', 512) })).filter((button) => button.label || button.url),
    };
    if (card.fields.length > MAX.fields) throw refuse(400, `A card can have up to ${MAX.fields} details`);
    if (card.fields.some((field) => !field.name || !field.value)) throw refuse(400, 'Each detail needs a name and a text');
    if (card.buttons.length > MAX.buttons) throw refuse(400, `A card can have up to ${MAX.buttons} buttons`);
    if (card.buttons.some((button) => !button.label || !button.url)) throw refuse(400, 'Each button needs a text and a link');
    if (card.url && !card.title) throw refuse(400, 'Enter a title for the link');
    if (!card.title && !card.description && !card.fields.length && !card.image && !hasPicture) throw refuse(400, 'The card is still empty. Enter a title or a message');
    const total = [card.title, card.description, card.footer, ...card.fields.flatMap((field) => [field.name, field.value])].join('').length;
    if (total > MAX.total) throw refuse(400, `The card is too long for Discord. All its text together can be ${MAX.total} characters`);
    return card;
}

// The message for Discord. "ping" is '', 'here', 'everyone' or a role's ID. Nothing else in the text can notify anyone.
// "file" is the name of an uploaded picture.
function buildMessage(card, ping, file) {
    const everyone = ping === 'here' || ping === 'everyone';
    const image = file ? `attachment://${file}` : card.image;
    return {
        content: [ping && (everyone ? `@${ping}` : `<@&${ping}>`), card.text].filter(Boolean).join(' '),
        embeds: [{
            ...card.title && { title: card.title },
            ...card.url && { url: card.url },
            ...card.description && { description: card.description },
            color: parseInt(card.color.slice(1), 16),
            fields: card.fields,
            ...image && { image: { url: image } },
            ...card.thumbnail && { thumbnail: { url: card.thumbnail } },
            ...card.footer && { footer: { text: card.footer } },
        }],
        components: card.buttons.length ? [{ type: 1, components: card.buttons.map(({ label, url }) => ({ type: 2, style: 5, label, url })) }] : [],
        attachments: file ? [{ id: 0, filename: file }] : [], // when a card changes, this also drops the picture it had
        allowed_mentions: { parse: everyone ? ['everyone'] : [], roles: ping && !everyone ? [ping] : [] },
    };
}

// ---- Pictures ----

const isPicture = (name) => /^[0-9a-f-]{36}\.(png|jpg|gif|webp)$/.test(name);

async function savePicture(upload) {
    const type = imageTypes[upload.mimetype];
    if (!type) throw refuse(400, 'The picture must be a PNG, JPEG, GIF or WebP');
    if (upload.size > MAX_PICTURE) throw refuse(400, 'The picture can be up to 8 MB');
    const file = `${randomUUID()}.${type}`;
    await upload.mv(path.join(folder, file));
    return file;
}
const deletePicture = (file) => fs.promises.rm(path.join(folder, file), { force: true });
const sendPicture = (res, file) => res.set('X-Content-Type-Options', 'nosniff').sendFile(file, { root: folder }, (error) => {
    if (error && !res.headersSent) res.status(404).send('Not found');
});

// ---- Discord ----

const ADMINISTRATOR = 1n << 3n, MENTION_EVERYONE = 1n << 17n;
const NEEDED = { 'View Channel': 1n << 10n, 'Send Messages': 1n << 11n, 'Embed Links': 1n << 14n, 'Attach Files': 1n << 15n };

// What a member may do in a channel, the way Discord works it out: their roles together, then the channel's own rules for
// everyone, for their roles, and for them.
function permissionsIn(channel, { server, member_id, held, roles }) {
    const all = [server, ...held];
    let allowed = roles.filter((role) => all.includes(role.id)).reduce((sum, role) => sum | BigInt(role.permissions), 0n);
    if (allowed & ADMINISTRATOR) return ~0n;
    const rules = channel.permission_overwrites || [];
    for (const ids of [[server], held, [member_id]]) {
        const chosen = rules.filter((rule) => ids.includes(rule.id));
        allowed &= ~chosen.reduce((sum, rule) => sum | BigInt(rule.deny), 0n);
        allowed |= chosen.reduce((sum, rule) => sum | BigInt(rule.allow), 0n);
    }
    return allowed;
}

// Where the bot can post: { channels, roles }. A channel has "missing" with what the bot isn't allowed to do there. Channels it can't
// see are left out. "ping" says whether it can notify everyone there. The roles can be notified too.
async function places() {
    const server = serverID();
    if (!hasBot() || !server) throw refuse(503, 'The Discord bot is not set up. A super admin can do that in Settings');
    const { id: member_id } = await bot('GET', '/users/@me');
    const [channels, roles, member] = await Promise.all([
        bot('GET', `/guilds/${server}/channels`), bot('GET', `/guilds/${server}/roles`), bot('GET', `/guilds/${server}/members/${member_id}`),
    ]);
    const section = (channel) => channels.find((entry) => entry.id === channel.parent_id);
    const order = (channel) => [section(channel)?.position ?? -1, channel.position];
    return {
        channels: channels
            .filter((channel) => channel.type === 0 || channel.type === 5) // text and announcement channels
            .sort((a, b) => order(a)[0] - order(b)[0] || order(a)[1] - order(b)[1])
            .map((channel) => {
                const allowed = permissionsIn(channel, { server, member_id, held: member.roles, roles });
                return {
                    id: channel.id,
                    name: channel.name,
                    section: section(channel)?.name || '',
                    missing: Object.keys(NEEDED).filter((name) => !(allowed & NEEDED[name])),
                    ping: Boolean(allowed & MENTION_EVERYONE),
                };
            })
            .filter((channel) => !channel.missing.includes('View Channel')),
        roles: roles.filter((role) => role.id !== server && !role.managed).sort((a, b) => b.position - a.position)
            .map(({ id, name, mentionable }) => ({ id, name, mentionable })),
    };
}

// The channel to post in, if the bot can do that and notify these people.
async function needChannel(channel_id, ping) {
    const { channels, roles } = await places();
    const channel = channels.find((entry) => entry.id === channel_id);
    if (!channel) throw refuse(400, channel_id ? "That channel is gone, or the bot can't see it. Choose another one" : 'Choose a channel');
    if (channel.missing.length) throw refuse(409, `The bot needs these permissions in #${channel.name}: ${channel.missing.join(', ')}`);
    if (!ping) return channel;
    const role = roles.find((entry) => entry.id === ping);
    if (ping !== 'here' && ping !== 'everyone' && !role) throw refuse(400, 'Choose who to notify');
    if (!channel.ping && !role?.mentionable) throw refuse(409, `The bot can't notify ${role ? 'that role' : 'everyone'} in #${channel.name}. It needs the Discord permission to mention everyone`);
    return channel;
}

async function withPicture(message, file) {
    if (!file) return message;
    const form = new FormData();
    form.set('payload_json', JSON.stringify(message));
    form.set('files[0]', new Blob([await fs.promises.readFile(path.join(folder, file))]), file);
    return form;
}
const post = async (channel_id, card, ping, file) => (await bot('POST', `/channels/${channel_id}/messages`, await withPicture(buildMessage(card, ping, file), file))).id;
const change = async ({ channel_id, message_id }, card, ping, file) => bot('PATCH', `/channels/${channel_id}/messages/${message_id}`, await withPicture(buildMessage(card, ping, file), file));
async function remove({ channel_id, message_id }) {
    await bot('DELETE', `/channels/${channel_id}/messages/${message_id}`).catch((error) => {
        if (error.status !== 404) throw error; // someone deleted it in Discord already
    });
}

// What to tell someone when Discord doesn't do it.
function explain(error) {
    if (error.visitor) return error;
    console.error(`Announcement: ${error.message}`, error.code || error.cause?.code || '');
    if (error.name === 'TimeoutError') return refuse(504, "Discord didn't answer in time. Look in the channel before you try again, because it may have worked");
    if (error.status === 401) return refuse(502, "Discord doesn't accept the bot's token. Check AUTH_DISCORD_TOKEN in .env");
    if (error.status === 403) return refuse(502, "Discord doesn't allow the bot to do that. Check its permissions");
    if (error.status === 404) return refuse(404, 'That message or channel is gone in Discord');
    if (error.status === 400) return refuse(400, 'Discord did not accept the card. Check the links and pictures');
    if (error.status) return refuse(502, `Discord refused with status ${error.status}. Try again later`);
    return refuse(502, 'Could not reach Discord. Try again');
}

module.exports = { refuse, readCard, buildMessage, isPicture, savePicture, deletePicture, sendPicture, permissionsIn, places, needChannel, post, change, remove, explain };
