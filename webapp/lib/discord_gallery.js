// Copies pictures posted in one Discord channel to the photo gallery, where they wait for approval.
// It asks Discord for new messages once a minute, so nothing is missed while the site is off.
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Op } = require('sequelize');
const db = require('../routes/database');
const { setting, settingName } = require('./discord');

const API = 'https://discord.com/api/v10';
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_TRIES = 5;

const settings = () => ({
    token: (process.env.AUTH_DISCORD_TOKEN || '').trim(),
    channel: setting('DISCORD_GALLERY_CHANNEL_ID'),
    since: setting('DISCORD_GALLERY_SINCE'),
});

// Discord's IDs contain the time they were made, so this is where messages from a moment on start.
const idAt = (date) => String(BigInt(Math.max(0, date.getTime() - 1420070400000)) << 22n);

// A problem that trying again won't solve.
class PermanentError extends Error {}

async function getMessages({ token, channel }, after) {
    const response = await fetch(`${API}/channels/${channel}/messages?after=${after}&limit=100`, {
        headers: { Authorization: `Bot ${token}` },
        signal: AbortSignal.timeout(20000),
    });
    if (response.ok) return (await response.json()).sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
    const reasons = {
        401: 'AUTH_DISCORD_TOKEN is not right',
        403: 'the bot may not read that channel. It needs View Channel and Read Message History',
        404: `there is no such channel. Check ${settingName('DISCORD_GALLERY_CHANNEL_ID')}`,
    };
    throw new Error(reasons[response.status] || `Discord answered with status ${response.status}`);
}

// Downloads a picture as a JPEG that fits in a square. Discord makes it, which also drops hidden details.
async function download(attachment, size) {
    const url = URL.parse(attachment.proxy_url || '');
    if (url?.protocol !== 'https:' || !/\.discordapp\.(net|com)$/.test(url.hostname)) throw new PermanentError('it has no usable address');
    const scale = Math.min(1, size / Math.max(attachment.width, attachment.height));
    url.searchParams.set('format', 'jpeg');
    url.searchParams.set('width', Math.max(1, Math.round(attachment.width * scale)));
    url.searchParams.set('height', Math.max(1, Math.round(attachment.height * scale)));
    const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
    if (response.status >= 400 && response.status < 500 && response.status !== 429) throw new PermanentError(`Discord could not convert it (status ${response.status})`);
    if (!response.ok) throw new Error(`status ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > MAX_BYTES || !bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) throw new PermanentError('it is not a usable JPEG');
    return bytes;
}

// The event a picture is most likely of: the last one that had started when it was posted.
async function eventAt(date) {
    return await db.Gathering.findOne({ where: { date_start: { [Op.lte]: date } }, order: [['date_start', 'DESC'], ['id', 'DESC']] })
        || db.findLiveGathering();
}

async function savePicture(message, attachment) {
    if (await db.DiscordPhoto.findOne({ where: { attachment_id: attachment.id } })) return; // also if staff deleted it
    const gathering = await eventAt(new Date(message.timestamp));
    if (!gathering) throw new PermanentError('there is no event to add it to');
    const large = await download(attachment, 2048);
    const small = await download(attachment, 480);
    const file = randomUUID();
    await fs.mkdir('gallery', { recursive: true });
    await fs.writeFile(path.join('gallery', `${file}.jpg`), large);
    await fs.writeFile(path.join('gallery', `${file}_small.jpg`), small);
    await db.sequelize.transaction(async (transaction) => {
        const photo = await db.GalleryPhoto.create({ gathering_id: gathering.id, user_id: null, file, approved: false }, { transaction });
        await db.DiscordPhoto.create({
            photo_id: photo.id, attachment_id: attachment.id, author: message.author.global_name || message.author.username,
        }, { transaction });
    });
}

const isPicture = (attachment) => /^image\/(?!svg)/.test(attachment.content_type || '') && attachment.width > 0 && attachment.height > 0;
const tries = new Map(); // attachment ID to how often it went wrong

// Looks for new pictures once. Throws if it has to stop early; the next check carries on from there.
async function checkChannel() {
    const options = settings();
    const { channel, since } = options;
    const from = since ? new Date(since) : new Date();
    if (Number.isNaN(from.getTime())) throw new Error(`${settingName('DISCORD_GALLERY_SINCE')} must be a date such as 2027-02-19`);

    // Starts from now, or from DISCORD_GALLERY_SINCE. Changing that setting starts over; no picture is added twice.
    let [place] = await db.DiscordChannel.findOrCreate({ where: { channel_id: channel }, defaults: { since, last_message_id: idAt(from) } });
    if (place.since !== since) {
        if (since) await place.update({ since, last_message_id: idAt(from) });
        else await place.update({ since });
    }

    for (;;) {
        const messages = await getMessages(options, place.last_message_id);
        for (const message of messages) {
            for (const attachment of message.author.bot ? [] : (message.attachments || []).filter(isPicture)) {
                try {
                    await savePicture(message, attachment);
                } catch (error) {
                    const count = (tries.get(attachment.id) || 0) + 1;
                    tries.set(attachment.id, count);
                    if (!(error instanceof PermanentError) && count < MAX_TRIES) throw new Error(`could not get a picture: ${error.message}`);
                    console.error(`Discord gallery: skipped a picture because ${error.message}`);
                }
                tries.delete(attachment.id);
            }
            await place.update({ last_message_id: message.id });
        }
        if (messages.length < 100) return;
    }
}

// Checks every minute from now on, if it is set up.
function start(wait = 60000) {
    const { token, channel } = settings();
    if (!channel) return;
    if (!token || !/^\d{15,21}$/.test(channel)) {
        console.error(`Discord gallery is off: it needs AUTH_DISCORD_TOKEN, and a channel ID in ${settingName('DISCORD_GALLERY_CHANNEL_ID')}`);
        return;
    }
    let problem = null;
    const check = async () => {
        try {
            await checkChannel();
            if (problem !== '') console.log('Discord gallery: watching the channel for pictures');
            problem = '';
        } catch (error) {
            // Once for each kind of problem, not every minute.
            if (problem !== error.message) console.error(`Discord gallery: ${error.message}. Trying again every minute`);
            problem = error.message;
        }
        setTimeout(check, wait).unref();
    };
    check();
}

module.exports = { start, checkChannel };
