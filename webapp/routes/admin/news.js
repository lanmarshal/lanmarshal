const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const express = require('express');
const db = require('../database');
const { scriptJSON, parseDate, imageTypes } = require('../../lib/util');
const { buildHeaderMenu } = require('../partials/header_menu');
const { buildFooter } = require('../partials/footer');

const server = module.exports = express.Router();

const imageFolder = path.join(__dirname, '../../static/images/news');

server.get('/admin/news', async (req, res) => {
    if (!req.session.isAdmin) return res.redirect('/');

    const articles = await db.GatheringNews.findAll({
        where: { gathering_id: req.session.gatheringID },
        order: [['id', 'ASC']],
    });

    res.locals.session = req.session;
    res.render('admin_news', {
        layout: 'main',
        page_title: req.session.gatheringName,
        gatheringName: req.session.gatheringName,
        gatheringID: req.session.gatheringID,
        user_dropdown: buildHeaderMenu(req, res),
        footer: buildFooter(req, res),
        newsItemsOnDisplay: articles.map((article) => article.toJSON()),
        newsItemsJSON: scriptJSON(articles),
    });
});

server.post('/api/news', async (req, res) => {
    if (!req.session.isAdmin) return res.status(403).send({ error: 'Admins only' });
    const body = req.body || {};
    const where = { id: body.id || null, gathering_id: req.session.gatheringID };

    if (body.action === 'deleteNews') {
        await db.GatheringNews.destroy({ where });
        return res.send(true);
    }

    const values = {
        title: body.title,
        article: body.article,
        visible: body.visible == 1,
        date_start: parseDate(body.date_start),
        date_stop: parseDate(body.date_stop),
    };
    if (body.action === 'editNews') {
        await db.GatheringNews.update(values, { where });
    } else {
        await db.GatheringNews.create({
            ...values,
            created_by: req.session.siteUID,
            gathering_id: req.session.gatheringID,
        });
    }
    res.send(true);
});

// Saves images added in the article editor. The replies are in the form Jodit expects.
server.post('/api/news/images', async (req, res) => {
    const refuse = (status, message) => res.status(status).send({ success: false, data: { messages: [message] } });
    if (!req.session.isAdmin) return refuse(403, 'Only admins can upload images. You may need to log in again');
    const files = Object.values(req.files || {}).flat();
    if (!files.length) return refuse(400, 'Choose an image to upload');
    if (files.some((file) => !imageTypes[file.mimetype])) return refuse(400, 'Images must be PNG, JPG, GIF or WebP');
    if (files.some((file) => file.truncated)) return refuse(413, 'Images can be up to 50 MB');

    await fs.mkdir(imageFolder, { recursive: true });
    const names = [];
    for (const file of files) {
        const name = `${randomUUID()}.${imageTypes[file.mimetype]}`; // never the visitor's own file name
        await file.mv(path.join(imageFolder, name));
        names.push(name);
    }
    res.send({ success: true, data: { baseurl: '/images/news/', files: names, isImages: names.map(() => true) } });
});
