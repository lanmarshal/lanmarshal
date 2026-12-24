// Which games people own on Steam, for the totals on the Popular Games page.
// Steam only tells us about people whose "Game details" are public.
const db = require('../routes/database');

const FRESH = 24 * 60 * 60 * 1000; // how long a list is good for
const AT_ONCE = 5;
const ADULT = [3, 4]; // the store's numbers for adult only content, and for frequent nudity or sexual content
const LABELS_FRESH = 30 * FRESH; // games rarely change how they are played
const LABELS_AT_ONCE = 200;

// The filters on the page, with the store categories that count for each. Some games only have the general ones:
// Counter-Strike 2 is just "Multi-player".
const LABELS = [
    { id: 'single', name: 'Single-Player', categories: [2] },
    { id: 'multi', name: 'Multiplayer', categories: [1, 9, 20, 24, 27, 36, 37, 38, 39, 47, 48, 49] },
    { id: 'coop', name: 'Co-op', categories: [9, 38, 39, 48] },
    { id: 'pvp', name: 'PvP', categories: [36, 37, 47, 49] },
    { id: 'lan', name: 'LAN', categories: [47, 48] },
    { id: 'screen', name: 'Shared Screen', categories: [24, 37, 39] },
    { id: 'mmo', name: 'MMO', categories: [20] },
];

const steam = module.exports = { LABELS, fetchDetails, updateLabels, fetchGames, updateGames, updateLater, outdated, popularGames, AT_ONCE };

// Someone's games as [{ id, name, recent }], or null when they are private. "recent" is whether they played it in the last two weeks.
async function fetchGames(steamID) {
    const query = new URLSearchParams({ key: process.env.AUTH_STEAM_API_KEY, steamid: steamID, include_appinfo: '1', include_played_free_games: '1', format: 'json' });
    const response = await fetch(`https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/?${query}`, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`Steam replied with status ${response.status}`); // without the address, as the key is in it
    const { response: library } = await response.json();
    if (!library || library.game_count === undefined) return null;
    return (library.games || []).map((game) => ({ id: game.appid, name: game.name || `Game ${game.appid}`, recent: game.playtime_2weeks > 0 }));
}

// One list is saved at a time, because each takes a transaction.
let saving = Promise.resolve();
function save(user_id, games) {
    const result = saving.then(() => db.sequelize.transaction(async (transaction) => {
        if (await db.DeletedUser.count({ where: { user_id }, transaction })) return; // while Steam was answering
        await db.OwnedGame.destroy({ where: { user_id }, transaction });
        if (games?.length) {
            await db.SteamGame.bulkCreate(games.map(({ id, name }) => ({ id, name })), { updateOnDuplicate: ['name'], transaction });
            await db.OwnedGame.bulkCreate(games.map(({ id, recent }) => ({ user_id, game_id: id, recent })), { ignoreDuplicates: true, transaction });
        }
        await db.SteamLibrary.upsert({ user_id, shared: Boolean(games), checked_at: new Date() }, { transaction });
    }));
    saving = result.catch(() => {});
    return result;
}

// Those among these users whose list is missing or old.
async function outdated(user_ids) {
    const rows = await db.SteamLibrary.findAll({ where: { user_id: user_ids } });
    const deleted = await db.DeletedUser.findAll({ where: { user_id: user_ids } });
    const fresh = new Set([...rows.filter((row) => Date.now() - row.checked_at < FRESH), ...deleted].map((row) => row.user_id));
    return db.User.findAll({ attributes: ['id', 'steamID'], where: { id: user_ids.filter((id) => !fresh.has(id)) }, order: [['id', 'ASC']] });
}

// Gets the lists of some users. When Steam fails for all of them, it is probably down, so that is an error.
// When it only fails for some, they keep the list they had, until the next day.
async function updateGames(users) {
    const failed = [];
    let problem;
    for (let i = 0; i < users.length; i += AT_ONCE) {
        await Promise.all(users.slice(i, i + AT_ONCE).map(async (user) => {
            let games;
            try {
                games = await steam.fetchGames(user.steamID);
            } catch (error) {
                failed.push(user);
                problem = error;
                return;
            }
            await save(user.id, games);
        }));
    }
    if (failed.length && failed.length === users.length) throw problem;
    for (const { id: user_id } of failed) {
        const [library] = await db.SteamLibrary.findOrCreate({ where: { user_id }, defaults: { shared: false } });
        await library.update({ checked_at: new Date() });
    }
}

// After a login. Nobody has to wait for it, and it doesn't matter much when it fails.
function updateLater(user_id) {
    outdated([user_id]).then(updateGames).catch((error) => console.error(`Steam games: ${error.message}`));
}

