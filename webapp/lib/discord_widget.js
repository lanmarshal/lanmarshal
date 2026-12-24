// What Discord tells everyone about the group's server: an invite, and who is online. For who is online, the server's widget has to be on,
// in Discord under Server Settings > Engagement. The site asks for it, because some browsers block requests to Discord.
const { setting } = require('./discord');
const settings = require('./settings');

const API = 'https://discord.com/api';
const FRESH = 5 * 60 * 1000; // Discord itself doesn't update it more often
const isInvite = (address) => /^https:\/\/discord\.(com\/invite|gg)\/[\w-]+$/.test(address);

let about = null; // which server the rest is about
let last = null; // the last good answer
let asked = 0;
let asking = null;

// The invite or server from the Settings page, or else the server of the bot. A development copy also shows the real one,
// if it knows which that is, because it only looks. Null when the group has no Discord.
function source() {
    const own = settings.current().discord_page;
    if (own) return own;
    return (process.env.DISCORD_MODE === 'test' && setting('DISCORD_SERVER_ID', 'LIVE')) || setting('DISCORD_SERVER_ID') || null;
}

async function get(path) {
    const response = await fetch(API + path, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error(`status ${response.status}`);
    return response.json();
}

async function ask(from) {
    let [invite, server, online] = [null, from, null];
    if (isInvite(from)) {
        const { guild, approximate_presence_count } = await get(`/v10/invites/${from.split('/').pop()}?with_counts=true`);
        [invite, server, online] = [from, guild?.id, approximate_presence_count];
    }
    let widget;
    try {
        widget = await get(`/guilds/${server}/widget.json`);
    } catch (error) {
        if (!invite) throw error;
        return { invite, online, rooms: [], people: [] }; // the invite works without the widget
    }
    const { instant_invite, presence_count, channels, members } = widget;
    const person = (member) => ({ name: member.username, avatar: member.avatar_url });
    return {
        invite: invite || (isInvite(instant_invite) ? instant_invite : null),
        online: presence_count,
        rooms: [...channels].sort((a, b) => a.position - b.position)
            .map((channel) => ({ name: channel.name, people: members.filter((member) => member.channel_id === channel.id).map(person) }))
            .filter((room) => room.people.length),
        people: members.slice(0, 40).map(person),
    };
}

// The latest answer, or null when there never was one. After a problem it keeps the old one, and tries again in a minute.
async function widget() {
    const from = source();
    if (from !== about) [about, last, asked, asking] = [from, null, 0, null];
    if (!from || Date.now() < asked + FRESH) return last;
    asking ||= ask(from).then((answer) => {
        if (from === about) [last, asked] = [answer, Date.now()];
    }, (error) => {
        console.error(`Discord widget: ${error.message}`);
        if (from === about) asked = Date.now() - FRESH + 60 * 1000;
    }).finally(() => { if (from === about) asking = null; });
    await asking;
    return last;
}

// Where the button leads. Discord's own page about the widget has a button to join too.
async function inviteURL() {
    const from = source();
    if (!from || isInvite(from)) return from;
    return (await widget())?.invite || `https://discord.com/widget?id=${from}&theme=dark`;
}

module.exports = { widget, inviteURL, source };
