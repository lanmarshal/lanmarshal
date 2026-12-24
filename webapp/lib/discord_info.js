// The card that /info shows in Discord.
const db = require('../routes/database');
const { siteURL } = require('./util');
const { plain } = require('./discord');
const { isOn } = require('./features');
const { SCORED } = require('./bracket');
const { listTournaments } = require('./tournaments');

const BLUE = 0x0d6efd, GREEN = 0x198754, GOLD = 0xffc107;
const MAX_RULES = 1000; // /rules shows more

const pick = (list) => list[Math.floor(Math.random() * list.length)];
const ORACLES = ['The crystal ball says', 'The snack table whispers', 'A rubber duck told us', 'The tea leaves spell', 'Our lag-free prediction'];

// How much caffeine the players logged at this event, and who had the most. The caffeine log is public on the site too.
async function fuel(tournament) {
    if (!isOn('caffeine')) return null;
    const players = await db.TournamentPlayer.findAll({ where: { tournament_id: tournament.id } });
    const totals = new Map();
    for (const { user_id, mg } of await db.CaffeineEntry.findAll({ where: { gathering_id: tournament.gathering_id, user_id: players.map((player) => player.user_id) } })) {
        totals.set(user_id, (totals.get(user_id) || 0) + mg);
    }
    const [first] = [...totals].sort((a, b) => b[1] - a[1]);
    if (!first) return null;
    const total = [...totals.values()].reduce((sum, mg) => sum + mg, 0);
    const name = (await db.User.findByPk(first[0]))?.name || 'Unknown';
    return `The players are running on **${total.toLocaleString('en-US')} mg** of caffeine. Most wired: **${plain(name)}** with ${first[1].toLocaleString('en-US')} mg`;
}

async function infoCard(tournament) {
    const [about] = await listTournaments({ id: tournament.id });
    const url = `${siteURL({})}/tournaments/${tournament.id}`;
    const teams = await db.TournamentTeam.findAll({ where: { tournament_id: tournament.id, disabled: false } });
    const playing = tournament.started && !SCORED.includes(tournament.kind) ? teams.filter((team) => team.seed !== null) : teams;
    const time = Math.floor(tournament.date_start / 1000);
    const rules = tournament.description || 'There are no rules yet.';
    const field = (name, value, inline = true) => ({ name, value, inline });

    const fields = [
        field('🕒 Starts', `<t:${time}:F>\n<t:${time}:R>`), // everyone sees this in their own time zone
        field('📋 Status', about.status),
        field('⚔️ Format', about.kind),
        field(about.solo ? '👤 Players' : '👥 Teams', `${about.teams}${about.max_teams ? ` of ${about.max_teams}` : ''} signed up${about.solo ? '' : `\n${about.team_size} players each`}`),
    ];
    if (about.run) fields.push(field('🙋 Run by', `${plain(about.run.name)}${about.unofficial ? '\nNot an official tournament' : ''}`));
    if (about.sponsor) fields.push(field('🤝 Sponsored by', plain(about.sponsor.company)));
    if (about.finished) fields.push(field('🏆 Winner', plain(about.winner), false));
    const caffeine = await fuel(tournament);
    if (caffeine) fields.push(field('⚡ Fuel gauge', caffeine, false));
    if (!about.finished && playing.length > 1) fields.push(field('🔮 Prediction', `${pick(ORACLES)}: **${plain(pick(playing).name)}** wins it all. Ask again for a second opinion.`, false));

    return {
        title: plain(tournament.name).slice(0, 256),
        url,
        color: about.finished ? GOLD : about.open ? GREEN : BLUE,
        ...tournament.game && { author: { name: tournament.game.slice(0, 256) } },
        description: `**Rules**\n${rules.length > MAX_RULES ? `${rules.slice(0, MAX_RULES).trimEnd()}…\n[Read the rest](${url})` : rules}`,
        fields,
    };
}

// What /info says outside a tournament's channel: what the bot can do, and where.
async function helpCard() {
    const site = siteURL({});
    const rooms = await db.DiscordRoom.findAll({ where: { kind: 'text', close_at: null }, order: [['id', 'DESC']] });
    const tournaments = await db.Tournament.findAll({ where: { id: rooms.map((room) => room.tournament_id), visible: true } });
    const channels = rooms.filter((room) => tournaments.some((tournament) => tournament.id === room.tournament_id)).slice(0, 10).map((room) => `<#${room.channel_id}>`);
    return {
        title: 'Hi, I run the tournament channels!',
        url: `${site}/tournaments`,
        color: BLUE,
        description: 'Each tournament can have its own channel here. Type `/info` in one of those to see its start time, format, sign-ups and rules.',
        fields: [
            { name: '📍 Tournament channels', value: channels.join('\n') || `There are none right now. All tournaments are on [our site](${site}/tournaments).` },
            { name: "💬 In a tournament's channel", value: '`/info` shows a card about the tournament\n`/rules` shows its rules, only to you\n`/invite` asks someone to join your team, if you are its captain\nThe buttons under the list of teams let you create, join or leave a team, or tell captains you are looking for one' },
            { name: '🔗 Link your account first', value: `To join teams here, log in on [your profile page](${site}/profile#discord) with Steam and click **Link Discord**. You don't need a ticket for that.` },
            { name: '🔊 When you play', value: "Your match gets voice channels. I can move you there if you allow it on your profile page and are already in a voice channel. Otherwise I'll send you a message when the tournament starts." },
        ],
    };
}

module.exports = { infoCard, helpCard };
