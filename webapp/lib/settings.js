// What super admins can change on the Settings page. Keys are not in here, see env_file.js.
const db = require('../routes/database');
const { chosen, setting, settingName } = require('./discord');
const { refuse } = require('./signup');
const { SIGNS } = require('./signs');

const wholeNumber = (least, most) => (value) => {
    const number = /^\d{1,3}$/.test(String(value).trim()) ? Number(value) : NaN;
    return number >= least && number <= most ? number : undefined;
};
const text = (pattern, most) => (value) => {
    const line = String(value ?? '').trim();
    return line.length <= most && pattern.test(line) ? line : undefined;
};
// "read" returns undefined for something that can't be used.
const SETTINGS = {
    // Has a form of its own, see features.js. Unknown names stay out.
    features_off: { first: [], own: true, read: (value) => (Array.isArray(value) ? value.filter((name) => typeof name === 'string') : undefined), problem: 'Choose what to switch off' },
    // How people can pay, with a form of its own too. See door.js.
    paypal_on: { first: true, own: true, read: (value) => value === true || value === 'yes', problem: '' },
    door_mode: { first: 'off', own: true, read: (value) => (['off', 'start', 'always'].includes(value) ? value : undefined), problem: 'Choose when people can pay at the door' },
    door_limit: { first: 4, own: true, read: wholeNumber(1, 100), problem: 'Enter a number of tickets from 1 to 100' },
    group_name: { first: 'LAN Party', read: text(/\S/, 60), problem: 'Enter the name of your group, of up to 60 characters' },
    accent: { first: '#f8931f', read: (value) => (/^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : undefined), problem: 'Choose a color' },
    sign: { first: 'hexagon', read: (value) => (Object.hasOwn(SIGNS, value) ? value : undefined), problem: 'Choose a shape for the big screen' },
    contact_email: { first: '', read: text(/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/, 100), problem: 'Enter an email address for questions' },
    contact_channel: { first: '', read: text(/^/, 100), problem: 'The Discord channel can be up to 100 characters' },
    // For the page about the group's Discord: an invite, or the ID of a server with its widget on. Empty for the server of the bot.
    discord_page: {
        first: '',
        read(value) {
            const line = String(value ?? '').trim();
            const code = line.match(/^(?:https?:\/\/)?(?:www\.)?(?:discord\.gg|discord(?:app)?\.com\/invite)\/([\w-]{2,100})\/?$/i)?.[1];
            return code ? `https://discord.gg/${code}` : /^(\d{15,21})?$/.test(line) ? line : undefined;
        },
        problem: 'Enter an invite such as https://discord.gg/example, or the ID of your Discord server',
    },
    // The license lets everyone who uses the site get its code. A group that changes the code links to its own here.
    source_url: { first: '', read: text(/^(https:\/\/[^\s"'<>]+)?$/, 200), problem: 'Enter an address that starts with https://, or leave it empty' },
    address_years: { first: 1, read: wholeNumber(1, 10), problem: 'Keep addresses for 1 to 10 years' },
    waivers_cleanup: { first: false, read: (value) => value === true || value === 'yes', problem: '' },
    waiver_years: { first: 3, read: wholeNumber(1, 30), problem: 'Keep waivers of adults for 1 to 30 years' },
    waiver_age: { first: 21, read: wholeNumber(18, 40), problem: 'Keep waivers of minors until an age from 18 to 40' },
    youngest_age: { first: 13, read: wholeNumber(0, 17), problem: 'Enter a youngest age from 0 to 17' },
};
// These were only in .env before. What is saved here goes first. The bot only reads them when the site starts.
const DISCORD = { DISCORD_SERVER_ID: 'The Discord server ID', DISCORD_GALLERY_CHANNEL_ID: 'The Discord channel ID for pictures' };

const saved = new Map(); // name to value, as the site has one process

// Runs when the site starts, before the bot does.
async function load() {
    saved.clear();
    chosen.clear();
    for (const { name, value } of await db.SiteSetting.findAll()) (Object.hasOwn(SETTINGS, name) ? saved : chosen).set(name, JSON.parse(value));
}

const current = () => Object.fromEntries(Object.entries(SETTINGS).map(([name, { first }]) => [name, saved.has(name) ? saved.get(name) : first]));
const currentDiscord = () => Object.fromEntries(Object.keys(DISCORD).map((name) => [name, setting(name)]));

// How long waivers of minors are kept. Without a birthday, this is long enough for the youngest person there can be.
const minorYears = ({ waiver_age, youngest_age, waiver_years }) => Math.max(waiver_age - youngest_age, waiver_years);

const isSaved = (name) => saved.has(name);

function check(name, value) {
    const read = SETTINGS[name].read(value);
    if (read === undefined) throw refuse(400, SETTINGS[name].problem);
    return read;
}
// Saves only these.
async function set(values) {
    const checked = Object.entries(values).map(([name, value]) => ({ name, value: JSON.stringify(check(name, value)) }));
    await db.sequelize.transaction(async (transaction) => {
        for (const row of checked) await db.SiteSetting.upsert(row, { transaction });
    });
    await load();
}

// Saves what changed on the page. Returns whether the site has to restart for it.
async function save(body = {}) {
    const values = {};
    for (const name of Object.keys(SETTINGS)) if (!SETTINGS[name].own) values[name] = check(name, body[name]);
    const before = { ...current(), ...currentDiscord() };
    for (const [name, label] of Object.entries(DISCORD)) {
        values[name] = String(body[name] ?? '').trim();
        if (values[name] && !/^\d{15,21}$/.test(values[name])) throw refuse(400, `${label} is a number of 15 to 21 digits. Right-click it in Discord and choose Copy ID`);
    }
    const changed = Object.keys(values).filter((name) => values[name] !== before[name]);
    await db.sequelize.transaction(async (transaction) => {
        // The Discord ones are saved as LIVE_ or TEST_, so that a copy of the site with this database never uses the live server.
        for (const name of changed) await db.SiteSetting.upsert({ name: DISCORD[name] ? settingName(name) : name, value: JSON.stringify(values[name]) }, { transaction });
    });
    await load();
    return { changed, restart: changed.some((name) => DISCORD[name]) };
}

module.exports = { load, current, currentDiscord, minorYears, isSaved, check, set, save };
