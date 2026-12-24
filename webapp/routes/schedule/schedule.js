const express = require('express');
const db = require('../database');
const { scriptJSON, parseDate, positiveInt } = require('../../lib/util');
const { isOn } = require('../../lib/features');
const { listTournaments } = require('../../lib/tournaments');
const { buildHeaderMenu } = require('../partials/header_menu');
const { buildFooter } = require('../partials/footer');

const server = module.exports = express.Router();

// The colors are in schedule.css, by the same names.
const KINDS = { general: 'General', tournament: 'Tournament', food: 'Food', giveaway: 'Giveaway', social: 'Social' };
const KIND_LIST = Object.entries(KINDS).map(([id, name]) => ({ id, name }));

function pageData(req, res) {
    return {
        layout: 'main',
        page_title: req.session.gatheringName,
        gatheringName: req.session.gatheringName,
        user_dropdown: buildHeaderMenu(req, res),
        footer: buildFooter(req, res),
        cartID: req.session.orderID,
        cartCount: req.session.orderCount,
    };
}

const MAX_WAITING = 5; // suggestions one person can have waiting at an event

const list = (where) => db.ScheduleItem.findAll({ where, order: [['date_start', 'ASC'], ['id', 'ASC']] });
const forVisitors = ({ id, title, description, location, kind, date_start, date_stop }) => ({ id, title, description, location, kind, date_start, date_stop });

// This event's tournaments, as schedule items. They are read from the tournaments each time, so they are always up to date.
// "state" is set once one has started, because that says more than the clock does.
async function tournamentItems(where) {
    if (!isOn('tournaments')) return [];
    return (await listTournaments(where)).map((tournament) => ({
        id: `tournament-${tournament.id}`,
        tournament: tournament.id,
        title: tournament.name,
        description: [
            tournament.unofficial ? `Unofficial, run by ${tournament.run.name}` : '',
            [tournament.game, tournament.kind, tournament.solo ? 'Solo' : `${tournament.team_size} per team`].filter(Boolean).join(' · '),
            tournament.winner ? `Winner: ${tournament.winner}` : tournament.status,
        ].filter(Boolean).join('\n'),
        location: '',
        kind: 'tournament',
        date_start: tournament.date_start,
        date_stop: null,
        state: tournament.finished ? 'past' : tournament.started ? 'now' : null,
        visible: tournament.visible,
    }));
}
const inOrder = (items) => items.sort((a, b) => a.date_start - b.date_start);

// What visitors see: the schedule, and their own suggestions that are waiting for staff.
async function publicSchedule({ gatheringID: gathering_id, siteUID }) {
    return {
        items: inOrder([
            ...(await list({ gathering_id, visible: true, approved: true })).map(forVisitors),
            ...(await tournamentItems({ gathering_id, visible: true })).map(({ visible, ...item }) => item),
        ]),
        waiting: siteUID ? (await list({ gathering_id, approved: false, created_by: siteUID })).map(forVisitors) : [],
    };
}

// Everything, including hidden items and who suggested the ones that are waiting.
async function staffSchedule(gathering_id) {
    const items = await list({ gathering_id });
    const waiting = items.filter((item) => !item.approved);
    const names = new Map((await db.User.findAll({ attributes: ['id', 'name'], where: { id: waiting.map((item) => item.created_by) } })).map((user) => [user.id, user.name]));
    const own = items.map((item) => ({
        ...forVisitors(item),
        visible: item.visible,
        approved: item.approved,
        ...!item.approved && { by: names.get(item.created_by) || 'Unknown' },
    }));
    return inOrder([...own, ...(await tournamentItems({ gathering_id })).map((item) => ({ ...item, approved: true }))]);
}

// People with a ticket for this event can suggest things until it is over.
const isOver = ({ gatheringStop }) => Boolean(gatheringStop && new Date(gatheringStop) < new Date());

server.get('/schedule', async (req, res) => {
    const { isStaff, siteUID, gatheringStart, gatheringStop } = req.session;
    const open = !isStaff && !isOver(req.session);
    const ticket = open && await db.hasTicket(req.session);
    res.render('schedule', {
        ...pageData(req, res),
        isStaff,
        canSuggest: ticket,
        needsTicket: open && siteUID && !ticket && isOn('store'),
        mustLogIn: open && !siteUID,
        kinds: KIND_LIST,
        scheduleJSON: scriptJSON({ kinds: KINDS, start: gatheringStart, stop: gatheringStop, ...await publicSchedule(req.session) }),
    });
});

// Lets a page that stays open, such as on a big screen at the event, keep up with changes.
server.get('/api/schedule', async (req, res) => {
    res.send(await publicSchedule(req.session));
});

