const express = require('express');
const db = require('../database');
const settings = require('../../lib/settings');
const { currentPolicy, agreements, policyStates, saveWaiver, partsOf, draft } = require('../../lib/policy');
const { keptNames } = require('../../lib/delete_data');
const { buildHeaderMenu } = require('../partials/header_menu');
const { buildFooter } = require('../partials/footer');

const server = module.exports = express.Router();

const MAX_LENGTH = 50000;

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

server.get('/policy', async (req, res) => {
    const { gatheringID, siteUID } = req.session;
    const policy = await currentPolicy(gatheringID);
    if (!policy) return res.redirect('/');
    const agreed = siteUID ? (await agreements(gatheringID, siteUID)).get(siteUID) : null;
    const { noPolicy, minor } = (await policyStates(gatheringID, siteUID))(siteUID);
    res.render('policy', {
        ...pageData(req, res),
        id: policy.id,
        updated: policy.createdAt,
        parts: partsOf(policy.text),
        agreed: agreed?.createdAt,
        minor,
        canAgree: noPolicy && await db.hasTicket(req.session),
    });
});

// Agrees to the version they saw. Also used by the cart, before the payment starts.
server.post('/api/policy/agree', async (req, res) => {
    const { gatheringID, siteUID: user_id } = req.session;
    if (!user_id) return res.status(401).send({ error: 'Please log in first' });
    const policy = await currentPolicy(gatheringID);
    if (!policy || req.body?.id !== policy.id) return res.status(409).send({ error: 'The policy has just changed. Refresh the page and read it again' });
    const { under_18 } = req.body;
    if (typeof under_18 !== 'boolean') return res.status(400).send({ error: 'Choose whether you will be 18 at the event' });
    await saveWaiver(gatheringID, user_id, { under_18 });
    await db.PolicyAgreement.findOrCreate({ where: { policy_id: policy.id, user_id } });
    res.send({ agreed: true });
});

// ---- For super admins ----

server.get('/admin/policy', async (req, res) => {
    if (!req.session.isSuperAdmin) return res.redirect('/');
    const { gatheringID: gathering_id } = req.session;
    const versions = await db.Policy.findAll({ where: { gathering_id }, order: [['id', 'DESC']] });
    // A new event starts with the text of the last one.
    const earlier = versions.length ? null : await db.Policy.findOne({ order: [['id', 'DESC']] });

    const counted = await agreements(gathering_id);
    const holders = [...new Set((await db.GatheringTicket.findAll({ attributes: ['user_id'], where: { gathering_id } })).map((ticket) => ticket.user_id))];
    const rows = await db.PolicyAgreement.findAll({ where: { policy_id: versions.map((version) => version.id) }, order: [['id', 'DESC']] });
    // Who asked the people that agreed out loud at check-in.
    const askedBy = new Map((await db.PolicyWitness.findAll({ where: { agreement_id: rows.map((row) => row.id) } })).map((witness) => [witness.agreement_id, witness.staff_id]));
    const names = new Map((await db.User.findAll({ attributes: ['id', 'name'], where: { id: [...rows.map((row) => row.user_id), ...askedBy.values()] } })).map((user) => [user.id, user.name]));
    for (const [id, name] of await keptNames([...names.keys()])) names.set(id, name);
    const numberOf = new Map(versions.map((version, i) => [version.id, versions.length - i]));
    res.render('admin_policy', {
        ...pageData(req, res),
        text: versions[0]?.text || earlier?.text || draft(settings.current().group_name),
        published: Boolean(versions[0]?.text),
        notYet: versions[0]?.text ? null : earlier?.text ? 'earlier' : 'draft',
        MAX_LENGTH,
        holders: holders.length,
        holdersAgreed: holders.filter((id) => counted.has(id)).length,
        people: rows.map((row) => ({ name: names.get(row.user_id) || 'Unknown', date: row.createdAt, asked: askedBy.has(row.id) ? names.get(askedBy.get(row.id)) || 'Unknown' : null, version: numberOf.get(row.policy_id), old: counted.get(row.user_id)?.id !== row.id })),
        versions: versions.map((version) => ({ number: numberOf.get(version.id), date: version.createdAt, text: version.text })),
    });
});

// Saves a new version. An empty text means that the event has no policy.
server.post('/api/admin/policy', async (req, res) => {
    if (!req.session.isSuperAdmin) return res.status(403).send({ error: 'Super admins only' });
    const { gatheringID: gathering_id, siteUID } = req.session;
    const text = String(req.body?.text ?? '').replace(/\r\n?/g, '\n').trim();
    const ask_again = req.body?.ask_again === true;
    if (text.length > MAX_LENGTH) return res.status(400).send({ error: `The policy can be up to ${MAX_LENGTH} characters` });
    const [blank] = text.match(/\[[A-Z][^\]a-z]*\]/) || [];
    if (blank) return res.status(400).send({ error: `Fill in or remove ${blank} first` });
    const latest = await db.Policy.findOne({ where: { gathering_id }, order: [['id', 'DESC']] });
    if ((latest?.text || '') !== text || (ask_again && text)) await db.Policy.create({ gathering_id, text, ask_again, created_by: siteUID });
    res.send({ saved: true });
});
