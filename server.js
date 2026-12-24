const { initial } = require('./webapp/lib/env'); // first, because it reads .env
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const fileUpload = require('express-fileupload');
const session = require('express-session');
const SQLiteStore = require('connect-sqlite3')(session);
const expressHandlebars = require('express-handlebars');
const { Op } = require('sequelize');
const db = require('./webapp/routes/database');
const { buildHeaderMenu } = require('./webapp/routes/partials/header_menu');
const { currentLinks } = require('./webapp/lib/fun_links');
const { buildFooter } = require('./webapp/routes/partials/footer');
const discordGallery = require('./webapp/lib/discord_gallery');
const discordRooms = require('./webapp/lib/discord_rooms');
const announcementTimer = require('./webapp/lib/announcement_timer');
const backups = require('./webapp/lib/backups');
const { canLink } = require('./webapp/lib/discord');
const { widget, inviteURL, source: discordSource } = require('./webapp/lib/discord_widget');
const { createGuard } = require('./webapp/lib/guard');
const { unitPriceCents, formatCents } = require('./webapp/lib/pricing');
const { currentWaiver, sendWaiver } = require('./webapp/lib/waiver_files');
const { currentPolicy, mustAgree } = require('./webapp/lib/policy');
const { pastTournaments } = require('./webapp/lib/tournaments');
const { redoDeletions } = require('./webapp/lib/delete_data');
const settings = require('./webapp/lib/settings');
const { moveFromEnv } = require('./webapp/lib/sales_webhooks');
const identity = require('./webapp/lib/identity');
// Code that is only for one group, in webapp/own. It has "start" and "files", and LAN Marshal itself comes without it.
const own = fs.existsSync(path.join(__dirname, 'webapp/own')) ? require('./webapp/own') : null;
const features = require('./webapp/lib/features');
const setup = require('./webapp/lib/setup');
const cleanup = require('./webapp/lib/cleanup');
const { setupServer } = require('./webapp/routes/admin/settings');

const server = express();

let sessionSecret = process.env.SESSION_SECRET;
if (!sessionSecret) {
    sessionSecret = randomBytes(32).toString('hex');
    console.warn('SESSION_SECRET is not set in .env, so everyone will be logged out whenever the server restarts.');
}

// How many proxies are in front of the site. It decides which address in X-Forwarded-For is the visitor's.
server.set('trust proxy', Number(process.env.TRUSTED_PROXIES) || 1);
server.set('query parser', 'extended'); // DataTables sends nested values such as search[value]

// Files from npm packages that the pages use.
const packageFiles = {
    '/jquery': 'jquery/dist',
    '/jquery-ui': 'jquery-ui/dist',
    '/bootstrap': 'bootstrap/dist',
    '/fontawesome': '@fortawesome/fontawesome-free',
    '/jquery-datatables': 'datatables/media',
    '/jodit': 'jodit',
    '/saira': '@fontsource-variable/saira', // the letters on the big screen
};
// Before the other files, because one that was uploaded goes before the one in there.
server.get('/waiver.pdf', async (req, res) => sendWaiver(res, await currentWaiver()));
server.get('/images/logo.png', identity.sendPicture('logo'));
server.get(['/images/icon.png', '/favicon.ico'], identity.sendPicture('icon'));
server.get('/images/default_banner.svg', identity.sendBanner);
if (own) server.use(own.files);
server.use(express.static(path.join(__dirname, 'webapp/static')));
for (const [url, folder] of Object.entries(packageFiles)) {
    server.use(url, express.static(path.join(__dirname, 'node_modules', folder)));
}

server.use(backups.gate); // nobody can use the site while a backup is being restored
server.use(session({
    secret: sessionSecret,
    resave: true,
    saveUninitialized: true,
    cookie: { secure: false },
    store: new SQLiteStore({
        ttl: 1234,
        prefix: 'sess:',
        cleanupInterval: 300000,
    }),
}));
server.use(createGuard()); // before anything reads uploads or the database
server.use(cookieParser());
server.use(fileUpload({
    limits: { fileSize: 50 * 1024 * 1024 },
    useTempFiles: true,
    tempFileDir: os.tmpdir(),
}));
server.use(express.urlencoded({ extended: true }));
server.use(express.json());

