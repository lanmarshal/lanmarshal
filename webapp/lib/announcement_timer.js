// Sends the cards that people scheduled on the Announcements page, when it is time.
const { Op } = require('sequelize');
const db = require('../routes/database');
const { hasBot, serverID } = require('./discord');
const { refuse, needChannel, post, deletePicture, explain } = require('./announcements');

const EVERY = 15000;
const LATE = 30 * 60000; // after this a card isn't sent anymore, because it may no longer make sense

// Whether a card still has this uploaded picture.
const pictureUsed = async (file) => await db.DiscordAnnouncement.count({ where: { file } }) + await db.DiscordScheduled.count({ where: { file } }) > 0;
async function tidy(file) {
    if (file && !await pictureUsed(file)) await deletePicture(file);
}

// Whether someone still has access to announcements. Works without them being on the site.
async function mayAnnounce(user_id) {
    if (await db.findBan(user_id)) return false;
    const roles = await db.findRoles({ siteUID: user_id });
    return roles.superAdmin || await roles.isAdmin((await db.findLiveGathering())?.id) || await db.DiscordAnnouncer.count({ where: { user_id } }) > 0;
}

// Sends one scheduled card, and moves it to the ones that were sent. When that fails, the card stays with the "problem".
// "started" makes sure that it is never sent twice, or changed while it is being sent.
async function sendScheduled(id, now = new Date()) {
    const [mine] = await db.DiscordScheduled.update({ started: true }, { where: { id, started: false, problem: null, send_at: { [Op.lte]: now } } });
    if (!mine) return;
    const row = await db.DiscordScheduled.findByPk(id);
    const stop = (problem) => {
        console.error(`Scheduled announcement ${id} was not sent: ${problem}`);
        return row.update({ started: false, problem });
    };
    try {
        if (now - row.send_at > LATE) return await stop("It wasn't sent in time, because the site or Discord was not available. Choose a new time");
        if (!await mayAnnounce(row.user_id)) return await stop('Whoever scheduled this no longer has access to announcements');
        let channel;
        try {
            channel = await needChannel(row.channel_id, row.ping);
        } catch (error) {
            const { status, message } = explain(error);
            // Nothing was posted yet, so when Discord is the problem it is safe to try again in a moment.
            if (status === 502 || status === 504) return await row.update({ started: false });
            return await stop(message);
        }
        const message_id = await post(row.channel_id, JSON.parse(row.card), row.ping, row.file);
        const { server_id, channel_id, user_id, topic, ping, card, file } = row;
        await db.sequelize.transaction(async (transaction) => {
            await db.DiscordAnnouncement.create({ server_id, channel_id, channel_name: channel.name, message_id, user_id, topic, ping, card, file }, { transaction });
            await row.destroy({ transaction });
        });
        console.log(`Sent scheduled announcement ${id} in Discord channel ${channel_id}`);
    } catch (error) {
        await stop(explain(error).message);
    }
}

// Sends everything that is due.
async function sendDue(now = new Date()) {
    if (!hasBot() || !serverID()) return;
    const due = await db.DiscordScheduled.findAll({ where: { server_id: serverID(), started: false, problem: null, send_at: { [Op.lte]: now } }, order: [['send_at', 'ASC'], ['id', 'ASC']] });
    for (const { id } of due) await sendScheduled(id, now);
}

// The site stopped while it was sending these, so nobody knows if they arrived. Sending them again could post them twice.
const findInterrupted = () => db.DiscordScheduled.update({ started: false, problem: 'The site restarted while sending this. Look in the channel to see if it arrived' }, { where: { started: true } });

// Refuses when a card is being sent at this moment. "action" gets the filter for the database, and returns how many it changed.
async function unlessSending(id, action) {
    if (!await action({ id, started: false })) throw refuse(409, 'That card was just sent. Refresh the page');
}

async function start() {
    await findInterrupted();
    let busy = false;
    const tick = async () => {
        if (busy) return;
        busy = true;
        try { await sendDue(); } catch (error) { console.error('Could not send the scheduled announcements:', error); }
        busy = false;
    };
    setInterval(tick, EVERY);
    await tick();
}

module.exports = { start, sendDue, sendScheduled, findInterrupted, unlessSending, pictureUsed, tidy };
