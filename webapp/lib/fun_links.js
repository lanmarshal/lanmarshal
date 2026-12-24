const { Op } = require('sequelize');
const db = require('../routes/database');

const isExternal = (url) => !url.startsWith('/');

// The icons to pick from: the free ones in the Font Awesome version that main.handlebars loads. The page searches the same list.
const icons = new Set(require('../static/js/icons.json').map(([icon]) => icon));
const isIcon = (icon) => icons.has(icon);
const standardIcon = (url) => `fa-solid ${isExternal(url) ? 'fa-arrow-up-right-from-square' : 'fa-link'}`;

// The icons staff picked, by link ID.
async function pickedIcons(links) {
    const rows = await db.FunLinkIcon.findAll({ where: { link_id: links.map((link) => link.id) } });
    return new Map(rows.map((row) => [row.link_id, row.icon]));
}

// The links to show in the "At the LAN" menu right now.
async function currentLinks(gathering_id) {
    const now = new Date();
    const links = await db.FunLink.findAll({
        where: {
            gathering_id,
            visible: true,
            date_start: { [Op.or]: [null, { [Op.lte]: now }] },
            date_stop: { [Op.or]: [null, { [Op.gt]: now }] },
        },
        order: [['id', 'ASC']],
    });
    if (!links.length) return [];
    const picked = await pickedIcons(links);
    return links.map(({ id, name, url }) => ({ name, url, external: isExternal(url), icon: picked.get(id) || standardIcon(url) }));
}

// Reads a web address, or a page on this site such as /directions. Returns null for anything else, such as javascript: links.
function readAddress(value) {
    const text = typeof value === 'string' ? value.trim() : '';
    if (!text || text.length > 1000) return null;
    if (text.startsWith('/')) {
        // Something like //example.com would lead to another site.
        const page = URL.parse(text, 'http://this.site.invalid');
        return page?.host === 'this.site.invalid' && !page.pathname.startsWith('//') ? page.pathname + page.search + page.hash : null;
    }
    // People often leave out the https:// part.
    const address = /^[\w.-]+(:\d+)?([/?#]|$)/.test(text) ? `https://${text}` : text;
    return /^https?:\/\//i.test(address) ? URL.parse(address)?.href ?? null : null;
}

module.exports = { currentLinks, readAddress, isExternal, isIcon, standardIcon, pickedIcons };
