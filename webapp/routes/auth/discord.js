const { randomBytes } = require('node:crypto');
const express = require('express');
const db = require('../database');
const { siteURL } = require('../../lib/util');
const { canLink, linkURL, whoIs } = require('../../lib/discord');

const server = module.exports = express.Router();

const returnURL = (req) => `${siteURL(req)}/auth/discord/authenticate`;

// Links the visitor's Discord account to the one they are logged in with. It isn't a way to log in.
server.get('/auth/discord', (req, res) => {
    if (!req.session.siteUID || !canLink()) return res.redirect('/profile');
    // Comes back from Discord, so nobody can be tricked into linking someone else's account.
    req.session.discordState = randomBytes(24).toString('hex');
    res.redirect(linkURL(returnURL(req), req.session.discordState));
});

server.get('/auth/discord/authenticate', async (req, res) => {
    const { siteUID, discordState } = req.session;
    delete req.session.discordState;
    const { code, state } = req.query;
    if (!siteUID || !canLink() || !discordState || state !== discordState) return res.redirect('/profile#discord');
    if (typeof code !== 'string') return res.redirect('/profile#discord'); // they clicked Cancel
    try {
        const { id, name } = await whoIs(code, returnURL(req));
        const other = await db.DiscordLink.findOne({ where: { discord_id: id } });
        if (other && other.user_id !== siteUID) {
            req.session.discordProblem = `${name} is already linked to another account here. Log in with that one and unlink it first.`;
        } else {
            const [link] = await db.DiscordLink.findOrCreate({ where: { user_id: siteUID }, defaults: { discord_id: id, name, may_move: false } });
            // Another Discord account has to be asked again whether it may be moved.
            await link.update({ discord_id: id, name, ...link.discord_id !== id && { may_move: false } });
        }
    } catch (error) {
        console.error(`Could not link a Discord account: ${error.message}`);
        req.session.discordProblem = 'Discord could not confirm your account. Please try again.';
    }
    res.redirect('/profile#discord');
});

server.post('/profile/discord', async (req, res) => {
    const { siteUID } = req.session;
    if (siteUID) {
        const where = { user_id: siteUID };
        if (req.body?.action === 'unlink') await db.DiscordLink.destroy({ where });
        if (req.body?.action === 'save') await db.DiscordLink.update({ may_move: req.body.may_move === 'yes' }, { where });
    }
    res.redirect('/profile#discord');
});
