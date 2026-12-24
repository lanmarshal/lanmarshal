// A tournament's section in Discord: a text channel, and voice channels for the matches being played now.
// Nothing here is done while a visitor waits, except opening the section. If Discord has a problem, it is tried again every minute.
const { Op } = require('sequelize');
const db = require('../routes/database');
const { siteURL } = require('./util');
const { bot, hasBot, serverID, settingName, plain } = require('./discord');
const { SCORED } = require('./bracket');
const { outcome } = require('./tournaments');
const { isOn } = require('./features');
const { invited, teamsMessage, rulesMessage, answer, quiet } = require('./discord_signup');
const { infoCard, helpCard } = require('./discord_info');
const warning = require('./discord_warning');
const { connect } = require('./discord_gateway');

const CATEGORY = 4, TEXT = 0, VOICE = 2; // Discord's channel types
const MAX_IN_SECTION = 50;

const problems = new Map(); // tournament ID to what went wrong last
let cannotMove = false; // the bot may not move people. Everything else goes on without it
const available = () => hasBot() && Boolean(serverID());
const isGone = (error) => error.status === 404;

// What to tell staff about a problem.
function explain(error) {
    if (error.status === 401) return 'AUTH_DISCORD_TOKEN is not right';
    if (error.status === 403) return 'The bot is not allowed to do that. It needs Manage Channels, Manage Roles, Move Members, View Channels and Send Messages';
    if (error.status === 404) return `Discord could not find the server or channel. Check ${settingName('DISCORD_SERVER_ID')}, and that nobody deleted the channels by hand`;
    return error.status ? `Discord answered with status ${error.status}` : 'Discord could not be reached';
}

// The voice channels there should be right now: [{ match, team, name, teams }]. "team" is null when it is for everyone in the match.
// A team is in one match at a time. In a round robin, matches that are already "open" go first.
function roomsFor(tournament, teams, { matches, rounds, podium }, open = new Set()) {
    if (!tournament.started || podium.length) return [];
    const nameOf = (id) => teams.find((team) => team.id === id)?.name || 'Team';
    const solo = tournament.team_size === 1; // nobody needs a channel just for themselves
    if (tournament.kind === 'boiloff') {
        const playing = rounds.at(-1).map((entry) => entry.team);
        return solo ? [{ match: 0, team: null, name: tournament.name, teams: playing }] : playing.map((team) => ({ match: 0, team, name: nameOf(team), teams: [team] }));
    }
    const busy = new Set();
    const ready = matches.filter((match) => match.number && !match.scores && match.teams.every(Boolean));
    const rooms = [];
    for (const match of [...ready.filter(({ id }) => open.has(id)), ...ready.filter(({ id }) => !open.has(id))]) {
        if (match.teams.some((team) => busy.has(team))) continue;
        match.teams.forEach((team) => busy.add(team));
        const [one, two] = match.teams;
        if (solo) rooms.push({ match: match.id, number: match.number, team: null, name: `Match ${match.number}: ${nameOf(one)} vs ${nameOf(two)}`, teams: match.teams });
        else for (const team of match.teams) rooms.push({ match: match.id, number: match.number, team, name: `Match ${match.number}: ${nameOf(team)}`, teams: [team] });
    }
    return rooms;
}

const createChannel = (values) => bot('POST', `/guilds/${serverID()}/channels`, values);
async function deleteChannel(row) {
    if (row.kind === 'voice') await putBack(row.channel_id);
    if (row.kind === 'role') return deleteRole(row);
    try {
        // Messages go with their channel.
        if (!['rules', 'signup', 'notice', 'winner', 'lock'].includes(row.kind)) await bot('DELETE', `/channels/${row.channel_id}`);
    } catch (error) {
        if (!isGone(error)) throw error; // someone may have deleted it already
    }
    await row.destroy();
}
const say = (channel, content, users = []) => bot('POST', `/channels/${channel}/messages`, { content: content.slice(0, 2000), allowed_mentions: { users: users.slice(0, 100) } });