// Older games came out before they were on Steam, so the original date counts when there is one.
function releaseOf(release) {
    const seconds = release?.original_release_date || release?.steam_release_date;
    return seconds ? new Date(seconds * 1000) : null;
}

// What the store says about up to 200 games, as a Map of game ID to { categories, adult, released }. Leaves out games that aren't in the store any more.
async function fetchDetails(ids) {
    const input = { ids: ids.map((appid) => ({ appid })), context: { language: 'english', country_code: 'US' }, data_request: { include_release: true } };
    const response = await fetch(`https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?${new URLSearchParams({ input_json: JSON.stringify(input) })}`, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error(`The Steam store replied with status ${response.status}`);
    const items = (await response.json()).response?.store_items;
    if (!items) throw new Error('The Steam store sent no games');
    return new Map(items.filter((item) => item.success === 1).map((item) => [item.appid, {
        categories: item.categories?.supported_player_categoryids || [],
        adult: (item.content_descriptorids || []).some((number) => ADULT.includes(number)),
        released: releaseOf(item.release),
    }]));
}

// Gets how these games are played and when they came out, for those we don't know yet or haven't checked in a while.
async function updateLabels(ids) {
    const known = new Set((await db.SteamGameInfo.findAll({ where: { game_id: ids } })).filter((row) => Date.now() - row.checked_at < LABELS_FRESH).map((row) => row.game_id));
    const dated = new Set((await db.SteamGameRelease.findAll({ where: { game_id: ids } })).map((row) => row.game_id));
    const missing = ids.filter((id) => !known.has(id) || !dated.has(id));
    const parts = [];
    for (let i = 0; i < missing.length; i += LABELS_AT_ONCE) parts.push(missing.slice(i, i + LABELS_AT_ONCE));
    await Promise.all(parts.map(async (part) => {
        const details = await steam.fetchDetails(part);
        const checked_at = new Date();
        await db.SteamGameInfo.bulkCreate(part.map((id) => ({ game_id: id, categories: (details.get(id)?.categories || []).join(','), adult: details.get(id)?.adult ?? null, checked_at })), { updateOnDuplicate: ['categories', 'adult', 'checked_at'] });
        await db.SteamGameRelease.bulkCreate(part.map((id) => ({ game_id: id, released: details.get(id)?.released || null })), { updateOnDuplicate: ['released'] });
    }));
}

// What these users own, as totals only: { sharing, games: [{ id, name, owners, recent, labels, released }] }, most owned first.
// Only staff get everything. Others don't see adult games, or ones the store doesn't know, because some of them are under 18.
// They also don't see games of just one person, as people could start guessing who that is.
async function popularGames(user_ids, forStaff, most = 1000) {
    const sharing = await db.SteamLibrary.count({ where: { user_id: user_ids, shared: true } });
    const { fn, col } = db.sequelize.constructor;
    const rows = (await db.OwnedGame.findAll({
        attributes: ['game_id', [fn('COUNT', col('id')), 'owners'], [fn('SUM', col('recent')), 'players']],
        where: { user_id: user_ids },
        group: ['game_id'],
        raw: true,
    })).filter((row) => forStaff || row.owners > 1);
    // The most owned ones, and also those that were played most lately.
    const top = (key) => [...rows].sort((a, b) => b[key] - a[key] || b.owners - a.owners).slice(0, most);
    const shown = [...new Set([...top('owners'), ...top('players').filter((row) => row.players > 0)])];
    const ids = shown.map((row) => row.game_id);
    // Without the store, the list still works. Only the filters miss some games.
    await updateLabels(ids).catch((error) => console.error(`Steam games: ${error.message}`));
    const details = new Map((await db.SteamGameInfo.findAll({ where: { game_id: ids } })).map((row) => [row.game_id, { categories: row.categories.split(',').map(Number), adult: row.adult }]));
    const labelsOf = (id) => LABELS.filter((label) => label.categories.some((number) => details.get(id)?.categories.includes(number))).map((label) => label.id);
    const releases = new Map((await db.SteamGameRelease.findAll({ where: { game_id: ids } })).map((row) => [row.game_id, row.released]));
    const names = new Map((await db.SteamGame.findAll({ where: { id: ids } })).map((game) => [game.id, game.name]));
    return { sharing, games: shown.filter((row) => forStaff || details.get(row.game_id)?.adult === false).map((row) => ({ id: row.game_id, name: names.get(row.game_id), owners: row.owners, recent: row.players, labels: labelsOf(row.game_id), released: releases.get(row.game_id) || null })) };
}
