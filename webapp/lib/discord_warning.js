// Warns people in voice channels that are about to close: with a message in the channel's chat, and a spoken one.
// The bot plays that from the server's soundboard. It only has to join for that, not send sound itself.
const fs = require('node:fs/promises');
const path = require('node:path');
const { bot, serverID } = require('./discord');

const FILE = path.join(__dirname, '../sounds/closing.mp3'); // Discord allows 5.2 seconds and 512 KB
const NAME = 'Channel closing soon'; // a new sound needs a new name, or servers keep the one they have
const EARLIER = ['Channel closing']; // names of sounds that this one replaces
const INSTEAD = 'sad horn'; // one of Discord's own sounds, for when ours can't be added

// "warn" is how long before closing. The bot is in one channel at a time: it waits "join" to get in, and stays up to "stay" for the sound.
const times = { warn: 30000, join: 700, stay: 6000 };
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// Makes place for a new sound. Only takes away what the bot added itself.
async function removeEarlier(items) {
    const old = items.filter((entry) => EARLIER.includes(entry.name));
    if (!old.length) return;
    try {
        const { id } = await bot('GET', '/users/@me');
        for (const { sound_id, user } of old) if (user?.id === id) await bot('DELETE', `/guilds/${serverID()}/soundboard-sounds/${sound_id}`);
    } catch (error) {
        console.error(`Discord: could not remove the earlier closing message from the soundboard: ${error.message}`);
    }
}

let sound = null; // the ID of what to play
async function findSound() {
    const { items } = await bot('GET', `/guilds/${serverID()}/soundboard-sounds`);
    const ours = items.find((entry) => entry.name === NAME);
    if (ours) return ours.sound_id;
    await removeEarlier(items);
    try {
        const data = (await fs.readFile(FILE)).toString('base64');
        return (await bot('POST', `/guilds/${serverID()}/soundboard-sounds`, { name: NAME, sound: `data:audio/mpeg;base64,${data}`, volume: 1 })).sound_id;
    } catch (error) {
        console.error(`Discord: could not add the closing message to the soundboard (${error.message}), so a horn plays instead. The bot needs Create Expressions, and the soundboard a free place`);
        const defaults = await bot('GET', '/soundboard-default-sounds');
        return (defaults.find((entry) => entry.name === INSTEAD) || defaults[0]).sound_id;
    }
}

// "join" puts the bot in a voice channel, or in none for null. "isClosing" says whether a channel still is.
async function warn(rows, join, isClosing) {
    for (const { channel_id, close_at } of rows) {
        const content = `This channel closes <t:${Math.round(close_at / 1000)}:R>. Thanks for playing!`;
        await bot('POST', `/channels/${channel_id}/messages`, { content, allowed_mentions: { parse: [] } }).catch(() => {});
    }
    if (!join) return;
    try {
        sound ||= await findSound();
        const stay = Math.min(times.stay, times.warn * 0.8 / rows.length - times.join);
        for (const { channel_id } of rows) {
            if (!await isClosing(channel_id)) continue;
            join(channel_id);
            await sleep(times.join);
            await bot('POST', `/channels/${channel_id}/send-soundboard-sound`, { sound_id: sound });
            await sleep(Math.max(0, stay));
        }
    } catch (error) {
        sound = null; // someone may have removed it
        console.error(`Discord: could not play the closing message (${error.message}). The bot needs Connect, Speak and Use Soundboard`);
    } finally {
        join(null);
    }
}

// One round at a time, as the bot can't be in two channels. This never throws.
let queue = Promise.resolve();
const announce = (...values) => { queue = queue.then(() => warn(...values)).catch((error) => console.error(`Discord: ${error.message}`)); };

module.exports = { announce, times, idle: () => queue };
