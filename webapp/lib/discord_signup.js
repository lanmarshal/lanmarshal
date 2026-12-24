// The list of teams in a tournament's text channel, with buttons to create, join and leave teams and to invite people.
// The rules are those of the site: see signup.js.
const db = require('../routes/database');
const { siteURL } = require('./util');
const { plain } = require('./discord');
const signup = require('./signup');

const MESSAGE = 4, UPDATE = 7, FORM = 9; // what Discord can do after a click
const PRIVATE = 64; // only whoever clicked sees the answer
const NO_PREVIEWS = 4; // of the pages it links to
const BLUE = 1, GREY = 2, GREEN = 3, RED = 4, LINK = 5;
const MAX_CHOICES = 25; // in one menu
const MAX_INVITED = 5; // at once, as each gets a button and a row has room for five
const INVITE_AGAIN = 10 * 60 * 1000; // so nobody can keep pinging someone

const row = (...components) => ({ type: 1, components });
const button = (custom_id, label, style = GREY, more = {}) => ({ type: 2, style, label, custom_id, ...more });
const link = (url, label) => ({ type: 2, style: LINK, label, url });
const quiet = (content, { components = [], flags = 0 } = {}) => ({ type: MESSAGE, data: { content, flags: PRIVATE | flags, components, allowed_mentions: { parse: [] } } });
// Replaces a message that only this person sees.
const instead = (content) => ({ type: UPDATE, data: { content, components: [], allowed_mentions: { parse: [] } } });
const field = (custom_id, label, max_length, required = true) => row({ type: 4, style: 1, custom_id, label, max_length, required });
const form = (custom_id, title, ...fields) => ({ type: FORM, data: { custom_id, title, components: fields } });

const pageOf = (tournament) => `${siteURL({})}/tournaments/${tournament.id}`;

// The message with the rules. Links and lists in them work in Discord too, but they can't mention anyone.
function rulesMessage(tournament) {
    const title = `**Rules of ${plain(tournament.name)}**\n`;
    const rules = tournament.description || 'There are no rules yet.';
    const more = `…\n\nRead the rest on ${pageOf(tournament)}`;
    const room = 1950 - title.length; // Discord allows 2000
    return { content: title + (rules.length > room ? rules.slice(0, room - more.length).trimEnd() + more : rules), flags: NO_PREVIEWS, allowed_mentions: { parse: [] } };
}

// What to tell someone privately after a captain picked them.
async function pickedMessage(tournament, team, captain_id) {
    const captain = await db.User.findByPk(captain_id);
    return `**${plain(captain?.name || 'A captain')}** added you to **${plain(team.name)}** for **${plain(tournament.name)}**, which starts <t:${Math.floor(tournament.date_start / 1000)}:F>.\nTeams and rules: ${pageOf(tournament)}\nChanged your mind? You can leave the team there until the tournament starts.`;
}

// The message with all teams, as it should be now.
async function teamsMessage(tournament) {
    const where = { tournament_id: tournament.id };
    const teams = await db.TournamentTeam.findAll({ where: { ...where, disabled: false }, order: [['id', 'ASC']] });
    const players = await db.TournamentPlayer.findAll({ where, order: [['id', 'ASC']] });
    const names = new Map((await db.User.findAll({ attributes: ['id', 'name'], where: { id: players.map((player) => player.user_id) } })).map((user) => [user.id, user.name]));
    const solo = tournament.team_size === 1;
    const open = signup.isOpen(tournament) && tournament.visible;
    const full = await signup.isFull(tournament);

    const looking = open && !solo ? await signup.lookingFor(tournament) : [];
    let pool = '';
    for (const [i, user] of looking.entries()) {
        const name = plain(user.name || 'Unknown');
        if (pool.length + name.length > 300) { pool += ` and ${looking.length - i} more`; break; }
        pool += `${i ? ', ' : ''}${name}`;
    }
    if (pool) pool = `\n**Looking for a team** (${looking.length}): ${pool}\n`;

    const count = `${teams.length}${tournament.max_teams ? ` of ${tournament.max_teams}` : ''}`;
    let content = `**${solo ? 'Players' : 'Teams'}** (${count})\n`;
    const end = `${pool}\n${open ? (solo ? 'You need a ticket for the event to sign up.' : 'You need a ticket for the event to create a team, but not to join one. 🔒 means it needs a password from the captain.\nNo team? Click **Looking for a Team**, and a captain can add you to theirs.') : 'Sign-ups are closed.'}`;
    for (const [i, team] of teams.entries()) {
        const members = players.filter((player) => player.team_id === team.id).map((player) => plain(names.get(player.user_id) || 'Unknown'));
        const line = solo ? `• ${plain(team.name)}\n` : `• **${plain(team.name)}** ${team.join_password ? '🔒 ' : ''}(${members.length} of ${tournament.team_size}) ${members.join(', ')}\n`;
        const more = `and ${teams.length - i} more on ${pageOf(tournament)}\n`;
        if (content.length + line.length + more.length + end.length > 1900) { content += more; break; } // Discord allows 2000
        content += line;
    }
    if (!teams.length) content += 'Nobody has signed up yet.\n';
    const rows = solo
        ? [row(button('create', 'Sign Up', GREEN, { disabled: full }), button('leave', 'Withdraw'))]
        : [
            row(button('create', 'Create a Team', GREEN, { disabled: full }), button('join', 'Join a Team', BLUE), button('looking', 'Looking for a Team', BLUE), button('leave', 'Leave Team')),
            row(button('invite', 'Captains: Invite People'), button('choose', 'Captains: Add Players', GREY, { disabled: !looking.length })),
        ];
    return { content: content + end, components: open ? rows : [], allowed_mentions: { parse: [] } };
}

