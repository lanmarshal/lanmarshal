// The Announcements page: write a card, see what it looks like, and let the bot post it in Discord.
const express = require('express');
const db = require('../database');
const { scriptJSON, parseDate, positiveInt, siteURL } = require('../../lib/util');
const { findIdeas } = require('../../lib/announcement_ideas');
const { refuse, readCard, isPicture, savePicture, sendPicture, places, needChannel, post, change, remove, explain } = require('../../lib/announcements');
const { sendScheduled, unlessSending, pictureUsed, tidy } = require('../../lib/announcement_timer');
const settings = require('../../lib/settings');
const { addressOf } = require('../../lib/identity');
const { serverID } = require('../../lib/discord');
const { notDeleted } = require('../../lib/delete_data');
const { buildHeaderMenu } = require('../partials/header_menu');
const { buildFooter } = require('../partials/footer');

const server = module.exports = express.Router();

const MAX_SHOWN = 30; // of the cards that were sent
const MAX_AHEAD = 366 * 86400000;

// Your own cards, and for admins everyone's.
const mayChange = ({ siteUID, isAdmin }, sent) => Boolean(isAdmin || sent.user_id === siteUID);

// The cards that were sent, and the ones that are waiting for their time.
async function history(session) {
    const rows = await db.DiscordAnnouncement.findAll({ order: [['id', 'DESC']], limit: MAX_SHOWN });
    const waiting = await db.DiscordScheduled.findAll({ order: [['send_at', 'ASC'], ['id', 'ASC']] });
    const names = new Map((await db.User.findAll({ attributes: ['id', 'name'], where: { id: [...rows, ...waiting].map((row) => row.user_id) } })).map((user) => [user.id, user.name]));
    const about = (row) => ({
        id: row.id, card: JSON.parse(row.card), file: row.file, topic: row.topic, channel: row.channel_name,
        by: names.get(row.user_id) || 'Unknown', mine: mayChange(session, row),
    });
    return {
        sent: rows.map((row) => ({ ...about(row), date: row.createdAt, link: `https://discord.com/channels/${row.server_id}/${row.channel_id}/${row.message_id}` })),
        scheduled: waiting.map((row) => ({ ...about(row), channel_id: row.channel_id, ping: row.ping, send_at: row.send_at, problem: row.problem })),
    };
}

// Who may use this page besides the admins. Only admins get to see that, and to change it.
async function access() {
    const ids = (await db.DiscordAnnouncer.findAll()).map((row) => row.user_id);
    const users = await db.User.findAll({ attributes: ['id', 'name', 'steamID', 'steamAvatar', 'superAdmin'], where: await notDeleted() });
    return users.filter((user) => !user.superAdmin).map(({ id, name, steamID, steamAvatar }) => ({ id, name, steamID, steamAvatar, allowed: ids.includes(id) }));
}

server.get('/admin/announce', async (req, res) => {
    const { session } = req;
    if (!session.canAnnounce) return res.redirect('/');
    res.render('admin_announce', {
        layout: 'main',
        page_title: session.gatheringName,
        gatheringName: session.gatheringName,
        user_dropdown: buildHeaderMenu(req, res),
        footer: buildFooter(req, res),
        cartID: session.orderID,
        cartCount: session.orderCount,
        isAdmin: session.isAdmin,
        accent: settings.current().accent,
        announceJSON: scriptJSON({
            ideas: await findIdeas(session.gatheringID),
            ...await history(session),
            people: session.isAdmin ? await access() : [],
            logo: `${siteURL({})}${addressOf('logo')}`,
            accent: settings.current().accent,
        }),
    });
});

server.get('/admin/announce/picture/:name', (req, res) => {
    if (!req.session.canAnnounce || !isPicture(req.params.name)) return res.status(404).send('Not found');
    sendPicture(res, req.params.name);
});

server.use('/api/admin/announce', (req, res, next) => {
    if (!req.session.canAnnounce) return res.status(403).send({ error: 'You have no access to announcements' });
    next();
});

// Runs a route, and tells the visitor in plain words when Discord or the card is the problem.
const answer = (action) => async (req, res) => {
    try {
        res.send(await action(req));
    } catch (error) {
        const { status, message, lists } = explain(error.status === 400 && !error.visitor && /^Dates/.test(error.message) ? refuse(400, error.message) : error);
        res.status(status).send({ ...lists, error: message });
    }
};

// The channels and roles to choose from. The page asks for it separately, because Discord can be slow.
server.get('/api/admin/announce/places', answer(() => places()));