server.engine('handlebars', expressHandlebars.engine({
    helpers: {
        equal(left, right, options) {
            return left == right ? options.fn(this) : options.inverse(this);
        },
        not: (value) => !value,
        siteTitle: (title) => identity.siteTitle(title),
        concat: (...parts) => parts.slice(0, -1).join(''), // the last one is Handlebars' own options
        // An exact moment, for the pickers and <time> elements that datetime.js fills in.
        isoDate(value) {
            return value ? new Date(value).toISOString() : '';
        },
    },
}));
server.set('view engine', 'handlebars');
server.set('views', path.join(__dirname, 'webapp/views'));

server.use((req, res, next) => {
    res.locals.site = identity.site();
    next();
});
server.use(setupServer);

// Someone who was deleted is logged out everywhere.
server.use(async (req, res, next) => {
    const { siteUID } = req.session;
    if (!siteUID || !await db.DeletedUser.count({ where: { user_id: siteUID } })) return next();
    await new Promise((resolve, reject) => { req.session.regenerate((error) => (error ? reject(error) : resolve())); });
    if (req.path.startsWith('/api/')) return res.status(401).send({ error: 'This account was deleted' });
    res.redirect('/');
});

// Every page needs to know which gathering it is showing, and what the visitor may do.
server.use(async (req, res, next) => {
    // Checked on every page, so a ban also works for someone who is logged in. After this they are a visitor like any other.
    const ban = await db.findBan(req.session.siteUID);
    if (ban) {
        await new Promise((resolve, reject) => { req.session.regenerate((error) => (error ? reject(error) : resolve())); });
        if (req.path.startsWith('/api/')) return res.status(403).send({ error: 'Your account is banned from this site' });
        await db.refreshSession(req);
        return showBan(req, res, ban);
    }
    const gatheringID = await db.refreshSession(req);
    if (!gatheringID && !req.path.startsWith('/auth/')) {
        // Every event is hidden. Logging in still works, so a super admin can get back in.
        return res.render('no_event', { ...pageData(req, res), page_title: 'No Event' });
    }
    if (req.session.isSuperAdmin) {
        const live = await db.findLiveGathering();
        if (live?.id !== gatheringID) res.locals.preview = { name: req.session.gatheringName, live: live?.name };
        res.locals.dataWaiting = await db.DeletionRequest.count({ where: { state: 'waiting' } }) + await db.CleanupNotice.count({ where: { seen: false } });
    }
    // For the menu. Without any tournaments, people who could suggest one still see a link for that.
    const { siteUID, isStaff, isAdmin, gatheringStop } = req.session;
    const tournaments = features.isOn('tournaments');
    const over = Boolean(gatheringStop && new Date(gatheringStop) < new Date());
    res.locals.hasTournaments = tournaments && await db.Tournament.count({ where: { gathering_id: gatheringID, visible: true } }) > 0;
    res.locals.suggestTournament = Boolean(tournaments && !res.locals.hasTournaments && siteUID && !isStaff
        && !over && await db.hasTicket(req.session));
    res.locals.hasPastTournaments = tournaments && !res.locals.hasTournaments && await db.Tournament.count({ where: (await pastTournaments(gatheringID)).where }) > 0;
    // Refunds can still be needed once the store is off.
    if (isAdmin && !features.isOn('store')) res.locals.hasSales = await db.StoreOrder.count({ where: { gathering_id: gatheringID, paid: true, payment_type: ['paypal', 'door'] } }) > 0;
    // For the link at the bottom, and the reminder for people who have a ticket but didn't agree yet.
    res.locals.hasPolicy = Boolean(await currentPolicy(gatheringID));
    res.locals.hasWaiver = Boolean(await currentWaiver());
    res.locals.mustAgree = res.locals.hasPolicy && !over && req.path !== '/policy' && await mustAgree(req.session) && await db.hasTicket(req.session);
    res.locals.showGames = Boolean(isStaff || await db.hasTicket(req.session));
    res.locals.funLinks = await currentLinks(gatheringID);
    // Shown in the menu, so staff notice new pictures and suggestions.
    if (req.session.isStaff) {
        res.locals.photosWaiting = await db.GalleryPhoto.count({ where: { approved: false, approved_by: null } });
        res.locals.scheduleWaiting = await db.ScheduleItem.count({ where: { approved: false, gathering_id: gatheringID } });
        // Suggested tournaments, and for admins also the ones staff want to make official.
        const community = { gathering_id: gatheringID };
        // Also the screenshots of scores to check.
        const running = (await db.Tournament.findAll({ attributes: ['id'], where: { gathering_id: gatheringID, kind: ['remote', 'contest'], started: true } })).map((row) => row.id);
        res.locals.tournamentsWaiting = !tournaments ? 0 : await db.TournamentTry.count({ where: { tournament_id: running, status: 'waiting' } })
            + await db.CommunityTournament.count({ where: { ...community, approved: false } })
            + (isAdmin ? await db.CommunityTournament.count({ where: { ...community, official: false, asked_by: { [Op.ne]: null } } }) : 0);
        res.locals.hasTournaments ||= res.locals.tournamentsWaiting > 0;
        res.locals.funWaiting = res.locals.photosWaiting + res.locals.scheduleWaiting + res.locals.tournamentsWaiting;
    }
    next();
});