// The ID of the voice channel someone is in. Null when they aren't in one, and undefined when Discord won't tell.
async function whereIs(discord_id) {
    try {
        return (await bot('GET', `/guilds/${serverID()}/voice-states/${discord_id}`)).channel_id;
    } catch (error) {
        if (isGone(error)) return null;
        if (error.status === 403) return undefined;
        throw error;
    }
}

// Moves someone to a match's channel, and remembers where they were. Returns whether they are there now.
async function bringPerson(link, channel_id) {
    const { discord_id } = link;
    const from = await whereIs(discord_id);
    if (from === null) return false;
    if (from === channel_id) return true;
    if (!await movePerson(link, channel_id)) return false;
    const before = await db.DiscordMove.findOne({ where: { discord_id } });
    // From one match to the next, they still go back to where they were first.
    if (before && before.channel_id === from) await before.update({ channel_id });
    else {
        await before?.destroy();
        const ours = from && await db.DiscordRoom.count({ where: { channel_id: from } });
        if (from && !ours) await db.DiscordMove.create({ discord_id, channel_id, from_id: from });
    }
    return true;
}

// Before a channel closes, returns the people the bot moved there. Whoever went elsewhere, or no longer allows it, is left alone.
async function putBack(channel_id) {
    for (const move of await db.DiscordMove.findAll({ where: { channel_id } })) {
        const { discord_id, from_id } = move;
        const link = await db.DiscordLink.findOne({ where: { discord_id, may_move: true } });
        if (link && await whereIs(discord_id) === channel_id) await movePerson(link, from_id);
        await move.destroy();
    }
}

// Returns whether they were moved. They have to be in a voice channel already.
async function movePerson(link, channel_id) {
    try {
        await bot('PATCH', `/guilds/${serverID()}/members/${link.discord_id}`, { channel_id });
        cannotMove = false;
        return true;
    } catch (error) {
        if (error.status === 403) cannotMove = true;
        if (error.status === 400 || error.status === 403 || isGone(error)) return false; // not in voice, not allowed, or not on the server
        throw error;
    }
}

// Sends a private message. Returns whether that worked, as not everyone accepts those.
async function tellPerson(link, content) {
    try {
        const { id } = await bot('POST', '/users/@me/channels', { recipient_id: link.discord_id });
        await say(id, content);
        return true;
    } catch (error) {
        if (![400, 403, 404].includes(error.status)) throw error;
        return false;
    }
}

// Sends a private message to someone on the site, if they linked their Discord account.
function tellUser(user_id, content) {
    if (!available()) return;
    inTurn(async () => {
        const link = await db.DiscordLink.findOne({ where: { user_id } });
        if (link) await tellPerson(link, content);
    }).catch((error) => console.error(`Discord: could not send a private message: ${error.message}`));
}

