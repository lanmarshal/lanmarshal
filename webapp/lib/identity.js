// What makes the site look like the group's own: its name, logo, icon and color, and the shape on the big screen.
// Super admins choose these on the Settings page. The pictures are in the database, so every backup has them.
const fs = require('node:fs');
const path = require('node:path');
const db = require('../routes/database');
const settings = require('./settings');
const { refuse } = require('./signup');
const { source } = require('./discord_widget');
const { homepage } = require('../../package.json'); // where to get the source code
const { states } = require('./features');
const { SIGNS } = require('./signs');
const { imageTypes } = require('./util');

const KINDS = { logo: '/images/logo.png', icon: '/images/icon.png' };
const MAX_PICTURE = 1024 * 1024;
const BACKGROUND = [0x21, 0x25, 0x29]; // of the pages
const BANNER = fs.readFileSync(path.join(__dirname, '../static/images/default_banner.svg'), 'utf8');

const pictures = new Map(); // kind to { type, data, version }, as the site has one process

// Runs when the site starts.
async function loadPictures() {
    pictures.clear();
    for (const { kind, type, data, updatedAt } of await db.SitePicture.findAll()) pictures.set(kind, { type, data, version: updatedAt.getTime() });
}
const pictureOf = (kind) => pictures.get(kind);

async function savePicture(kind, type, data) {
    if (!Object.hasOwn(KINDS, kind)) throw refuse(404, 'There is no such picture');
    if (!imageTypes[type] || !Buffer.isBuffer(data) || !data.length) throw refuse(400, 'Choose a PNG, JPG, GIF or WebP picture');
    if (data.length > MAX_PICTURE) throw refuse(400, 'Choose a picture of up to 1 MB');
    await db.SitePicture.upsert({ kind, type, data });
    await loadPictures();
}
async function removePicture(kind) {
    await db.SitePicture.destroy({ where: { kind } });
    await loadPictures();
}

// Sends the group's picture, or goes on to the standard one in static/images. The address changes with the picture, so browsers can keep it.
const sendPicture = (kind) => (req, res, next) => {
    const picture = pictures.get(kind);
    if (!picture) return next();
    res.set({ 'Content-Type': picture.type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': `public, max-age=${req.query.v ? 31536000 : 3600}` }).send(picture.data);
};
const addressOf = (kind) => `${KINDS[kind]}?v=${pictures.get(kind)?.version || 0}`;

// A dark color can't be read on the dark pages, so it is made lighter until it can be.
function readable(color) {
    const light = (rgb) => rgb.map((part) => part / 255).map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4)).reduce((sum, part, i) => sum + part * [0.2126, 0.7152, 0.0722][i], 0);
    let rgb = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
    while ((light(rgb) + 0.05) / (light(BACKGROUND) + 0.05) < 4.5) rgb = rgb.map((part) => Math.min(255, Math.ceil(part + (255 - part) * 0.05)));
    return `#${rgb.map((part) => part.toString(16).padStart(2, '0')).join('')}`;
}

// For every page, as "site".
function site() {
    const { group_name, accent } = settings.current();
    return { name: group_name, accent: readable(accent), logo: pictures.has('logo') ? addressOf('logo') : null, ownIcon: pictures.has('icon'), icon: addressOf('icon'), discord: Boolean(source()), features: states(), source: settings.current().source_url || homepage };
}
// The title of a page in the browser. Many events already have the group's name in theirs.
function siteTitle(title) {
    const { group_name } = settings.current();
    if (!title) return group_name;
    return title.toLowerCase().includes(group_name.toLowerCase()) ? title : `${title} - ${group_name}`;
}
const signPath = () => SIGNS[settings.current().sign].path;
const sendBanner = (req, res) => res.type('svg').set('Cache-Control', 'public, max-age=3600').send(BANNER.replace('SIGN', signPath()));

module.exports = { KINDS, MAX_PICTURE, loadPictures, pictureOf, savePicture, removePicture, sendPicture, addressOf, readable, site, siteTitle, signPath, sendBanner };
