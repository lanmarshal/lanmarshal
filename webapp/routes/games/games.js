const express = require('express');
const db = require('../database');
const { scriptJSON } = require('../../lib/util');
const { ticketHolders } = require('../../lib/signup');
const { LABELS, outdated, updateGames, popularGames, AT_ONCE } = require('../../lib/steam_games');
const { buildHeaderMenu } = require('../partials/header_menu');
const { buildFooter } = require('../partials/footer');

const server = module.exports = express.Router();

const holdersOf = async ({ gatheringID }) => [...await ticketHolders(gatheringID)];

// For people with a ticket, and staff.
server.get('/games', async (req, res) => {
    const { isStaff, isAdmin } = req.session;
    if (!isStaff && !await db.hasTicket(req.session)) return res.redirect('/');
    const holders = await holdersOf(req.session);
    const { sharing, games } = await popularGames(holders, isStaff);
    res.render('games', {
        layout: 'main',
        page_title: req.session.gatheringName,
        gatheringName: req.session.gatheringName,
        user_dropdown: buildHeaderMenu(req, res),
        footer: buildFooter(req, res),
        cartID: req.session.orderID,
        cartCount: req.session.orderCount,
        holders: holders.length,
        sharing,
        private: await db.SteamLibrary.count({ where: { user_id: holders, shared: false } }),
        waiting: isAdmin ? (await outdated(holders)).length : 0,
        labels: LABELS,
        gamesJSON: scriptJSON(games),
    });
});

// For admins. Gets the lists of a few ticket holders from Steam, and replies with how many are left. The page asks again until that is 0.
server.post('/api/games/update', async (req, res) => {
    if (!req.session.isAdmin) return res.status(403).send({ error: 'Admins only' });
    const waiting = await outdated(await holdersOf(req.session));
    const now = waiting.slice(0, AT_ONCE);
    try {
        await updateGames(now);
    } catch (error) {
        console.error(`Steam games: ${error.message}`);
        return res.status(502).send({ error: 'Steam did not answer. Try again later' });
    }
    res.send({ left: waiting.length - now.length });
});