function showBan(req, res, ban) {
    res.status(403).render('banned', { ...pageData(req, res), page_title: 'Banned', reason: ban.reason, contact: settings.current().contact_email });
}

function pageData(req, res) {
    return {
        layout: 'main',
        page_title: req.session.gatheringName,
        gatheringName: req.session.gatheringName,
        user_dropdown: buildHeaderMenu(req, res),
        footer: buildFooter(req, res),
        steamID: req.session.steamID,
        steamHandle: req.session.steamHandle,
        steamAvatar: req.session.steamAvatar,
        cartID: req.session.orderID,
        cartCount: req.session.orderCount,
    };
}

// What the home page says about tickets: the lowest price for one, when they go on sale, or that they are sold out.
async function ticketSales(gatheringID) {
    if (!features.isOn('store')) return {};
    const now = new Date();
    const items = (await db.StoreItem.findAll({ where: { gathering_id: [0, gatheringID], visible: true, is_seat: true } }))
        .filter((item) => item.sale_end > now);
    const onSale = items.filter((item) => item.sale_start < now);
    const available = onSale.filter((item) => item.quantity_left > 0);
    if (available.length) {
        const pricing = await db.StoreItemPricing.findAll({ where: { item_id: available.map((item) => item.id) } });
        const cents = Math.min(...available.map((item) => unitPriceCents(item, pricing, 1)));
        return { ticketPrice: `$${cents % 100 ? formatCents(cents) : cents / 100}` };
    }
    if (onSale.length) return { soldOut: true };
    const starts = items.map((item) => item.sale_start).filter(Boolean).sort((a, b) => a - b);
    return { saleStart: starts[0] };
}

server.use(features.closeOthers);

server.get('/', async (req, res) => {
    // Articles with no start or stop date are always shown.
    const now = new Date();
    const news = await db.GatheringNews.findAll({
        where: {
            visible: true,
            gathering_id: req.session.gatheringID,
            [Op.and]: [
                { date_start: { [Op.or]: [null, { [Op.lte]: now }] } },
                { date_stop: { [Op.or]: [null, { [Op.gte]: now }] } },
            ],
        },
        order: [['id', 'ASC']],
    });

    const { gatheringAddress1, gatheringAddress2, gatheringCity, gatheringState, gatheringZip } = req.session;
    res.render('home', {
        ...pageData(req, res),
        newsItemsOnDisplay: news.map((article) => article.toJSON()),
        place: [gatheringAddress1, gatheringAddress2, [[gatheringCity, gatheringState].filter(Boolean).join(', '), gatheringZip].filter(Boolean).join(' ')].filter(Boolean),
        ...await ticketSales(req.session.gatheringID),
        gatheringStart: req.session.gatheringStart,
        gatheringStop: req.session.gatheringStop,
        hasSchedule: await db.ScheduleItem.count({ where: { gathering_id: req.session.gatheringID, visible: true, approved: true } }) > 0
            || (features.isOn('tournaments') && await db.Tournament.count({ where: { gathering_id: req.session.gatheringID, visible: true } }) > 0),
    });
});

