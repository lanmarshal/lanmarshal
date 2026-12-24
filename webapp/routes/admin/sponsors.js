const express = require('express');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Op } = require('sequelize');
const db = require('../database');
const { scriptJSON, positiveInt, imageTypes } = require('../../lib/util');
const { STATUS_YES, readLink, publicSponsors } = require('../../lib/sponsors');
const { buildHeaderMenu } = require('../partials/header_menu');
const { buildFooter } = require('../partials/footer');

const server = module.exports = express.Router();

const imageFolder = path.join(__dirname, '../../static/images/sponsors');

function pageData(req, res) {
    res.locals.session = req.session;
    return {
        layout: 'main',
        page_title: req.session.gatheringName,
        gatheringName: req.session.gatheringName,
        gatheringID: req.session.gatheringID,
        user_dropdown: buildHeaderMenu(req, res),
        footer: buildFooter(req, res),
    };
}

// Who can be given a company to contact: this event's staff and admins, and super admins.
// Includes anyone who already has one, in case they stopped helping.
async function assignable(gatheringID, assigned) {
    const where = { gathering_id: gatheringID };
    const helpers = [...await db.GatheringStaff.findAll({ where }), ...await db.GatheringAdmin.findAll({ where })];
    const ids = [...helpers.map((helper) => helper.user_id), ...assigned];
    return db.User.findAll({ attributes: ['id', 'name'], where: { [Op.or]: [{ id: ids }, { superAdmin: true }] } });
}

// Each company's answers at other events, newest first, as a Map of sponsor ID to a list.
async function pastAnswers(gatheringID, extra = {}) {
    const statuses = await db.SponsorsStatus.findAll({
        where: { gathering_id: { [Op.ne]: gatheringID }, ...extra },
        // Events before 2024 were all copied in on one day, so those go by event number.
        order: [[db.sequelize.fn('date', db.sequelize.col('createdAt')), 'DESC'], ['gathering_id', 'DESC']],
    });
    const events = new Map((await db.Gathering.findAll()).map((event) => [event.id, event.name]));
    const users = new Map((await db.User.findAll({ attributes: ['id', 'name'] })).map((user) => [user.id, user.name]));
    const past = new Map();
    for (const { sponsor_id, gathering_id, status, assigned_to } of statuses) {
        if (!past.has(sponsor_id)) past.set(sponsor_id, []);
        past.get(sponsor_id).push({
            event: events.get(gathering_id) || `Earlier event #${gathering_id}`,
            status: status || 0,
            assigned: users.get(assigned_to) || null,
        });
    }
    return past;
}

// A sponsor as staff see it, with its status at this event and not at earlier ones.
function forStaff(sponsor, current) {
    const { id, company, contact, email, link, banner, button, updatedAt } = sponsor;
    return { id, company, contact, email, link, banner, button, updatedAt, status: current?.status || 0, assigned_to: current?.assigned_to || 0 };
}

async function listSponsors(gatheringID) {
    const current = new Map((await db.SponsorsStatus.findAll({ where: { gathering_id: gatheringID } })).map((status) => [status.sponsor_id, status]));
    const past = await pastAnswers(gatheringID);
    // Later notes replace earlier ones, which leaves the latest.
    const notes = new Map((await db.SponsorsNotes.findAll({ order: [['createdAt', 'ASC'], ['id', 'ASC']] })).map((note) => [note.sponsor_id, note]));
    return (await db.Sponsors.findAll()).map((sponsor) => ({
        ...forStaff(sponsor, current.get(sponsor.id)),
        past: past.get(sponsor.id) || [],
        note: (notes.get(sponsor.id)?.note || '').slice(0, 300),
        noted: notes.get(sponsor.id)?.createdAt || null,
    }));
}

server.get('/admin/sponsors', async (req, res) => {
    if (!req.session.isStaff) return res.redirect('/');

    const sponsors = await listSponsors(req.session.gatheringID);
    const people = await assignable(req.session.gatheringID, sponsors.map((sponsor) => sponsor.assigned_to));
    res.render('admin_sponsors', {
        ...pageData(req, res),
        managerJSON: scriptJSON({ sponsors, people, me: req.session.siteUID }),
    });
});

