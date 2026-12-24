const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, db } = require('./helpers');

const day = 86400000;
const from = (days) => ({ date_start: new Date(Date.now() + days * day), date_stop: new Date(Date.now() + (days + 2) * day) });
let app, me, friend, events, room, order;

test.before(async () => {
    app = await startApp();
    me = await db.User.create({ name: 'Me <b>', steamID: '1' });
    friend = await db.User.create({ name: 'Friend', steamID: '2' });
    const make = (name, days, visible) => db.Gathering.create({ name, visible, ...from(days) });
    events = {
        attended: await make('Went There', -400, false),
        missed: await make('Stayed Home', -300, false),
        oldSeat: await make('Long Ago', -900, false),
        helped: await make('Helped Out', -200, false),
        never: await make('Not Mine', -100, false),
        planned: await make('Secret Plan', 300, false),
        live: await make('Next LAN', 30, true),
    };
    room = await db.SeatingRoom.create({ gathering_id: events.live.id, name: 'Main Hall' });
    const ticket = (event, checked_in, user = me) => db.GatheringTicket.create({ user_id: user.id, gathering_id: events[event].id, checked_in });
    await ticket('attended', true);
    await ticket('missed', false);
    await ticket('never', true, friend);
    await ticket('planned', false);
    const seated = await ticket('live', false);
    await ticket('live', false);
    await db.SeatingSeatUsers.create({ gathering_id: events.live.id, room_id: room.id, x: 3, y: 4, ticket_id: seated.id, user_id: me.id });
    await db.SeatingSeatUsers.create({ gathering_id: events.oldSeat.id, room_id: 99, x: 1, y: 1, ticket_id: 9999, user_id: me.id });
    await db.GatheringStaff.create({ gathering_id: events.helped.id, user_id: me.id });
    const item = await db.StoreItem.create({ gathering_id: events.live.id, name: 'Weekend Ticket', is_seat: true });
    order = await db.StoreOrder.create({ user_id: me.id, gathering_id: events.live.id, paid: true, payment_type: 'paypal', total: 120, paid_date: new Date() });
    await db.StoreOrderDetailLine.create({ order_id: order.id, item_id: item.id, quantity: 2, options: '{}' });
    await db.StoreRefund.create({ order_id: order.id, paypal_id: 'R', status: 'completed', cents: 6000 });
    await db.StoreOrder.create({ user_id: me.id, gathering_id: events.live.id, paid: false, total: 777 });
    await db.StoreOrder.create({ user_id: me.id, gathering_id: events.attended.id, paid: true, total: 45, paid_date: new Date() });
});
test.after(() => app.close());

const login = (user) => app.visitor({ siteUID: user.id, steamID: user.steamID, steamHandle: user.name });