server.get(['/join_us', '/discord'], (req, res, next) => (discordSource() ? next() : res.redirect('/')));
server.get('/join_us', async (req, res) => {
    const { siteUID } = req.session;
    res.render('join_us', {
        ...pageData(req, res),
        contact_channel: settings.current().contact_channel,
        canLink: canLink() && discordRooms.available(),
        linked: siteUID && await db.DiscordLink.count({ where: { user_id: siteUID } }) > 0,
    });
});

// Always goes to an invite that works. They only last a day, so they can't be in the page.
server.get('/discord', async (req, res) => {
    res.set('Cache-Control', 'no-store').redirect(await inviteURL());
});

// Who is online there, for the page.
server.get('/api/discord', async (req, res) => {
    const { invite, ...answer } = await widget() || {};
    res.send(answer);
});

server.get('/directions', (req, res) => {
    const { gatheringAddress1, gatheringAddress2, gatheringCity, gatheringState, gatheringZip } = req.session;
    const address = [gatheringAddress1, gatheringAddress2, gatheringCity, gatheringState, gatheringZip].filter(Boolean).join(' ');
    res.redirect(`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}`);
});

server.use(require('./webapp/routes/auth/steam'));
server.use(require('./webapp/routes/auth/discord'));
server.use(require('./webapp/routes/profile/profile'));
server.use(require('./webapp/routes/profile/computers'));
server.use(require('./webapp/routes/profile/my_data'));
server.use(require('./webapp/routes/seating/seating'));
server.use(require('./webapp/routes/store/store'));
server.use(require('./webapp/routes/games/games'));
server.use(require('./webapp/routes/policy/policy'));
server.use(require('./webapp/routes/gallery/gallery'));
server.use(require('./webapp/routes/schedule/schedule'));
server.use(require('./webapp/routes/screen/screen'));
server.use(require('./webapp/routes/caffeine/caffeine'));
server.use(require('./webapp/routes/tournaments/tournaments'));
server.use(require('./webapp/routes/admin/links'));
server.use(require('./webapp/routes/admin/announce'));
server.use(require('./webapp/routes/admin/users'));
server.use(require('./webapp/routes/admin/gathering'));
server.use(require('./webapp/routes/admin/waiver'));
server.use(require('./webapp/routes/admin/backup'));
server.use(require('./webapp/routes/admin/settings'));
server.use(require('./webapp/routes/admin/store'));
server.use(require('./webapp/routes/admin/checkin'));
server.use(require('./webapp/routes/admin/sponsors'));
server.use(require('./webapp/routes/admin/news'));
server.use(require('./webapp/routes/admin/sales'));

// Starts this program again in the same process, so it also works when nothing else would start it. It then reads .env again.
async function restart() {
    await db.sequelize.close();
    try {
        process.execve(process.execPath, [process.execPath, ...process.execArgv, ...process.argv.slice(1)], initial);
    } catch (error) {
        console.error('Could not restart by itself:', error);
    }
    process.exit(75); // Docker or systemd starts it again
}

async function start() {
    await db.ready;
    await redoDeletions().catch((error) => console.error('Could not delete people again who were in a backup:', error));
    await settings.load();
    await identity.loadPictures();
    await own?.start();
    await moveFromEnv();
    await setup.prepare();
    const host = process.env.WEBSERVER_HOST;
    const port = process.env.WEBSERVER_PORT;
    server.listen(port, (error) => {
        if (error) throw error;
        console.log(`Web Server is running on http://${host}:${port}`);
        cleanup.start();
        discordGallery.start();
        discordRooms.start();
        backups.start(restart).catch((error) => console.error('Automatic backups are off:', error));
        announcementTimer.start().catch((error) => console.error('Scheduled announcements are off:', error));
    });
}

if (require.main === module) {
    start().catch((error) => {
        console.error(error);
        process.exit(1);
    });
}

module.exports = server;
module.exports.start = start;
