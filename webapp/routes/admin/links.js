const express = require('express');
const db = require('../database');
const { scriptJSON, parseDate, positiveInt } = require('../../lib/util');
const { readAddress, isExternal, isIcon, standardIcon, pickedIcons } = require('../../lib/fun_links');
const { buildHeaderMenu } = require('../partials/header_menu');
const { buildFooter } = require('../partials/footer');

const server = module.exports = express.Router();

function statusOf({ visible, date_start, date_stop }) {
    const now = new Date();
    if (!visible) return { status: 'Hidden', style: 'secondary' };
    if (date_stop && date_stop <= now) return { status: 'Ended', style: 'secondary' };
    if (date_start && date_start > now) return { status: 'Scheduled', style: 'info' };
    return { status: 'In the menu', style: 'success' };
}

server.get('/admin/links', async (req, res) => {
    const { session } = req;
    if (!session.isStaff) return res.redirect('/');
    const links = (await db.FunLink.findAll({ where: { gathering_id: session.gatheringID }, order: [['id', 'ASC']] })).map((link) => link.toJSON());
    const picked = await pickedIcons(links);
    for (const link of links) link.icon = picked.get(link.id) || '';
    res.render('admin_links', {
        layout: 'main',
        page_title: session.gatheringName,
        gatheringName: session.gatheringName,
        user_dropdown: buildHeaderMenu(req, res),
        footer: buildFooter(req, res),
        cartID: session.orderID,
        cartCount: session.orderCount,
        links: links.map((link) => ({ ...link, ...statusOf(link), external: isExternal(link.url), icon: link.icon || standardIcon(link.url) })),
        linksJSON: scriptJSON({ links, start: session.gatheringStart, stop: session.gatheringStop }),
    });
});

server.use('/api/admin/links', (req, res, next) => {
    if (!req.session.isStaff) return res.status(403).send({ error: 'Staff only' });
    next();
});

// Adds a link, or changes the one with this ID.
server.post('/api/admin/links', async (req, res) => {
    const { id, name, url, date_start, date_stop, visible, icon } = req.body || {};
    const values = { name: typeof name === 'string' ? name.trim() : '', url: readAddress(url), visible: visible === true };
    if (!values.name || values.name.length > 40) return res.status(400).send({ error: 'Enter a name of up to 40 characters' });
    if (!values.url) return res.status(400).send({ error: 'Enter a web address, such as https://example.com' });
    if (icon && !isIcon(icon)) return res.status(400).send({ error: 'Pick an icon from the list' });
    try {
        values.date_start = parseDate(date_start);
        values.date_stop = parseDate(date_stop);
    } catch (error) {
        return res.status(400).send({ error: error.message });
    }
    if (values.date_start && values.date_stop && values.date_stop <= values.date_start) return res.status(400).send({ error: 'It must stop showing after it starts' });

    const gathering_id = req.session.gatheringID;
    let link;
    if (id) {
        link = await db.FunLink.findOne({ where: { id: positiveInt(id), gathering_id } });
        if (!link) return res.status(404).send({ error: 'That link is gone. Someone may have deleted it' });
        await link.update(values);
    } else {
        link = await db.FunLink.create({ ...values, gathering_id });
    }
    if (icon) await db.FunLinkIcon.upsert({ link_id: link.id, icon });
    else await db.FunLinkIcon.destroy({ where: { link_id: link.id } });
    res.send({ ok: true });
});

server.post('/api/admin/links/:id/delete', async (req, res) => {
    const id = positiveInt(req.params.id);
    const deleted = await db.FunLink.destroy({ where: { id, gathering_id: req.session.gatheringID } });
    if (deleted) await db.FunLinkIcon.destroy({ where: { link_id: id } });
    res.send({ ok: true });
});
