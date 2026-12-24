var express = require('express');
var server = module.exports = express.Router();
// const { User } = require('../../../database/database');
const db = require("../database");
const { claim } = require("../../lib/setup");
const { updateLater } = require("../../lib/steam_games");
const { siteURL, previousPage } = require("../../lib/util");

//OpenID Stuff (Steam Login)
const SteamAuth = require("node-steam-openid");
function steamAuth(req) {
    return new SteamAuth({
        realm: siteURL(req), // Site name displayed to users on logon
        returnUrl: `${siteURL(req)}/auth/steam/authenticate`, // Your return route
        apiKey: process.env.AUTH_STEAM_API_KEY // Steam API key
    });
}

server.get('/auth/steam', async function(req, res){
    // console.log("/auth/steam");
    req.session.returnTo = previousPage(req);
    var redirectUrl = await steamAuth(req).getRedirectUrl();
    // console.log(redirectUrl);
    res.redirect(redirectUrl);
});

server.get('/auth/steam/logout', async function(req, res){
    // console.log("/auth/steam/logout");
    req.session.destroy(() => res.redirect("/"));
})

server.get("/auth/steam/authenticate", async (req, res) => {
    console.log("/auth/steam/authenticate");
    try {
        const user = await steamAuth(req).authenticate(req);
        //...do something with the data
        // console.log(user);
        // console.log(user.steamid);
        req.session.steamID = user.steamid;
        // console.log(user.avatar.large);
        req.session.steamAvatar = user.avatar.large;
        // console.log(user.username);
        req.session.steamHandle = user.username;

        // res.send(`<img src='${req.session.steamAvatar}'>`);
        const userDB = await db.User.findOne({where: {
            steamID: user.steamid
          }});
        //   console.log(userDB);
        if (userDB && userDB.length != 0) {
            req.session.siteUID = userDB.id;

            userDB.name = user.username;
            userDB.steamID = user.steamid;
            userDB.steamAvatar = user.avatar.large;
            await userDB.save();
            if (await claim(req, res, userDB)) req.session.returnTo = '/admin/settings'; // a new site, so the rest is next
            // TODO: Update the other places I've stored this (seating chart for speed)
            await db.refreshSession(req); // their roles
            console.log("*************************************************************");
            console.log("User Logon For: " + req.session.steamHandle);
            console.log("req.session.siteUID: " + req.session.siteUID);
            console.log("req.session.isSuperAdmin: " + req.session.isSuperAdmin);
            console.log("req.session.isAdmin: " + req.session.isAdmin);
            console.log("req.session.isStaff: " + req.session.isStaff);
            console.log("*************************************************************");

        } else {
            // console.log("New user, create DB entry.");
            const newUserDB = await db.User.create({name: user.username, steamID: user.steamid, steamAvatar: user.avatar.large});
            req.session.siteUID = newUserDB.id;
            if (await claim(req, res, newUserDB)) req.session.returnTo = '/admin/settings';
        }
        updateLater(req.session.siteUID); // for the Popular Games page
    } catch (error) {
        console.error(error);
    }
    const returnTo = req.session.returnTo || '/';
    delete req.session.returnTo;
    res.redirect(returnTo);
});
