// Suggestions for the Announcements page: cards that are already filled in, so people only need to look them over.
const { Op } = require('sequelize');
const db = require('../routes/database');
const { siteURL } = require('./util');
const { isOn } = require('./features');
const settings = require('./settings');
const { plain } = require('./discord');
const { unitPriceCents, formatCents } = require('./pricing');
const { listTournaments, outcome } = require('./tournaments');

const GREEN = '#198754', BLUE = '#0d6efd', GOLD = '#ffc107', RED = '#dc3545', PURPLE = '#6f42c1';
const HOUR = 3600000, DAY = 24 * HOUR;

// A moment in Discord's own format. Everyone sees it in their own time zone. F is the full date, R is "in 3 days".
const at = (date, style = 'F') => `<t:${Math.floor(date / 1000)}:${style}>`;
const field = (name, value, inline = true) => ({ name, value, inline });
const short = (text, most) => (text.length > most ? `${text.slice(0, most).trimEnd()}…` : text);
const count = (number, one, many = `${one}s`) => `${number} ${number === 1 ? one : many}`;

// An article from the News Manager as text.
function textOf(html) {
    const signs = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—', hellip: '…' };
    return String(html || '')
        .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
        .replace(/<br\s*\/?>|<\/(p|div|h\d|li|tr)>/gi, '\n').replace(/<li[^>]*>/gi, '- ').replace(/<[^>]*>/g, '')
        .replace(/&#(\d+);/g, (all, code) => (code < 0x110000 ? String.fromCodePoint(code) : ''))
        .replace(/&(\w+);/g, (all, name) => signs[name] ?? all)
        .replace(/[ \t\u00a0]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

async function eventIdeas(event, site, now) {
    const { id, name, date_start, date_stop } = event;
    if (!date_start || !date_stop) return [];
    const place = [event.address1, event.address2, [event.city, event.state].filter(Boolean).join(', ')].filter(Boolean).join('\n');
    if (date_stop < now) {
        return [{
            id: `thanks-${id}`, name: 'Thank everyone for coming', hint: `${name} is over`,
            card: { color: PURPLE, title: `💜 Thank you for coming to ${plain(name)}!`, description: 'You made it a great one. Thanks to everyone who played, helped set up, and helped clean up.\n\nDid you take any pictures? We would love to see them.', buttons: [{ label: 'Share Your Pictures', url: `${site}/gallery` }] },
        }];
    }
    if (date_start <= now) return [];
    const days = Math.ceil((date_start - now) / DAY);
    return [{
        id: `countdown-${id}-${days > 45 ? 'far' : days > 21 ? 'month' : days > 10 ? 'weeks' : days > 3 ? 'week' : 'days'}`, // so it is suggested again when it gets closer
        name: 'Count down to the event', hint: `${count(days, 'day')} to go`,
        card: {
            color: settings.current().accent, title: `🎮 ${count(days, 'day')} until ${plain(name)}!`,
            description: 'Dust off your PC, pick your games and tell your friends. **Who is coming?**',
            fields: [field('🕒 Starts', `${at(date_start)}\n${at(date_start, 'R')}`), field('🏁 Ends', at(date_stop)), ...place ? [field('📍 Where', plain(place), false)] : []],
            buttons: [...isOn('store') ? [{ label: 'Get Your Ticket', url: `${site}/store` }] : [], { label: 'See the Schedule', url: `${site}/schedule` }],
        },
    }];
}

async function ticketIdeas(event, site, now) {
    if (!isOn('store') || !event.date_stop || event.date_stop < now) return [];
    const items = (await db.StoreItem.findAll({ where: { gathering_id: [0, event.id], visible: true, is_seat: true } })).filter((item) => item.sale_end > now);
    const open = items.filter((item) => item.sale_start < now && item.quantity_left > 0);
    if (!open.length) {
        const [first] = items.filter((item) => item.sale_start > now).sort((a, b) => a.sale_start - b.sale_start);
        if (!first) return [];
        return [{
            id: `tickets-soon-${event.id}`, name: 'Tickets go on sale soon', hint: event.name,
            card: { color: BLUE, title: '⏰ Tickets go on sale soon!', description: `Tickets for **${plain(event.name)}** go on sale ${at(first.sale_start)}. That is ${at(first.sale_start, 'R')}, so set a reminder!`, buttons: [{ label: 'Open the Store', url: `${site}/store` }] },
        }];
    }
    const pricing = await db.StoreItemPricing.findAll({ where: { item_id: open.map((item) => item.id) } });
    const cents = Math.min(...open.map((item) => unitPriceCents(item, pricing, 1)));
    const left = open.reduce((sum, item) => sum + item.quantity_left, 0);
    const last = new Date(Math.max(...open.map((item) => item.sale_end)));
    // Prices for a single ticket that will go up.
    const [early] = pricing.filter((tier) => tier.item_count <= 1 && tier.price_until > now && Math.round(tier.price * 100) === cents).sort((a, b) => a.price_until - b.price_until);
    const ideas = [{
        id: `tickets-${event.id}`, name: 'Tickets are on sale', hint: `${left} left`,
        card: {
            color: GREEN, title: `🎟️ Tickets for ${plain(event.name)} are on sale!`, description: 'Grab yours, pick your seat, and sit with your friends.',
            fields: [field('💰 From', `$${formatCents(cents)}`), field('🪑 Left', String(left)), field('⏳ On sale until', `${at(last)}\n${at(last, 'R')}`)],
            buttons: [{ label: 'Get Your Ticket', url: `${site}/store` }, { label: 'See the Seats', url: `${site}/seating` }],
        },
    }];
    if (early) ideas.push({
        id: `early-${event.id}-${+early.price_until}`, name: 'The lower price ends soon', hint: 'Tickets',
        card: { color: RED, title: `🔥 Tickets are $${formatCents(cents)}, but not for long!`, description: `The lower price for **${plain(event.name)}** ends ${at(early.price_until, 'R')}, on ${at(early.price_until)}.`, buttons: [{ label: 'Get Your Ticket', url: `${site}/store` }] },
    });
    return ideas;
}

async function tournamentIdeas(event, site) {
    if (!isOn('tournaments')) return [];
    const ideas = [];
    for (const about of await listTournaments({ gathering_id: event.id, visible: true })) {
        if (about.run?.approved === false) continue;
        const tournament = await db.Tournament.findByPk(about.id);
        const teams = await db.TournamentTeam.findAll({ where: { tournament_id: about.id } });
        const { scoring, podium } = await outcome(tournament, teams);
        const name = plain(about.name);
        const page = `${site}/tournaments/${about.id}`;
        const sponsor = about.sponsor ? [field('🤝 Sponsored by', plain(about.sponsor.company), false)] : [];
        const unofficial = about.unofficial ? { footer: `Not an official tournament. It is run by ${about.run.name}.` } : {};
        if (about.finished) {
            const lines = podium.map(({ team, place }) => `${['🥇', '🥈', '🥉'][place - 1]} **${plain(teams.find((row) => row.id === team)?.name)}**`);
            ideas.push({
                id: `winner-${about.id}`, name: `Winner of ${about.name}`, hint: about.winner, date: about.date_start,
                card: { color: GOLD, title: `🏆 ${name}: we have a winner!`, url: page, description: `${short(lines.join('\n'), 3000)}\n\nCongratulations, and thanks to everyone who played!`, fields: sponsor, buttons: [{ label: 'See the Results', url: page }], ...unofficial },
            });
        } else if (scoring?.phase === 'voting' && about.started) {
            const who = { ticket: 'Each ticket is one vote.', holder: 'Everyone with a ticket has one vote.', anyone: "Everyone can vote, even without a ticket. Tell your friends! You only need a Steam account." }[scoring.voters];
            ideas.push({
                id: `vote-${about.id}`, name: `Vote in ${about.name}`, hint: 'Voting now', date: scoring.vote_stop,
                card: { color: PURPLE, title: `🗳️ Vote now: ${name}`, url: page, description: `The entries are in, and they need your vote. ${who}`, fields: [field('⏳ Voting closes', `${at(scoring.vote_stop)}\n${at(scoring.vote_stop, 'R')}`), ...sponsor], buttons: [{ label: 'See the Entries and Vote', url: page }], ...unofficial },
            });
        } else if (about.open) {
            const spots = about.max_teams ? about.max_teams - about.teams : null;
            if (spots !== null && spots <= 0) continue;
            const what = about.solo ? 'player' : 'team';
            ideas.push({
                id: `signup-${about.id}`, name: `Sign up for ${about.name}`, hint: `${count(about.teams, what)} so far`, date: about.date_start,
                card: {
                    color: BLUE, title: `⚔️ ${name}: ${about.started ? 'there is still time to join!' : 'sign-ups are open!'}`, url: page,
                    description: about.solo ? 'Think you can win this? Put your name down.' : `Get your team together, or join one that is looking for players. It takes ${about.team_size} per team.`,
                    fields: [
                        ...about.game ? [field('🎮 Game', plain(about.game))] : [], field('📋 Format', about.kind),
                        field(about.solo ? '👤 Players' : '👥 Teams', `${about.teams}${spots === null ? ' so far' : ` of ${about.max_teams}`}`),
                        field('🕒 Starts', `${at(about.date_start)}\n${at(about.date_start, 'R')}`, false), ...sponsor,
                    ],
                    buttons: [{ label: 'Sign Up', url: page }], ...unofficial,
                },
            });
        }
    }
    return ideas;
}

async function scheduleIdeas(event, site, now) {
    const items = await db.ScheduleItem.findAll({ where: { gathering_id: event.id, visible: true, approved: true, date_start: { [Op.gt]: now } }, order: [['date_start', 'ASC'], ['id', 'ASC']] });
    if (!items.length) return [];
    const until = Math.max(+items[0].date_start, +now) + 16 * HOUR;
    const next = items.filter((item) => item.date_start <= until).slice(0, 12);
    const where = (item) => (item.location ? `, ${plain(item.location)}` : '');
    const ideas = items.filter((item) => item.date_start - now < 3 * HOUR).slice(0, 3).map((item) => ({
        id: `item-${item.id}`, name: `Starting soon: ${item.title}`, hint: 'From the schedule', date: item.date_start,
        card: { color: settings.current().accent, title: `📣 Starting soon: ${plain(item.title)}`.slice(0, 256), description: short(item.description || 'Come and join us!', 1500), fields: [field('🕒 When', `${at(item.date_start, 't')}, ${at(item.date_start, 'R')}`), ...item.location ? [field('📍 Where', plain(item.location))] : []], buttons: [{ label: 'See the Schedule', url: `${site}/schedule` }] },
    }));
    ideas.push({
        id: `schedule-${event.id}-${next[0].date_start.toISOString().slice(0, 10)}`, name: 'What is coming up', hint: `${count(next.length, 'item')} from the schedule`,
        card: { color: settings.current().accent, title: `📅 Coming up at ${plain(event.name)}`, description: next.map((item) => `**${at(item.date_start, 'f')}** ${plain(short(item.title, 100))}${short(where(item), 100)}`).join('\n'), buttons: [{ label: 'See the Whole Schedule', url: `${site}/schedule` }] },
    });
    return ideas;
}

async function newsIdeas(event, site, now) {
    const article = await db.GatheringNews.findOne({
        where: { gathering_id: event.id, visible: true, [Op.and]: [{ date_start: { [Op.or]: [null, { [Op.lte]: now }] } }, { date_stop: { [Op.or]: [null, { [Op.gte]: now }] } }] },
        order: [['id', 'DESC']],
    });
    if (!article?.title) return [];
    return [{ id: `news-${article.id}`, name: `News: ${article.title}`, hint: 'From the home page', card: { color: settings.current().accent, title: `📰 ${plain(article.title)}`.slice(0, 256), description: short(textOf(article.article), 700), buttons: [{ label: 'Read It on Our Site', url: site }] } }];
}

async function galleryIdeas(event, site, now) {
    if (!event.date_start || event.date_start > now) return [];
    const pictures = await db.GalleryPhoto.count({ where: { gathering_id: event.id, approved: true } });
    return [{ id: `gallery-${event.id}`, name: 'Ask for pictures', hint: pictures ? `${count(pictures, 'picture')} in the gallery` : 'The gallery is still empty', card: { color: PURPLE, title: '📸 Show us your pictures!', description: `Your setup, your team, your victory dance: we want to see it all.${pictures ? ` There ${pictures === 1 ? 'is' : 'are'} already **${count(pictures, 'picture')}** in the gallery.` : ' Be the first one in the gallery!'}`, buttons: [{ label: 'Open the Gallery', url: `${site}/gallery` }] } }];
}

// For things the site doesn't know about. The parts in capitals are for whoever sends it to fill in.
const templates = (site) => [
    { name: 'Doors are open', card: { color: GREEN, title: '🚪 Doors are open!', description: 'Come in, check in at the desk, and find your seat.\n\n- Have your ticket ready\n- Plug in, then say hi to your neighbors\n- Questions? Look for the staff', buttons: [{ label: 'Find Your Seat', url: `${site}/seating` }] } },
    { name: 'Food is here', card: { color: settings.current().accent, title: '🍕 Food is here!', description: 'Come and get it while it is hot. You can find it at **PLACE**.\n\nPlease keep food away from the network gear.' } },
    { name: 'Prize drawing', card: { color: GOLD, title: '🎁 Prize drawing at the stage!', description: 'Meet us at the stage at **TIME**. You have to be there to win!' } },
    { name: 'Network or server trouble', card: { color: RED, title: '🛠️ We know about the problem', description: '**WHAT** is not working right now. We are on it, and will post here when it is fixed.\n\nNo need to restart your PC.' } },
    { name: 'It works again', card: { color: GREEN, title: '✅ Fixed!', description: '**WHAT** works again. Thanks for your patience. If you still have trouble, find someone from the staff.' } },
    { name: 'We need helpers', card: { color: BLUE, title: '🙋 Can you lend a hand?', description: 'We are looking for a few people to help with **WHAT**, at **TIME**. No experience needed.\n\nReply here or find someone from the staff.' } },
    { name: 'What to bring', card: { color: BLUE, title: '🎒 What to bring', description: '- Your PC, monitor, keyboard and mouse\n- A headset\n- All power cables, and a power strip\n- A long network cable\n- Your games, installed and up to date' } },
    { name: 'Thank our sponsors', feature: 'sponsors', card: { color: GOLD, title: '🤝 Thank you to our sponsors!', description: 'We could not do this without them. Take a look at who they are.', buttons: [{ label: 'Meet Our Sponsors', url: `${site}/sponsors` }] } },
].map(({ feature, ...idea }, index) => ({ id: `template-${index}`, feature, ...idea })).filter(({ feature }) => !feature || isOn(feature));

// Suggestions for this event: "now" are about what is on the site, and "templates" about anything else.
async function findIdeas(gathering_id, now = new Date()) {
    const event = await db.Gathering.findByPk(gathering_id);
    const site = siteURL({});
    const found = [];
    for (const find of event?.visible ? [eventIdeas, ticketIdeas, scheduleIdeas, tournamentIdeas, newsIdeas, galleryIdeas] : []) {
        // One that fails must not take the whole page down.
        try { found.push(...await find(event, site, now)); } catch (error) { console.error('Could not make a suggestion for an announcement:', error); }
    }
    for (const { card } of found) card.title = card.title.slice(0, 256);
    return { now: found, templates: templates(site) };
}

module.exports = { findIdeas, textOf };