test('the profile lists past and upcoming events', async () => {
    const { text } = await (await login(me))('/profile');
    const [, upcoming, orders, past, oldOrders] = text.split(/<h4[^>]*>(?:Coming Up|Orders|Past Events|Past Orders)<\/h4>/);
    assert.match(upcoming, /Next LAN/);
    assert.match(upcoming, /Main Hall, 3 x 4/);
    assert.match(upcoming, /No seat picked yet/);
    assert.doesNotMatch(text, /Secret Plan|Not Mine|<b>/);

    assert.deepEqual(['Helped Out', 'Stayed Home', 'Went There', 'Long Ago'].map((name) => past.indexOf(name) > 0), [true, true, true, true]);
    assert.ok(past.indexOf('Helped Out') < past.indexOf('Long Ago')); // newest first
    const row = (name) => past.split('<li').find((part) => part.includes(name));
    assert.match(row('Went There'), /Attended/);
    assert.match(row('Long Ago'), /Attended/);
    assert.match(row('Stayed Home'), /Had a ticket/);
    assert.match(row('Helped Out'), /Staff/);
    assert.match(text, /profile-attended">3</);
    assert.match(text, /profile-tickets">2</);

    assert.match(orders, /2 × Weekend Ticket/);
    assert.match(orders, /\$120\.00/);
    assert.match(orders, /\$60\.00 refunded/);
    assert.doesNotMatch(orders, /777|\$45/);
    assert.match(oldOrders, /Went There[\s\S]*\$45\.00/);
    assert.doesNotMatch(oldOrders, /\$120/);
});

test('receipts are only for their buyer', async () => {
    const mine = await (await login(me))(`/store/receipt/${order.id}`);
    assert.match(mine.text, /\$120\.00/);
    for (const visit of [await login(friend), await app.visitor()]) {
        assert.equal((await visit(`/store/receipt/${order.id}`)).location, '/profile');
    }
    assert.equal((await (await app.visitor())('/profile')).location, '/');
});

test('someone new sees an empty profile', async () => {
    const { text } = await (await login(friend))('/profile');
    assert.match(text, /don't have a ticket for an upcoming event/);
    assert.match(text, /haven't bought anything yet/);
});

test('the profile keeps the tournaments someone played in, and how they did', async () => {
    const play = async (event, name, changes, winner) => {
        const tournament = await db.Tournament.create({ gathering_id: events[event].id, name, kind: 'single', team_size: 2, visible: true, started: true, date_start: new Date(), ...changes });
        const { started } = tournament;
        const team = (teamName, captain, seed) => db.TournamentTeam.create({ tournament_id: tournament.id, name: teamName, captain_id: captain.id, disabled: false, seed: started ? seed : null });
        const [mine, other] = [await team(`${name} mine`, me, 0), await team(`${name} other`, friend, 1)];
        await db.TournamentPlayer.create({ tournament_id: tournament.id, team_id: mine.id, user_id: me.id });
        await db.TournamentPlayer.create({ tournament_id: tournament.id, team_id: other.id, user_id: friend.id });
        if (winner) await db.TournamentResult.create({ tournament_id: tournament.id, match: 1, score1: winner === 'me' ? 2 : 0, score2: 1 });
        return tournament;
    };
    const old = await play('attended', 'Old Cup', {}, 'me');
    await play('attended', 'Stopped Cup', {});
    await play('attended', 'Never Cup', { started: false });
    await play('live', 'Lost Cup', {}, 'friend');
    await play('live', 'Now Cup', {});
    const next = await play('live', 'Next Cup', { started: false });
    await play('live', 'Hidden Cup', { visible: false });
    await play('planned', 'Secret Cup', {});

    const visit = await app.visitor({ siteUID: me.id, steamID: '1' });
    const { text } = await visit('/profile');
    const result = (name) => text.slice(text.indexOf(`${name} mine`)).match(/<span class="badge text-bg-(?:success|secondary)">([^<]*)</)[1];
    assert.deepEqual(['Old Cup', 'Stopped Cup', 'Never Cup', 'Lost Cup', 'Now Cup', 'Next Cup'].map(result), ['🏆 Won', 'Not finished', 'Never started', 'Second place', 'In progress', 'Signed up']);
    assert.doesNotMatch(text, /Hidden Cup|Secret Cup|Cup other/);
    const [current, past] = text.slice(text.indexOf('>Tournaments</h4>'), text.indexOf('id="my_data"')).split('>Past Tournaments</h4>');
    assert.ok(/Lost Cup/.test(current) && !/Old Cup/.test(current) && /Old Cup/.test(past) && !/Lost Cup/.test(past));
    assert.ok(text.includes(`href="/tournaments/${next.id}"`)); // this event's have a page
    assert.ok(text.includes(`href="/tournaments/${old.id}"`)); // and so do those of past events
});

test('the profile keeps the caffeine log of every event', async () => {
    const visit = await app.visitor({ siteUID: me.id, steamID: '1' });
    assert.match((await visit('/profile')).text, /is kept here/);
    const drink = (event, name, quantity, mg, user = me) => db.CaffeineEntry.create({ gathering_id: events[event].id, user_id: user.id, drink_id: 1, name, oz: 12, quantity, mg });
    await drink('attended', 'Cola', 1, 34);
    await drink('live', 'Cola', 2, 68);
    await drink('live', 'BAWLS', 1, 1064);
    await drink('live', 'Not My Tea', 1, 5, friend);
    await drink('planned', 'Secret Brew', 1, 5);
    const { text } = await visit('/profile');
    assert.match(text, /1,166 mg in 4 drinks over all events\. Favorite: Cola/);
    assert.match(text, /Next LAN<\/strong> · 1132 mg, 3 drinks/);
    assert.match(text, /Went There<\/strong> · 34 mg, 1 drink</);
    assert.doesNotMatch(text, /Not My Tea|Secret Brew/);
    const [current, past] = text.split('>Past Caffeine Logs</h4>');
    assert.ok(/1132 mg/.test(current) && !/34 mg, 1 drink/.test(current) && /34 mg, 1 drink/.test(past));
});