// Up to five menus with these options, as each has room for 25.
function menusOf(options, custom_id, placeholder, more, most = 1) {
    const menus = [];
    for (let i = 0; i < options.length && menus.length < 5; i += MAX_CHOICES) {
        const part = options.slice(i, i + MAX_CHOICES);
        menus.push(row({ type: 3, custom_id: `${custom_id}:${i}`, placeholder: i ? more : placeholder, min_values: 1, max_values: Math.min(most, part.length), options: part }));
    }
    return menus;
}

// The teams with room, as menus.
async function choices(tournament) {
    const teams = await db.TournamentTeam.findAll({ where: { tournament_id: tournament.id, disabled: false }, order: [['id', 'ASC']] });
    const players = await db.TournamentPlayer.findAll({ where: { tournament_id: tournament.id } });
    const options = teams.map((team) => ({ team, count: players.filter((player) => player.team_id === team.id).length }))
        .filter(({ count }) => count < tournament.team_size)
        .map(({ team, count }) => ({ value: String(team.id), label: team.name, description: `${count} of ${tournament.team_size}${team.join_password ? ', needs a password' : ''}` }));
    return menusOf(options, 'pick', 'Choose a team', 'More teams');
}

const invited = new Map(); // "team:person" to when they can be invited again

const actions = {
    async create({ tournament, user_id }) {
        await signup.checkCanSignUp(tournament, user_id);
        if (tournament.team_size > 1) return form('create', 'Create a team', field('name', 'Team name', signup.MAX_NAME), field('password', 'Password for joining (optional)', 100, false));
        await signup.signUp(tournament, user_id, {});
        return quiet('You are signed up. Good luck!');
    },
    async 'form:create'({ tournament, user_id, fields }) {
        const team = await signup.signUp(tournament, user_id, fields);
        return quiet(`You are the captain of **${plain(team.name)}**. ${tournament.team_size > 1 ? 'Click **Invite People** to ask others to join, or **Add Players** to pick from those looking for a team. ' : ''}You can change its name and password on ${pageOf(tournament)}`);
    },

    async join({ tournament, user_id }) {
        if (await db.TournamentPlayer.count({ where: { tournament_id: tournament.id, user_id } })) throw signup.refuse(409, 'You are already on a team');
        const menus = await choices(tournament);
        return menus.length ? quiet('Which team do you want to join?', { components: menus }) : quiet('There is no team with room. You can create one, or click **Looking for a Team**.');
    },
    async pick({ tournament, user_id, values }) {
        const team = await signup.needTeam(tournament, values[0]);
        await signup.checkCanJoin(tournament, user_id, team);
        if (team.join_password) return form(`password:${team.id}`, 'Join a team', field('password', 'Password from the captain', 100));
        await signup.joinTeam(tournament, user_id, { team_id: team.id });
        return instead(`You are now on **${plain(team.name)}**.`);
    },
    async 'form:password'({ tournament, user_id, fields, argument }) {
        const team = await signup.joinTeam(tournament, user_id, { team_id: argument, password: fields.password });
        return instead(`You are now on **${plain(team.name)}**.`);
    },

    // On the list of people looking for a team, or off it again.
    async looking({ tournament, user_id }) {
        if (await db.TournamentLooking.count({ where: { tournament_id: tournament.id, user_id } })) {
            return quiet('You are already on the list of people looking for a team. A captain can add you to theirs.', { components: [row(button('looking_stop', 'Take Me off the List', RED))] });
        }
        await signup.setLooking(tournament, user_id, true);
        return quiet('You are now on the list of people looking for a team. A captain can add you to theirs without asking again, and I will send you a private message then. Click **Looking for a Team** again to get off the list.');
    },
    async looking_stop({ tournament, user_id }) {
        await signup.setLooking(tournament, user_id, false);
        return instead('You are no longer on the list.');
    },
    async choose({ tournament, user_id }) {
        const { team, room } = await roomOnTeam(tournament, user_id);
        const options = (await signup.lookingFor(tournament)).map((user) => ({ value: String(user.id), label: (user.name || 'Unknown').slice(0, 100) }));
        if (!options.length) return quiet('Nobody is looking for a team right now.');
        return quiet(`Who do you want to add to **${plain(team.name)}**? You have room for ${room}.`, { components: menusOf(options, 'chosen', 'Choose players', 'More players', room) });
    },
    async chosen({ tournament, user_id, values }) {
        const added = [], problems = [], tell = [];
        for (const value of values) {
            try {
                const team = await signup.pickPlayer(tournament, user_id, value);
                const player = await db.User.findByPk(value);
                added.push(`**${plain(player.name)}**`);
                const account = await db.DiscordLink.findOne({ where: { user_id: player.id } });
                if (account) tell.push({ discord_id: account.discord_id, content: await pickedMessage(tournament, team, user_id) });
            } catch (error) {
                if (!error.forVisitor) throw error;
                problems.push(`${error.message.replace(/\. Refresh the page$/, '')}.`);
            }
        }
        return { ...instead([added.length ? `Added to your team: ${added.join(', ')}.` : '', ...new Set(problems)].filter(Boolean).join('\n')), tell };
    },

    async leave({ tournament, user_id }) {
        const player = await db.TournamentPlayer.findOne({ where: { tournament_id: tournament.id, user_id } });
        if (!player) throw signup.refuse(409, tournament.team_size === 1 ? 'You are not signed up' : 'You are not on a team');
        const team = await db.TournamentTeam.findByPk(player.team_id);
        return tournament.team_size === 1
            ? quiet('Withdraw from this tournament?', { components: [row(button('leave_now', 'Withdraw', RED))] })
            : quiet(`Leave **${plain(team.name)}**? If nobody else is on it, the team is removed.`, { components: [row(button('leave_now', 'Leave Team', RED))] });
    },
    async leave_now({ tournament, user_id }) {
        await signup.leaveTeam(tournament, user_id);
        return instead(tournament.team_size === 1 ? 'You are no longer signed up.' : 'You left the team.');
    },

    async invite({ tournament, user_id }) {
        const { team, room } = await roomOnTeam(tournament, user_id);
        return quiet(`Who do you want to invite to **${plain(team.name)}**? They don't need the password.`, { components: [row({ type: 5, custom_id: 'invited', placeholder: 'Choose people', min_values: 1, max_values: Math.min(room, MAX_INVITED) })] });
    },
    async invited({ values, ...about }) {
        return invite(about, values.slice(0, MAX_INVITED));
    },
    // Someone typed /invite and a name.
    async 'command:invite'({ options, ...about }) {
        return invite(about, [options.player]);
    },
    async accept({ tournament, user_id, message, argument, person }) {
        const team = await signup.joinTeam(tournament, user_id, { team_id: argument }, true);
        const left = message.components.flatMap((entry) => entry.components).filter((entry) => entry.custom_id !== `accept:${argument}:${person}`);
        return {
            type: UPDATE,
            data: { content: `${message.content}\n<@${person}> joined **${plain(team.name)}**.`, components: left.length ? [row(...left.map(({ custom_id, label }) => button(custom_id, label, GREEN)))] : [], allowed_mentions: { parse: [] } },
        };
    },
};