// Suggests an item. Nobody else sees it until staff approve it.
server.post('/api/schedule', async (req, res) => {
    const { gatheringID, siteUID } = req.session;
    if (!siteUID) return res.status(401).send({ error: 'Please log in first' });
    if (isOver(req.session)) return res.status(403).send({ error: 'This event is over' });
    if (!await db.hasTicket(req.session)) return res.status(403).send({ error: 'You need a ticket for this event to suggest something' });
    const { values, error } = readItem(req.body || {});
    if (error) return res.status(400).send({ error });
    if (await db.ScheduleItem.count({ where: { gathering_id: gatheringID, created_by: siteUID, approved: false } }) >= MAX_WAITING) {
        return res.status(400).send({ error: `You already have ${MAX_WAITING} suggestions waiting. Staff need to look at those first` });
    }
    await db.ScheduleItem.create({ ...values, visible: true, approved: false, gathering_id: gatheringID, created_by: siteUID });
    res.send(await publicSchedule(req.session));
});

// Takes back your own suggestion. Once it is approved, only staff can change it.
server.post('/api/schedule/:id/delete', async (req, res) => {
    const { gatheringID, siteUID } = req.session;
    if (!siteUID) return res.status(401).send({ error: 'Please log in first' });
    await db.ScheduleItem.destroy({ where: { id: positiveInt(req.params.id), gathering_id: gatheringID, created_by: siteUID, approved: false } });
    res.send(await publicSchedule(req.session));
});

server.get('/admin/schedule', async (req, res) => {
    if (!req.session.isStaff) return res.redirect('/');
    const { gatheringID, gatheringStart, gatheringStop } = req.session;
    res.render('admin_schedule', {
        ...pageData(req, res),
        kinds: KIND_LIST,
        scheduleJSON: scriptJSON({ kinds: KINDS, items: await staffSchedule(gatheringID), start: gatheringStart, stop: gatheringStop }),
    });
});

// Checks what was filled in. Returns the values to save, or an error to show them.
function readItem(body) {
    const text = (value) => (typeof value === 'string' ? value.trim() : '');
    const values = {
        title: text(body.title),
        description: text(body.description),
        location: text(body.location),
        kind: body.kind,
        visible: body.visible === true,
    };
    if (!values.title) return { error: 'Enter a title' };
    if (values.title.length > 255 || values.location.length > 255) return { error: 'The title and place can be up to 255 characters' };
    if (values.description.length > 5000) return { error: 'The details can be up to 5000 characters' };
    if (!Object.hasOwn(KINDS, values.kind)) return { error: 'Choose a type' };
    try {
        values.date_start = parseDate(body.date_start);
        values.date_stop = parseDate(body.date_stop);
    } catch (error) {
        return { error: error.message };
    }
    if (!values.date_start) return { error: 'Choose when it starts' };
    if (values.date_stop && values.date_stop <= values.date_start) return { error: 'It must end after it starts' };
    return { values };
}

// Adds an item, or changes the one with this ID. Replies with the whole schedule.
server.post('/api/admin/schedule', async (req, res) => {
    const { isStaff, gatheringID, siteUID } = req.session;
    if (!isStaff) return res.status(403).send({ error: 'Staff only' });
    const body = req.body || {};
    const { values, error } = readItem(body);
    if (error) return res.status(400).send({ error });

    if (body.id) {
        const item = await db.ScheduleItem.findOne({ where: { id: positiveInt(body.id), gathering_id: gatheringID } });
        if (!item) return res.status(404).send({ error: 'That item is gone. Someone may have deleted it' });
        await item.update(values);
    } else {
        await db.ScheduleItem.create({ ...values, approved: true, gathering_id: gatheringID, created_by: siteUID });
    }
    res.send({ items: await staffSchedule(gatheringID) });
});

server.post('/api/admin/schedule/:id/approve', async (req, res) => {
    const { isStaff, gatheringID } = req.session;
    if (!isStaff) return res.status(403).send({ error: 'Staff only' });
    const [changed] = await db.ScheduleItem.update({ approved: true }, { where: { id: positiveInt(req.params.id), gathering_id: gatheringID } });
    if (!changed) return res.status(404).send({ error: 'That suggestion is gone. It may have been taken back. Refresh the page' });
    res.send({ items: await staffSchedule(gatheringID) });
});

server.post('/api/admin/schedule/:id/delete', async (req, res) => {
    const { isStaff, gatheringID } = req.session;
    if (!isStaff) return res.status(403).send({ error: 'Staff only' });
    await db.ScheduleItem.destroy({ where: { id: positiveInt(req.params.id), gathering_id: gatheringID } });
    res.send({ items: await staffSchedule(gatheringID) });
});

server.publicSchedule = publicSchedule; // for the big screen