// Where to put another voice channel. A section has room for 50 channels, so a huge tournament gets a second one.
// The server's sections from top to bottom.
async function listSections() {
    const sections = (await bot('GET', `/guilds/${serverID()}/channels`)).filter((channel) => channel.type === CATEGORY);
    return sections.sort((a, b) => a.position - b.position || (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
}

// Moves a section to the "top", the "bottom", or below the section with this ID. Only touches the ones that have to make room.
async function placeSection(id, place) {
    const sections = await listSections();
    const others = sections.filter((section) => section.id !== id);
    let index = place === 'top' ? 0 : others.length;
    if (place !== 'top' && place !== 'bottom') {
        index = others.findIndex((section) => section.id === place) + 1;
        if (!index) throw new Error('that section is gone');
        // Tournaments that are already there stay first, unless it should go below one of those.
        const ours = new Set((await db.DiscordRoom.findAll({ where: { kind: 'section' } })).map((row) => row.channel_id));
        if (!ours.has(place)) while (index < others.length && ours.has(others[index].id)) index++;
    }
    const changes = [];
    let last = index ? others[index - 1].position : -1;
    const own = sections.find((section) => section.id === id);
    for (const section of [own, ...others.slice(index)]) {
        if (section !== own && section.position > last) break; // from here on, everything is in order
        last++;
        if (section.position !== last) changes.push({ id: section.id, position: last });
    }
    if (changes.length) await bot('PATCH', `/guilds/${serverID()}/channels`, changes);
}

const chosenPlace = async () => (await db.DiscordPlace.findOne({ where: { server_id: serverID() } }))?.place || 'bottom';

// For the menu: { sections: [{ id, name }], place }. "place" is what staff chose last time.
async function places() {
    const sections = (await listSections()).map(({ id, name }) => ({ id, name }));
    const place = await chosenPlace();
    return { sections, place: place === 'top' || sections.some((section) => section.id === place) ? place : 'bottom' };
}

async function findSection(tournament, rows) {
    const sections = rows.filter((row) => row.kind === 'section');
    const free = sections.find((section) => rows.filter((row) => row.section_id === section.channel_id).length < MAX_IN_SECTION);
    if (free) return free.channel_id;
    const { id } = await createChannel({ type: CATEGORY, name: `${tournament.name} ${sections.length + 1}`.slice(-100) });
    rows.push(await db.DiscordRoom.create({ tournament_id: tournament.id, kind: 'section', channel_id: id }));
    await placeSection(id, sections.at(-1).channel_id).catch((error) => console.error(`Discord: could not move a section: ${error.message}`));
    return id;
}

// Keeps a pinned message in the text channel up to date: the "rules", the list for "signup", or the "winner". Its "channel_id" is that of the message.
const shown = new Map(); // "tournament:kind" to what the message says
async function updateMessage(tournament, text, rows, kind, message, wanted) {
    const row = rows.find((entry) => entry.kind === kind);
    const key = `${tournament.id}:${kind}`;
    const now = JSON.stringify(message);
    if (row && shown.get(key) === now) return;
    if (row) {
        try {
            await bot('PATCH', `/channels/${text.channel_id}/messages/${row.channel_id}`, message);
            shown.set(key, now);
            return;
        } catch (error) {
            if (!isGone(error)) throw error;
            await row.destroy(); // someone deleted it
        }
    }
    if (!wanted) return;
    const { id } = await bot('POST', `/channels/${text.channel_id}/messages`, message);
    await db.DiscordRoom.create({ tournament_id: tournament.id, kind, channel_id: id });
    shown.set(key, now);
    // Keeps it easy to find. That takes another permission, so it's fine if it doesn't work.
    await bot('PUT', `/channels/${text.channel_id}/messages/pins/${id}`).catch(() => {});
}
async function updateMessages(tournament, text, rows) {
    await updateMessage(tournament, text, rows, 'rules', rulesMessage(tournament), Boolean(tournament.description));
    const teams = await teamsMessage(tournament);
    await updateMessage(tournament, text, rows, 'signup', teams, teams.components.length > 0); // not when there is nothing to sign up for
}

// What people can type in Discord. The answer to /rules is private. The card of /info and an invitation are for everyone in the channel.
const commands = {
    rules: {
        description: 'Show the rules of the tournament this channel is for',
        run(tournament) {
            const { content, flags } = rulesMessage(tournament);
            return quiet(content, { flags });
        },
    },
    info: {
        description: 'Show a card about this tournament, or what the bot can do',
        run: async (tournament) => ({ type: 4, data: { embeds: [await infoCard(tournament)], allowed_mentions: { parse: [] } } }),
    },
    invite: {
        description: 'Invite someone to your team',
        options: [{ type: 6, name: 'player', description: 'Who to invite. They need to have linked their Discord account', required: true }], // 6 is a person
        run: (tournament, interaction) => answer(interaction, tournament),
    },
};
// They are about the tournament whose channel someone is in. Its voice channels have a chat too.
async function runCommand(interaction) {
    const { channel_id, data } = interaction;
    const room = await db.DiscordRoom.findOne({ where: { kind: ['text', 'voice'], channel_id } });
    const tournament = room && await db.Tournament.findByPk(room.tournament_id);
    if (!tournament && data.name === 'info') {
        const help = quiet('');
        return { ...help, data: { ...help.data, embeds: [await helpCard()] } };
    }
    if (!tournament) return quiet(`Use this in the channel of a tournament. Type \`/info\` to see which there are. All tournaments and their rules are on ${siteURL({})}/tournaments`);
    return commands[data.name].run(tournament, interaction);
}

const COMMAND = 2, COMPONENT = 3, FORM = 5; // kinds of interactions

// Someone typed a command, or used a button, a menu or a form in Discord. Discord wants an answer within three seconds.
async function onInteraction(interaction) {
    try {
        const { id, token, type, application_id, guild_id, channel_id, data } = interaction;
        if (guild_id !== serverID()) return; // for another copy of the site
        const reply = async ({ then, tell = [], ...response }) => {
            await bot('POST', `/interactions/${id}/${token}/callback`, response);
            const addPrivately = (message) => bot('POST', `/webhooks/${application_id}/${token}`, message);
            if (then) await addPrivately(then);
            const missed = [];
            for (const { discord_id, content } of tell) {
                if (await tellPerson({ discord_id }, content)) continue;
                missed.push(`<@${discord_id}>`);
                invited.delete(`link:${discord_id}`); // so it can be tried again
            }
            if (missed.length) await addPrivately(quiet(`I couldn't send a private message to ${missed.join(' and ')}, probably because of their Discord settings. Please tell them yourself.`).data);
        };
        const failed = (error) => {
            console.error(`Discord: could not handle a click or command: ${error.message}`);
            return quiet('Something went wrong. Please try again, or use our site.');
        };
        if (!isOn('tournaments') && [COMMAND, COMPONENT, FORM].includes(type)) return await reply(quiet('Tournaments are switched off on our site right now.'));
        if (type === COMMAND && Object.hasOwn(commands, data.name)) return await reply(await runCommand(interaction).catch(failed));
        if (![COMPONENT, FORM].includes(type)) return;
        const text = await db.DiscordRoom.findOne({ where: { kind: 'text', channel_id } });
        if (!text) return;
        const tournament = await db.Tournament.findByPk(text.tournament_id);
        const response = await answer(interaction, tournament).catch(failed);
        await reply(response).finally(() => sync(text.tournament_id));
    } catch (error) {
        console.error(`Discord: could not answer: ${error.message}`);
    }
}

// Adds the commands to the server. Doing that again changes nothing.
async function addCommands() {
    try {
        const { id } = await bot('GET', '/applications/@me');
        for (const [name, { description, options = [] }] of Object.entries(commands)) await bot('POST', `/applications/${id}/guilds/${serverID()}/commands`, { type: 1, name, description, options });
    } catch (error) {
        console.error(`Discord: could not add the commands: ${error.status === 403 ? 'invite the bot again with the "applications.commands" scope' : error.message}`);
    }
}

// Says something about the matches in the text channel, and remembers the message to be able to take it back.
async function postNotice(tournament_id, text, match, content, mention) {
    const { id } = await say(text.channel_id, content, mention);
    await db.DiscordRoom.create({ tournament_id, kind: 'notice', channel_id: id, match });
}
async function removeNotices(text, rows) {
    for (const row of rows) {
        await bot('DELETE', `/channels/${text.channel_id}/messages/${row.channel_id}`).catch((error) => { if (!isGone(error)) throw error; });
        await row.destroy();
    }
}

function winnerMessage(tournament, teams, podium, linksOf) {
    const at = (place) => podium.filter((entry) => entry.place === place).map((entry) => entry.team);
    const names = (ids) => ids.map((id) => `**${plain(teams.find((team) => team.id === id)?.name || 'Unknown')}**`).join(' and ');
    const first = at(1);
    const others = [[2, '🥈'], [3, '🥉']].filter(([place]) => at(place).length).map(([place, medal]) => `${medal} ${names(at(place))}`);
    const users = linksOf(first).map((link) => link.discord_id).slice(0, 50);
    const content = [`🏆 ${names(first)} ${first.length > 1 ? 'share first place in' : 'won'} **${plain(tournament.name)}**! Congratulations!`, others.join(' · '), users.map((id) => `<@${id}>`).join(' ')].filter(Boolean).join('\n');
    return { content: content.slice(0, 2000), allowed_mentions: { users } };
}

// Gives everyone on a team a role with the name of the tournament. It allows nothing extra, and only people who may mention
// all roles can mention it, so players can't use it to disturb each other.
const UNKNOWN_ROLE = 10011;
const RETRY_AFTER = 10 * 60 * 1000;
const notHere = new Map(); // "role:person" to when to try again, for people who aren't on the server
async function updateRole(tournament, row, links) {
    if (!row) {
        const { id } = await bot('POST', `/guilds/${serverID()}/roles`, { name: tournament.name.slice(0, 100), permissions: '0', mentionable: false, hoist: false });
        row = await db.DiscordRoom.create({ tournament_id: tournament.id, kind: 'role', channel_id: id });
    }
    const role_id = row.channel_id;
    const members = await db.DiscordRoleMember.findAll({ where: { role_id } });
    const setRole = async (method, discord_id) => {
        try {
            await bot(method, `/guilds/${serverID()}/members/${discord_id}/roles/${role_id}`);
            return true;
        } catch (error) {
            if (isGone(error) && error.code !== UNKNOWN_ROLE) return false; // not on the server
            if (isGone(error)) { // someone deleted the role: the next check makes another
                await db.DiscordRoleMember.destroy({ where: { role_id } });
                await row.destroy();
            }
            throw error;
        }
    };
    for (const member of members) {
        if (links.some((link) => link.discord_id === member.discord_id)) continue;
        await setRole('DELETE', member.discord_id);
        await member.destroy();
    }
    for (const { discord_id } of links) {
        const key = `${role_id}:${discord_id}`;
        if (members.some((member) => member.discord_id === discord_id) || notHere.get(key) > Date.now()) continue;
        if (await setRole('PUT', discord_id)) {
            await db.DiscordRoleMember.create({ role_id, discord_id });
            notHere.delete(key);
        } else notHere.set(key, Date.now() + RETRY_AFTER);
    }
}
async function deleteRole(row) {
    await bot('DELETE', `/guilds/${serverID()}/roles/${row.channel_id}`).catch((error) => { if (!isGone(error)) throw error; });
    await db.DiscordRoleMember.destroy({ where: { role_id: row.channel_id } });
    await row.destroy();
}

// Stops people from writing in the text channel once there is a winner, or lets them again. They can always read it.
const SEND = 1n << 11n;
const WRITING = SEND | 1n << 35n | 1n << 36n | 1n << 38n; // also starting threads, and writing in those
let me = null; // the bot's own ID
async function setLock(tournament_id, text, row, locked) {
    if (Boolean(row) === locked) return;
    const everyone = serverID(); // the role everyone has, has the ID of the server
    const { permission_overwrites = [] } = await bot('GET', `/channels/${text.channel_id}`);
    const now = permission_overwrites.find((entry) => entry.id === everyone);
    let allow = BigInt(now?.allow || 0), deny = BigInt(now?.deny || 0);
    if (locked) {
        me ||= (await bot('GET', '/users/@me')).id;
        await bot('PUT', `/channels/${text.channel_id}/permissions/${me}`, { type: 1, allow: String(SEND), deny: '0' }); // first, or it locks itself out
        allow &= ~WRITING;
        deny |= WRITING;
    } else deny &= ~WRITING;
    await bot('PUT', `/channels/${text.channel_id}/permissions/${everyone}`, { type: 0, allow: String(allow), deny: String(deny) });
    if (locked) await db.DiscordRoom.create({ tournament_id, kind: 'lock', channel_id: text.channel_id });
    else await row.destroy();
}

let line = null; // the connection that makes the bot show as online
const warned = new Set(); // the channel IDs of voice channels where people were told
const timers = new Map(); // tournament ID to when to look at its channels again
const isClosing = async (channel_id) => Boolean(await db.DiscordRoom.count({ where: { channel_id, close_at: { [Op.ne]: null } } }));

// Closes voice channels 30 seconds from now, with a warning first. Returns whether some are still open.
async function closeVoice(tournament_id, rows) {
    const now = Date.now(), delay = warning.times.warn;
    const open = [];
    for (const row of rows) {
        if (!row.close_at || row.close_at > now + delay) await row.update({ close_at: new Date(now + delay) });
        if (row.close_at > now) open.push(row);
        else { warned.delete(row.channel_id); await deleteChannel(row); }
    }
    const due = open.filter((row) => !warned.has(row.channel_id));
    for (const row of due) warned.add(row.channel_id);
    if (due.length) warning.announce(due.map(({ channel_id, close_at }) => ({ channel_id, close_at })), line && ((channel_id) => line.join(serverID(), channel_id)), isClosing);

    clearTimeout(timers.get(tournament_id));
    timers.delete(tournament_id);
    const next = Math.min(...open.map((row) => row.close_at));
    if (open.length) timers.set(tournament_id, setTimeout(() => sync(tournament_id), Math.max(0, next - Date.now()) + 50).unref());
    return open.length > 0;
}

// Makes Discord match how the tournament stands now.
async function update(tournament_id) {
    const rows = await db.DiscordRoom.findAll({ where: { tournament_id }, order: [['id', 'ASC']] });
    if (!rows.length) return;
    const tournament = await db.Tournament.findByPk(tournament_id);
    const text = rows.find((row) => row.kind === 'text');
    if (!tournament || !text || text.close_at) {
        if (await closeVoice(tournament_id, rows.filter((row) => row.kind === 'voice'))) return; // the rest goes after that
        // The section itself goes last, because the rest is in it.
        for (const row of [...rows.filter((entry) => !['section', 'voice'].includes(entry.kind)), ...rows.filter((entry) => entry.kind === 'section')]) await deleteChannel(row);
        return;
    }

    // A problem with the messages doesn't hold up the voice channels.
    const messageProblem = await updateMessages(tournament, text, rows).catch((error) => error);
    const teams = await db.TournamentTeam.findAll({ where: { tournament_id } });
    const voice = rows.filter((row) => row.kind === 'voice');
    const state = await outcome(tournament, teams);
    const wanted = roomsFor(tournament, teams, state, new Set(voice.filter((row) => !row.close_at).map((row) => row.match)));
    const sameRoom = (row, room) => row.match === room.match && row.team_id === room.team;
    for (const room of wanted) {
        room.row = voice.find((row) => sameRoom(row, room));
        if (room.row) {
            if (room.row.close_at) { // its score was cleared, or the tournament started again
                await room.row.update({ close_at: null, told: false });
                warned.delete(room.row.channel_id);
            }
            continue;
        }
        const parent_id = await findSection(tournament, rows);
        const { id } = await createChannel({ type: VOICE, name: room.name.slice(0, 100), parent_id });
        room.row = await db.DiscordRoom.create({ tournament_id, kind: 'voice', channel_id: id, section_id: parent_id, match: room.match, team_id: room.team, told: false });
        rows.push(room.row);
    }

    const players = await db.TournamentPlayer.findAll({ where: { tournament_id } });
    const links = await db.DiscordLink.findAll({ where: { user_id: players.map((player) => player.user_id) } });
    const linksOf = (ids) => links.filter((link) => players.some((player) => player.user_id === link.user_id && ids.includes(player.team_id)));
    const starting = tournament.started && !text.told;
    const moved = new Set();
    const notices = rows.filter((row) => row.kind === 'notice');
    if (starting) await removeNotices(text, notices.filter((row) => row.match === null)); // the apology for a false start
    const fresh = Map.groupBy(wanted.filter((room) => !room.row.told), (room) => room.match);
    for (const rooms of fresh.values()) {
        for (const room of rooms) {
            for (const link of linksOf(room.teams)) if (link.may_move && await bringPerson(link, room.row.channel_id)) moved.add(link.user_id);
        }
        const [{ number }] = rooms;
        const title = number ? `**Match ${number}** is ready: ${rooms.flatMap((room) => room.teams).map((id) => plain(teams.find((team) => team.id === id)?.name)).join(' vs ')}` : 'The voice channels are open.';
        // At the start they get a private message instead.
        const mention = starting ? [] : linksOf(rooms.flatMap((room) => room.teams)).map((link) => link.discord_id);
        await postNotice(tournament_id, text, rooms[0].match, `${title}\n${rooms.map((room) => `<#${room.row.channel_id}>`).join(' ')}${mention.length ? `\n${mention.map((id) => `<@${id}>`).join(' ')}` : ''}`, mention);
        for (const room of rooms) await room.row.update({ told: true });
    }

    if (starting) {
        const scored = SCORED.includes(tournament.kind);
        await text.update({ told: true }); // first, so a problem halfway doesn't send everyone the same message again
        for (const team of teams.filter((entry) => entry.seed !== null)) {
            const room = wanted.find((entry) => entry.teams.includes(team.id));
            for (const link of linksOf([team.id])) {
                if (moved.has(link.user_id)) continue;
                await tellPerson(link, `**${plain(tournament.name)}** is starting!${room ? ` Your voice channel is <#${room.row.channel_id}>.` : scored ? '' : ' Your first match comes later.'}\n`
                    + `${scored ? '' : "If you are already in a voice channel, you can stay there. You don't have to join ours.\n"}${siteURL({})}/tournaments/${tournament.id}`);
            }
        }
    } else if (!tournament.started && text.told) {
        // Back to sign-ups: what was said about the matches is no longer true.
        await removeNotices(text, notices);
        await text.update({ told: false }); // first, so a problem doesn't make it apologize twice
        const mention = linksOf(teams.map((team) => team.id)).map((link) => link.discord_id);
        await postNotice(tournament_id, text, null, `Sorry, false start! **${plain(tournament.name)}** hasn't begun after all. We'll let you know when it really does.${mention.length ? `\n${mention.map((id) => `<@${id}>`).join(' ')}` : ''}`, mention);
    }

    // The result. It changes along when staff correct a score, and goes when the tournament isn't over after all.
    const roleProblem = await updateRole(tournament, rows.find((row) => row.kind === 'role'), links).catch((error) => error);
    const over = state.podium.length > 0;
    const resultProblem = await (over
        ? updateMessage(tournament, text, rows, 'winner', winnerMessage(tournament, teams, state.podium, linksOf), true)
        : removeNotices(text, rows.filter((row) => row.kind === 'winner'))
    ).then(() => setLock(tournament_id, text, rows.find((row) => row.kind === 'lock'), over)).catch((error) => error);

    // Last, so people who go on to another match have been moved already.
    await closeVoice(tournament_id, voice.filter((entry) => !wanted.some((room) => sameRoom(entry, room))));
    const problem = messageProblem || resultProblem || roleProblem;
    if (problem) throw problem;
}

// One thing at a time, so two changes at once can't make the same channel twice.
let queue = Promise.resolve();
function inTurn(action) {
    const result = queue.then(action);
    queue = result.catch(() => {});
    return result;
}

// Brings Discord up to date in the background, after something changed.
function sync(tournament_id) {
    if (!available()) return;
    inTurn(() => update(tournament_id)).then(() => problems.delete(tournament_id), (error) => {
        const problem = explain(error);
        if (problems.get(tournament_id) !== problem) console.error(`Discord channels of tournament ${tournament_id}: ${problem}${error.status ? '' : ` (${error.message})`}`);
        problems.set(tournament_id, problem);
    });
}

// Makes the section with its text channel. Throws an error with a message for staff if that fails.
async function open(tournament, place) {
    let problem = null;
    try {
        await inTurn(async () => {
            const { id: tournament_id, name, started } = tournament;
            if (await db.DiscordRoom.count({ where: { tournament_id } })) return;
            const section = await createChannel({ type: CATEGORY, name: name.slice(0, 100) });
            const saved = await db.DiscordRoom.create({ tournament_id, kind: 'section', channel_id: section.id });
            try {
                const text = await createChannel({ type: TEXT, name: name.slice(0, 100), parent_id: section.id, topic: `${siteURL({})}/tournaments/${tournament_id}` });
                await db.DiscordRoom.create({ tournament_id, kind: 'text', channel_id: text.id, section_id: section.id, told: started });
                await say(text.id, `Welcome to **${plain(name)}**! Teams, matches and scores: ${siteURL({})}/tournaments/${tournament_id}\n`
                    + `Voice channels appear here for each match, and anyone can join them. Link your Discord account at ${siteURL({})}/profile to hear when you play.`);
            } catch (error) {
                if (!await db.DiscordRoom.count({ where: { tournament_id, kind: 'text' } })) await deleteChannel(saved).catch(() => {});
                throw error;
            }
            // Everything works wherever it is, so a problem with the place doesn't stop it.
            try {
                await placeSection(section.id, place || await chosenPlace());
                if (place) await db.DiscordPlace.upsert({ server_id: serverID(), place });
            } catch (error) {
                console.error(`Discord: could not move a section: ${error.message}`);
                problem = 'The channels are there, but the bot could not put them in the right place. You can drag the section there in Discord';
            }
        });
    } catch (error) {
        throw Object.assign(new Error(explain(error)), { forStaff: true });
    }
    sync(tournament.id);
    return problem;
}

// Removes everything. What fails now is tried again later.
async function close(tournament_id) {
    await db.DiscordRoom.update({ close_at: new Date() }, { where: { tournament_id, kind: 'text' } });
    sync(tournament_id);
}

// For the management page.
async function stateOf(tournament_id) {
    if (!available()) return null;
    const text = await db.DiscordRoom.findOne({ where: { tournament_id, kind: 'text' } });
    return {
        url: text && !text.close_at ? `https://discord.com/channels/${serverID()}/${text.channel_id}` : null,
        closing: Boolean(text?.close_at),
        role: await db.DiscordRoom.count({ where: { tournament_id, kind: 'role' } }) > 0,
        problem: problems.has(tournament_id) ? `${problems.get(tournament_id)}. Trying again every minute` : cannotMove ? 'The bot could not move players. It needs Move Members and Connect' : null,
    };
}

async function syncAll() {
    const rows = await db.DiscordRoom.findAll({ attributes: ['tournament_id'], group: ['tournament_id'] });
    for (const { tournament_id } of rows) sync(tournament_id);
}
function start(wait = 60000) {
    if (!available()) return;
    const check = () => syncAll().catch((error) => console.error(`Discord channels: ${error.message}`));
    check();
    setInterval(check, wait).unref();
    addCommands();
    line = connect(onInteraction);
}

module.exports = { places, available, tellUser, roomsFor, sync, syncAll, open, close, stateOf, start, onInteraction, addCommands, idle: () => inTurn(async () => {}) };
