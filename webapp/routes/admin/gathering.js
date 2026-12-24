var express = require('express');
var server = module.exports = express.Router();
const db = require("../database");
const { scriptJSON, parseDate, positiveInt } = require("../../lib/util");
const { notDeleted } = require("../../lib/delete_data");
const { buildHeaderMenu } = require("../partials/header_menu");
const { buildFooter } = require("../partials/footer");

server.get('/admin/gathering/:gatheringID', async (req, res, next) => {
    if(!req.session.isSuperAdmin){
        res.redirect('/');
        return;
    }

    const gathering = await db.Gathering.findOne({ where: { id: req.params.gatheringID }});
    if (!gathering) return res.redirect('/admin/gathering');

    res.locals.session = req.session;
    res.render('admin_gathering_edit', {layout: 'main',
                        page_title: req.session.gatheringName,
                        gatheringName: req.session.gatheringName,
                        gatheringID: req.session.gatheringID,
                        user_dropdown: await buildHeaderMenu(req, res),
                        footer: await buildFooter(req, res),
                        gathering: gathering.toJSON(),
                    });
});

server.post('/admin/gathering/:gatheringID', async (req, res, next) => {
    if(!req.session.isSuperAdmin){
        res.redirect('/');
        return;
    }

    const gathering = await db.Gathering.findOne({ where: { id: req.params.gatheringID }});
    gathering.name = req.body.save_item_name;
    gathering.date_start = parseDate(req.body.save_item_date_start);
    gathering.date_stop = parseDate(req.body.save_item_date_stop);
    gathering.address1 = req.body.save_item_address1;
    gathering.address2 = req.body.save_item_address2;
    gathering.city = req.body.save_item_city;
    gathering.state = req.body.save_item_state;
    gathering.zip = req.body.save_item_zip;
    gathering.visible = req.body.save_item_visible;

    await gathering.save();

    res.redirect('/admin/gathering'); return;
});

// Switches this super admin to another event, so it can be set up while it is hidden. "live" switches back.
server.post('/admin/gathering/view/:gatheringID', (req, res) => {
    if (!req.session.isSuperAdmin) return res.redirect('/');
    req.session.viewGatheringID = positiveInt(req.params.gatheringID);
    res.redirect('/admin/gathering');
});

// A POST, so that following a link can never delete an event.
server.post('/admin/gathering/delete/:gatheringID', async (req, res, next) => {
    if(!req.session.isSuperAdmin){
        res.redirect('/');
        return;
    }

    await db.Gathering.destroy({ where: { id: req.params.gatheringID }});

    res.redirect('/admin/gathering'); return;
});

server.get('/admin/gathering', async (req, res, next) => {
    if(!req.session.isSuperAdmin){
        res.redirect('/');
        return;
    }

    const gatherings = await db.Gathering.findAll({ order: [['createdAt', 'DESC'], ['id', 'DESC']] });
    const live = await db.findLiveGathering();

    res.locals.session = req.session;
    res.render('admin_gathering', {layout: 'main',
                        page_title: req.session.gatheringName,
                        gatheringName: req.session.gatheringName,
                        gatheringID: req.session.gatheringID,
                        user_dropdown: await buildHeaderMenu(req, res),
                        footer: await buildFooter(req, res),
                        gatherings: gatherings.map((gathering) => ({
                            ...gathering.toJSON(),
                            isLive: gathering.id === live?.id,
                            isViewing: gathering.id === req.session.gatheringID,
                        })),
                    });
});

server.post('/admin/gathering', async (req, res, next) => {
    if(!req.session.isSuperAdmin){
        res.redirect('/');
        return;
    }

    await db.Gathering.create({
        name: req.body.save_item_name,
        date_start: parseDate(req.body.save_item_date_start),
        date_stop: parseDate(req.body.save_item_date_stop),
        address1: req.body.save_item_address1,
        address2: req.body.save_item_address2,
        city: req.body.save_item_city,
        state: req.body.save_item_state,
        zip: req.body.save_item_zip,
        visible: req.body.save_item_visible,
    });

    res.redirect('/admin/gathering'); return;
});

const roles = {
    Admin: { model: db.GatheringAdmin, role: 'Admins', page: 'admins', about: 'Admins can do everything staff can, run the store, news and PayPal sales, and see and ban users.' },
    Staff: { model: db.GatheringStaff, role: 'Staff', page: 'staff', about: 'Staff can check people in, move people, reserve seats and manage sponsors.' },
};

// Actions are addAdmin, deleteAdmin, addStaff and deleteStaff.
// When adding, user_id is a user. When deleting, it is the ID of the admin or staff entry.
server.post('/api/admin/gathering', async (req, res) => {
    if (!req.session.isSuperAdmin) return res.status(403).send({ error: 'Super admins only' });
    const { action, user_id } = req.body || {};
    const [, verb, kind] = /^(add|delete)(Admin|Staff)$/.exec(action) || [];
    const id = positiveInt(user_id);
    if (!verb || !id) return res.status(400).send({ error: 'Not a valid request' });
    const { model } = roles[kind];

    if (verb === 'delete') {
        await model.destroy({ where: { id } });
        return res.send({ [`deleted${kind}`]: id });
    }
    if (!await db.User.findByPk(id)) return res.status(400).send({ error: 'That user does not exist' });
    const gathering_id = positiveInt(req.body.gathering_id) || req.session.gatheringID;
    const [entry] = await model.findOrCreate({ where: { user_id: id, gathering_id }, defaults: { added_by_user: req.session.siteUID } });
    res.send({ [`new${kind}`]: entry.id, user_id: id });
});

for (const [kind, other] of [['Admin', 'Staff'], ['Staff', 'Admin']]) {
    const { model, role, page, about } = roles[kind];
    server.get(`/admin/gathering/${page}/:gatheringID`, async (req, res) => {
        if (!req.session.isSuperAdmin) return res.redirect('/');
        const gathering = await db.Gathering.findByPk(req.params.gatheringID);
        if (!gathering) return res.redirect('/admin/gathering');

        res.render('admin_gathering_people', {
            layout: 'main',
            page_title: req.session.gatheringName,
            gatheringName: req.session.gatheringName,
            user_dropdown: buildHeaderMenu(req, res),
            footer: buildFooter(req, res),
            cartID: req.session.orderID,
            cartCount: req.session.orderCount,
            gathering: gathering.toJSON(),
            role,
            about,
            otherRole: roles[other].role,
            otherPage: roles[other].page,
            kindJSON: scriptJSON(kind),
            members: scriptJSON(await model.findAll({ attributes: ['id', 'user_id'], where: { gathering_id: gathering.id }, order: [['id', 'ASC']] })),
            allUsers: scriptJSON(await db.User.findAll({ attributes: ['id', 'name', 'steamID', 'steamAvatar'], where: await notDeleted() })),
        });
    });
}