// Why someone can't be invited, or null if they can.
async function whyNot(tournament, team, from, id, resolved) {
    if (id === from) return "You are already on your own team. We're glad you like it there!";
    if (!resolved?.users?.[id] || resolved.users[id].bot) return 'Sorry, bots can only cheer from the sidelines.';
    const account = await db.DiscordLink.findOne({ where: { discord_id: id } });
    if (!account) return `Sorry, I can't invite <@${id}> yet, because they haven't linked their Discord account on our site. ${invited.has(`link:${id}`) ? 'I sent them a private message about that a few minutes ago' : "I'm sending them a private message with the steps"}. After that, please try again!`;
    if (await db.TournamentPlayer.count({ where: { tournament_id: tournament.id, user_id: account.user_id } })) return `Sorry, <@${id}> is already on a team.`;
    if (invited.get(`${team.id}:${id}`) > Date.now()) return `You invited <@${id}> a few minutes ago. Please give them a moment to answer.`;
    return null;
}

// Everyone in the channel sees the invitation, and each person gets their own button. Only the captain sees who can't be invited.
// They also get a private message: "tell" has those. People who aren't linked yet get the steps for that.
async function invite({ tournament, user_id, discord_id: from, channel_id, resolved }, people) {
    const { team } = await roomOnTeam(tournament, user_id);
    for (const [key, until] of invited) if (until <= Date.now()) invited.delete(key);
    const ids = [], problems = [], tell = [];
    const about = `<@${from}> invites you to join **${plain(team.name)}** for **${plain(tournament.name)}**, which starts <t:${Math.floor(tournament.date_start / 1000)}:F>.`;
    for (const id of people) {
        const problem = await whyNot(tournament, team, from, id, resolved);
        if (problem) problems.push(problem);
        else {
            ids.push(id);
            tell.push({ discord_id: id, content: `${about}\nTo accept, open <#${channel_id}> and click your **Join** button there. You don't need a password.\nRules and teams: ${pageOf(tournament)}` });
        }
        const unlinked = problem && id !== from && resolved?.users?.[id] && !resolved.users[id].bot && !await db.DiscordLink.count({ where: { discord_id: id } });
        if (!unlinked || invited.has(`link:${id}`)) continue;
        invited.set(`link:${id}`, Date.now() + INVITE_AGAIN);
        tell.push({
            discord_id: id,
            content: `${about}\nBefore you can join, our site needs to know who you are on Discord:\n1. Open ${siteURL({})}/profile and log in with Steam\n2. Under **Discord**, click **Link Discord**, then **Authorize**\n3. Ask <@${from}> to invite you again, or click **Join a Team** in <#${channel_id}>\nYou don't need a ticket for this.`,
        });
    }
    const declined = problems.length ? quiet(problems.join('\n'), { flags: NO_PREVIEWS }) : null;
    if (!ids.length) return { ...declined, tell };
    for (const id of ids) invited.set(`${team.id}:${id}`, Date.now() + INVITE_AGAIN);
    const nameOf = (id) => resolved.members?.[id]?.nick || resolved.users[id].global_name || resolved.users[id].username;
    return {
        type: MESSAGE,
        data: {
            content: `${ids.map((id) => `<@${id}>`).join(' ')}, <@${from}> invites you to join **${plain(team.name)}**!`,
            components: [row(...ids.map((id) => button(`accept:${team.id}:${id}`, `Join as ${nameOf(id)}`.slice(0, 80), GREEN)))],
            allowed_mentions: { users: ids },
        },
        ...declined && { then: declined.data },
        tell,
    };
}