// The card arrives as JSON in "data", with "picture" if one is uploaded. "file" in it is a picture from an earlier card.
async function readRequest(req) {
    let body;
    try { body = JSON.parse(req.body?.data); } catch { throw refuse(400, 'That did not work. Try again'); }
    const upload = req.files?.picture;
    if (Array.isArray(upload)) throw refuse(400, 'Choose one picture');
    const old = !upload && typeof body?.file === 'string' && isPicture(body.file) ? body.file : null;
    if (old && !await pictureUsed(old)) throw refuse(409, 'That picture is gone. Choose it again');
    const card = readCard(body?.card, Boolean(upload || old));
    return { body, card, upload, old };
}
// When to send a card, or null for right away.
function readTime(value) {
    if (!value) return null;
    const date = parseDate(value);
    if (date <= new Date()) throw refuse(400, 'Choose a time in the future');
    if (date - new Date() > MAX_AHEAD) throw refuse(400, 'Choose a time within a year');
    return date;
}
async function needSent(req, model = db.DiscordAnnouncement) {
    const sent = await model.findByPk(positiveInt(req.params.id));
    if (!sent) throw refuse(404, 'That card is gone. Refresh the page');
    if (!mayChange(req.session, sent)) throw refuse(403, 'Only admins can change a card from someone else');
    return sent;
}

// Sends a card, or schedules it when there is a "send_at".
server.post('/api/admin/announce', answer(async (req) => {
    const { body, card, upload, old } = await readRequest(req);
    const send_at = readTime(body.send_at);
    const ping = typeof body.ping === 'string' ? body.ping : '';
    const channel = await needChannel(body.channel, ping);
    const file = upload ? await savePicture(upload) : old;
    const topic = typeof body.topic === 'string' ? body.topic.slice(0, 100) : null;
    const values = { server_id: serverID(), channel_id: channel.id, channel_name: channel.name, user_id: req.session.siteUID, topic, ping, card: JSON.stringify(card), file };
    if (send_at) {
        await db.DiscordScheduled.create({ ...values, send_at, started: false, problem: null });
        return history(req.session);
    }
    let message_id;
    try {
        message_id = await post(channel.id, card, ping, file);
    } catch (error) {
        await tidy(file);
        throw error;
    }
    await db.DiscordAnnouncement.create({ ...values, message_id });
    console.log(`User ${req.session.siteUID} posted an announcement in Discord channel ${channel.id}`);
    return history(req.session);
}));

// Gives someone access to this page, or takes it back.
server.post('/api/admin/announce/people', answer(async (req) => {
    if (!req.session.isAdmin) throw refuse(403, 'Admins only');
    const user = await db.User.findByPk(positiveInt(req.body?.user_id));
    if (!user) throw refuse(404, 'That person is gone. Refresh the page');
    if (req.body.allowed === true) await db.DiscordAnnouncer.findOrCreate({ where: { user_id: user.id }, defaults: { added_by: req.session.siteUID } });
    else await db.DiscordAnnouncer.destroy({ where: { user_id: user.id } });
    console.log(`User ${req.session.siteUID} ${req.body.allowed === true ? 'gave' : 'took'} access to announcements: user ${user.id}`);
    return { people: await access() };
}));

// Changes a card that wasn't sent yet, or sends it now when there is no "send_at".
server.post('/api/admin/announce/scheduled/:id', answer(async (req) => {
    const row = await needSent(req, db.DiscordScheduled);
    const { body, card, upload, old } = await readRequest(req);
    const send_at = readTime(body.send_at);
    const ping = typeof body.ping === 'string' ? body.ping : '';
    const channel = await needChannel(body.channel, ping);
    const before = row.file;
    const file = upload ? await savePicture(upload) : old;
    // Whoever saves it last answers for it, because it is only sent when that person has access.
    const values = { server_id: serverID(), channel_id: channel.id, channel_name: channel.name, user_id: req.session.siteUID, ping, card: JSON.stringify(card), file, send_at: send_at || new Date(), problem: null };
    try {
        await unlessSending(row.id, async (where) => (await db.DiscordScheduled.update(values, { where }))[0]);
    } finally {
        await tidy(file);
        if (before !== file) await tidy(before);
    }
    if (!send_at) {
        await sendScheduled(row.id);
        const left = await db.DiscordScheduled.findByPk(row.id);
        if (left) throw Object.assign(refuse(502, left.problem || 'Discord is not available. The site tries again in a moment'), { lists: await history(req.session) });
    }
    return history(req.session);
}));

server.post('/api/admin/announce/scheduled/:id/delete', answer(async (req) => {
    const row = await needSent(req, db.DiscordScheduled);
    await unlessSending(row.id, (where) => db.DiscordScheduled.destroy({ where }));
    await tidy(row.file);
    return history(req.session);
}));

// Changes a card that was sent. Discord doesn't notify anyone about that.
server.post('/api/admin/announce/:id', answer(async (req) => {
    const sent = await needSent(req);
    const { card, upload, old } = await readRequest(req);
    const before = sent.file;
    const file = upload ? await savePicture(upload) : old;
    try {
        await change(sent, card, sent.ping, file);
    } catch (error) {
        await tidy(file);
        throw error;
    }
    await sent.update({ card: JSON.stringify(card), file });
    if (before !== file) await tidy(before);
    return history(req.session);
}));

server.post('/api/admin/announce/:id/delete', answer(async (req) => {
    const sent = await needSent(req);
    await remove(sent);
    await sent.destroy();
    await tidy(sent.file);
    return history(req.session);
}));
