const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, db } = require('./helpers');

let app;
test.before(async () => { app = await startApp(); });
test.after(() => app.close());

test("the card on the seating chart shows someone's tournaments and caffeine at this event only", async () => {
    const event = await db.Gathering.create({ name: 'LAN', visible: true, date_start: new Date(), date_stop: new Date(Date.now() + 86400000) });
    const old = await db.Gathering.create({ name: 'Old', visible: false, date_start: new Date(1), date_stop: new Date(2) });
    const user = await db.User.create({ name: 'Someone', steamID: '1' });
    const join = async (gathering, name, visible) => {
        const tournament = await db.Tournament.create({ gathering_id: gathering.id, name, kind: 'single', team_size: 2, visible, started: false, date_start: new Date() });
        const team = await db.TournamentTeam.create({ tournament_id: tournament.id, name: 'Reds', captain_id: user.id, disabled: false, join_password: 'hash' });
        await db.TournamentPlayer.create({ tournament_id: tournament.id, team_id: team.id, user_id: user.id });
        return tournament;
    };
    const cup = await join(event, 'Cup', true);
    await join(event, 'Hidden', false);
    await join(old, 'Old Cup', true);
    const drink = (gathering, name, quantity, mg) => db.CaffeineEntry.create({ gathering_id: gathering.id, user_id: user.id, drink_id: 1, name, oz: 12, quantity, mg });
    await drink(event, 'Cola', 2, 68);
    await drink(event, 'Tea', 1, 47);
    await drink(old, 'Coffee', 9, 900);

    const guest = await app.visitor();
    const card = async (id) => JSON.parse((await guest(`/api/seating/people/${id}`)).text);
    assert.deepEqual(await card(user.id), {
        tournaments: [{ id: cup.id, name: 'Cup', unofficial: false, team: 'Reds', captain: true, result: { text: 'Signed up' } }],
        caffeine: { mg: 115, drinks: 3, favorite: 'Cola' },
        computers: [], logInForComputers: false,
    });
    assert.deepEqual(await card(999), { tournaments: [], caffeine: null, computers: [], logInForComputers: false });
    assert.equal((await guest('/api/seating/people/abc')).status, 404);
});