server.get('/api/admin/sponsors/:id', async (req, res) => {
    if (!req.session.isStaff) return res.status(403).send({ error: 'Staff only' });

    const sponsor = await db.Sponsors.findByPk(positiveInt(req.params.id));
    if (!sponsor) return res.status(404).send({ error: 'Sponsor not found' });
    const where = { sponsor_id: sponsor.id };
    const notes = await db.SponsorsNotes.findAll({ where, order: [['createdAt', 'DESC'], ['id', 'DESC']] });
    const authors = new Map((await db.User.findAll({ where: { id: notes.map((note) => note.created_by) } })).map((user) => [user.id, user.name]));
    res.send({
        sponsor: forStaff(sponsor, await db.SponsorsStatus.findOne({ where: { ...where, gathering_id: req.session.gatheringID } })),
        past: (await pastAnswers(req.session.gatheringID, where)).get(sponsor.id) || [],
        notes: notes.map(({ created_by, createdAt, note }) => ({ author: authors.get(created_by) || 'Someone', createdAt, note })),
    });
});

// Creates a sponsor, or updates one when save_item_id is set.
server.post('/api/admin/sponsors', async (req, res) => {
    if (!req.session.isStaff) return res.status(403).send({ error: 'Staff only' });
    const body = req.body || {};
    const text = (value) => String(value ?? '').trim();
    const status = Number(body.save_item_status);
    if (!text(body.save_item_company)) return res.status(400).send({ error: 'Enter the name of the company' });
    if (!Number.isInteger(status) || status < 0 || status > STATUS_YES) return res.status(400).send({ error: 'Choose a status' });
    const link = readLink(body.save_item_link);
    if (link === undefined) return res.status(400).send({ error: 'The website must be a web address, such as https://example.com' });

    const uploads = {};
    for (const kind of ['banner', 'button']) {
        const file = req.files?.[`save_item_${kind}_file`];
        if (!file) continue;
        const extension = imageTypes[file.mimetype];
        if (!extension) return res.status(400).send({ error: 'Images must be PNG, JPG, GIF or WebP' });
        uploads[kind] = { file, extension };
    }

    const assignedTo = Number(body.save_item_assigned_to) || 0;
    const assignedUser = assignedTo ? await db.User.findByPk(assignedTo) : null;
    const values = {
        company: text(body.save_item_company),
        contact: text(body.save_item_contact),
        email: text(body.save_item_email),
        link,
        status,
        assigned_to: assignedTo,
        assigned_handle: assignedUser ? assignedUser.name : null,
    };

    const sponsor = body.save_item_id > 0 ? await db.Sponsors.findByPk(body.save_item_id) : db.Sponsors.build();
    if (!sponsor) return res.status(404).send({ error: 'Sponsor not found' });
    sponsor.set(values);
    sponsor.changed('updatedAt', true); // saving always counts as an update, even if only a note was added
    await sponsor.save();

    // File names use the sponsor's ID, which a new sponsor only has once it is saved.
    for (const [kind, { file, extension }] of Object.entries(uploads)) {
        const name = `${sponsor.id}_${kind}.${extension}`;
        await fs.mkdir(imageFolder, { recursive: true });
        await file.mv(path.join(imageFolder, name));
        sponsor[kind] = name;
    }
    await sponsor.save();

    const [current] = await db.SponsorsStatus.findOrCreate({
        where: { sponsor_id: sponsor.id, gathering_id: req.session.gatheringID },
    });
    await current.update({ status, assigned_to: assignedTo });

    if (text(body.save_item_newnote)) {
        await db.SponsorsNotes.create({
            gathering_id: req.session.gatheringID,
            sponsor_id: sponsor.id,
            created_by: req.session.siteUID,
            note: text(body.save_item_newnote),
        });
    }

    res.send({ sponsors: await listSponsors(req.session.gatheringID) });
});

server.get('/sponsors', (req, res) => {
    res.render('sponsors', pageData(req, res));
});

// Only sponsors that said yes to this event, without contact details.
server.get('/api/sponsorsdata', async (req, res) => {
    const aaData = await publicSponsors(req.session.gatheringID, req.query.search?.value); // from the table's search box
    res.send({ draw: Number(req.query.draw), recordsTotal: aaData.length, recordsFiltered: aaData.length, aaData });
});
