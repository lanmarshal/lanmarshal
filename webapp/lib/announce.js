// Posts a message in Discord when someone buys something, with every webhook on the Settings page for this kind of sale.
const db = require('../routes/database');
const { live } = require('./paypal');
const settings = require('./settings');
const { forSales, post } = require('./sales_webhooks');

const titles = [
    '🎮 A new challenger approaches!',
    '🎉 Player has entered the lobby!',
    '🔥 Another one joins the party!',
    '🕹️ Insert coin... coin accepted!',
    '⚔️ Your party just got stronger!',
    '🏆 Achievement unlocked: Going to the LAN!',
    '📦 Loot acquired!',
    '🚀 GLHF! Someone is gearing up!',
];

// Only the Steam name is used. The buyer's real name and address from PayPal must never be posted.
function saleMessage({ user, lines, total, due }) {
    const count = (list) => list.reduce((sum, line) => sum + line.quantity, 0);
    const tickets = count(lines.filter((line) => line.isTicket));
    const others = count(lines.filter((line) => !line.isTicket));

    const fields = [];
    if (tickets) fields.push({ name: '🎟️ Tickets', value: String(tickets), inline: true });
    if (others) fields.push({ name: '🛒 Items', value: String(others), inline: true });
    fields.push({ name: due ? '💰 Pays at the door' : '💰 Grand total', value: `$${Number(total).toFixed(2)}`, inline: true });

    const author = { name: String(user.name || 'Mystery gamer').slice(0, 256) };
    if (/^\d+$/.test(user.steamID || '')) author.url = `https://steamcommunity.com/profiles/${user.steamID}`;
    if (/^https:\/\//.test(user.steamAvatar || '')) author.icon_url = user.steamAvatar;

    const embed = {
        author,
        title: titles[Math.floor(Math.random() * titles.length)],
        description: `${due ? 'Just reserved' : 'Just picked up'}:\n${lines.map((line) => `**${line.quantity} ×** ${line.name}`).join('\n')}`.slice(0, 4000),
        color: parseInt(settings.current().accent.slice(1), 16),
        fields,
    };
    if (!live && !due) embed.footer = { text: 'Test purchase. No real money was spent.' };
    return { embeds: [embed], allowed_mentions: { parse: [] } };
}

// Returns an error message, or null. Never throws, because a problem with Discord must not affect the buyer's order.
async function announceSale(order, total) {
    try {
        const hooks = await forSales();
        if (!hooks.length) return 'There is no Discord webhook for sales in Settings';
        const user = await db.User.findByPk(order.user_id);
        if (!user) return 'The buyer no longer exists';
        const lines = [];
        for (const { item_id, quantity } of await db.StoreOrderDetailLine.findAll({ where: { order_id: order.id }, order: [['id', 'ASC']] })) {
            const item = await db.StoreItem.findByPk(item_id);
            lines.push({ quantity, name: item?.name || 'Something mysterious', isTicket: Boolean(item?.is_seat) });
        }
        const due = await db.StoreOrderDoor.count({ where: { order_id: order.id, paid_at: null } }) > 0;
        const message = saleMessage({ user, lines, total, due });
        const sent = await Promise.all(hooks.map((hook) => post(hook, message, `order ${order.id}`)));
        const failed = hooks.filter((hook, i) => !sent[i]).map((hook) => hook.name);
        if (!failed.length) return null;
        return `Discord did not accept the announcement${hooks.length > 1 ? ` for ${failed.join(', ')}` : ''}`;
    } catch (error) {
        console.error(`Could not announce order ${order.id} in Discord: ${error.name}`);
        return 'The announcement could not be made';
    }
}

module.exports = { announceSale, saleMessage };