async function roomOnTeam(tournament, user_id) {
    if (!signup.isOpen(tournament)) throw signup.refuse(403, 'Sign-ups are closed');
    const team = await db.TournamentTeam.findOne({ where: { tournament_id: tournament.id, captain_id: user_id } });
    if (!team) throw signup.refuse(403, 'Only the captain of a team can do that. Create a team first');
    if (team.disabled) throw signup.refuse(409, 'Your team is not taking part');
    const room = tournament.team_size - await db.TournamentPlayer.count({ where: { team_id: team.id } });
    if (room < 1) throw signup.refuse(409, 'Your team is full');
    return { team, room };
}

// What to answer when someone clicked a button, chose something, sent a form or typed /invite.
// "then" is another message to send after the answer, and "tell" has private messages.
async function answer(interaction, tournament) {
    const { data, message, member } = interaction;
    const [name, argument, person] = (data.custom_id || data.name).split(':');
    const key = { 2: `command:${name}`, 5: `form:${name}` }[interaction.type] || name;
    if (!Object.hasOwn(actions, key)) return quiet('That button no longer works.');
    const discord_id = member.user.id;
    if (person && person !== discord_id) return quiet('This invitation is for someone else.');
    if (!tournament?.visible) return quiet('This tournament is not open yet.');
    const account = await db.DiscordLink.findOne({ where: { discord_id } });
    if (!account) return quiet('First link your Discord account on our site. Log in there with Steam, click **Link Discord**, then come back and try again.', { components: [row(link(`${siteURL({})}/profile#discord`, 'Open My Profile'))] });
    const fields = Object.fromEntries((interaction.type === 5 ? data.components : []).flatMap((entry) => entry.components).map((entry) => [entry.custom_id, entry.value]));
    if (await db.findBan(account.user_id)) return quiet('Your account is banned from our site, so you can\'t take part in tournaments.');
    const options = Object.fromEntries((data.options || []).map((option) => [option.name, option.value]));
    try {
        return await signup.inTurn(() => actions[key]({ tournament, user_id: account.user_id, discord_id, channel_id: interaction.channel_id, values: data.values || [], resolved: data.resolved, message, argument, person, fields, options }));
    } catch (error) {
        if (!error.forVisitor) throw error;
        return quiet(`${error.message.replace(/\. Refresh the page$/, '')}.`);
    }
}

module.exports = { invited, pickedMessage, teamsMessage, rulesMessage, answer, quiet };
