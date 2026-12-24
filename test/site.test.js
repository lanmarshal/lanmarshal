const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startApp, db } = require('./helpers');

let app, gathering, alice, bob, room, ticket;

test.before(async () => {
    app = await startApp();
    gathering = await db.Gathering.create({ name: 'LAN', visible: true, date_start: new Date(), date_stop: new Date() });
    alice = await db.User.create({ name: 'Alice </script>', steamID: '1' });
    bob = await db.User.create({ name: 'Bob', steamID: '2' });
    room = await db.SeatingRoom.create({ gathering_id: gathering.id, name: 'Main', ticket_item_id: 5, room_height: 9, room_width: 9 });
    for (const [x, staff] of [[0, false], [1, false], [2, true]]) {
        await db.SeatingSeats.create({ gathering_id: gathering.id, room_id: room.id, x, y: 0, sittable: true, staff, reserved_password: 'secret-pw' });
    }
    ticket = await db.GatheringTicket.create({ user_id: alice.id, gathering_id: gathering.id, item_id: 5 });
});
test.after(() => app.close());

const as = (user, extra = {}) => app.visitor({ siteUID: user.id, steamID: user.steamID, steamHandle: 'x', ...extra });
const superAdmin = () => as(bob, { isSuperAdmin: true, isAdmin: true, isStaff: true });
const sit = (x, ticketID, password) => ['/api/seating', { json: { action: 'takeSeat', room_id: room.id, x, y: 0, ticket_id: ticketID, password } }];

test('every page loads and its scripts have valid syntax', async () => {
    await db.GatheringNews.create({ gathering_id: gathering.id, title: 'Hi', article: '<p>x</p><script></script>', visible: true });
    const admin = await superAdmin();
    const item = await db.StoreItem.create({ gathering_id: gathering.id, name: 'Page </script>', base_price: 5, quantity_start: 1, quantity_left: 1 });
    await db.StoreItemPricing.create({ item_id: item.id, item_count: 2, price: 4 });
    await db.StoreItemAddon.create({ item_id: item.id, name: 'Extra', price: 1, quantity_start: 1, quantity_left: 1, quantity_limit: 1 });
    await admin('/seating/manage_activate');
    const pages = ['/', '/join_us', '/store', '/seating', '/sponsors', '/gallery', '/schedule', '/caffeine', '/tournaments', '/screen'];
    const adminPages = ['/profile', '/admin/news', '/admin/sponsors', '/admin/checkin', '/admin/schedule', '/admin/caffeine', '/admin/tournaments', '/admin/links', '/admin/sales', '/admin/users', '/admin/policy', '/games', '/admin/gathering', '/admin/waiver',
        '/admin/store', '/admin/store/new', `/admin/store/${item.id}`,
        `/admin/gathering/${gathering.id}`, `/admin/gathering/admins/${gathering.id}`, `/admin/gathering/staff/${gathering.id}`];
    const guest = await app.visitor();
    process.env.LIVE_DISCORD_SERVER_ID = '900000000000000001'; // or there is no page about Discord
    for (const [visit, list] of [[guest, pages], [admin, [...pages, ...adminPages]]]) {
        for (const page of list) {
            const { status, text } = await visit(page);
            assert.equal(status, 200, page);
            for (const [, code] of text.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) {
                assert.doesNotThrow(() => new vm.Script(code), page);
            }
        }
    }
    delete process.env.LIVE_DISCORD_SERVER_ID;
    for (const page of adminPages) assert.equal((await guest(page)).location, '/', page);
    await Promise.all([item.destroy(), db.StoreItemPricing.destroy({ where: { item_id: item.id } }), db.StoreItemAddon.destroy({ where: { item_id: item.id } })]);
});

test('files from npm packages are served', async () => {
    const guest = await app.visitor();
    const layout = fs.readFileSync(path.join(__dirname, '../webapp/views/layouts/main.handlebars'), 'utf8');
    const urls = [...layout.matchAll(/(?:src|href)="(\/[^"]+\.(?:js|css))"/g)].map((match) => match[1]);
    assert.ok(urls.length > 5);
    for (const url of [...urls, '/jodit/es2021/jodit.min.js', '/jodit/es2021/jodit.min.css']) {
        assert.equal((await guest(url)).status, 200, url);
    }
});

test('seating page keeps private details private', async () => {
    const { text } = await (await as(bob))('/seating');
    assert.doesNotMatch(text, /"steamID"|"superAdmin"|secret-pw/);
});

test('seats need a matching ticket and must be free', async () => {
    const a = await as(alice);
    const b = await as(bob);
    assert.match((await b(...sit(0, ticket.id))).text, /You need a ticket/);
    assert.match((await a(...sit(2, ticket.id))).text, /for staff/);
    assert.match((await a(...sit(9, ticket.id))).text, /not a seat/);
    assert.equal((await a(...sit(0, ticket.id))).status, 200);
    assert.equal((await a(...sit(1, ticket.id))).status, 200);
    assert.equal(await db.SeatingSeatUsers.count(), 1); // moved, not duplicated

    const bobTicket = await db.GatheringTicket.create({ user_id: bob.id, gathering_id: gathering.id, item_id: 5 });
    assert.match((await b(...sit(1, bobTicket.id))).text, /already sitting/);
    await b(`/seating?standFromSteat=true&standFromSteatTicket=1&standFromSteatRoom=${room.id}&standFromSteatX=1&standFromSteatY=0`);
    assert.equal(await db.SeatingSeatUsers.count(), 1);
});

test('transferring a ticket moves the seat too', async () => {
    const transfer = { json: { action: 'transferTicket', ticket_id: ticket.id, user_id: bob.id } };
    assert.equal((await (await app.visitor())('/api/seating', transfer)).status, 400);
    assert.equal((await (await as(alice))('/api/seating', transfer)).status, 200);
    const seat = await db.SeatingSeatUsers.findOne({ where: { ticket_id: ticket.id } });
    assert.deepEqual([seat.user_id, seat.user_steamid], [String(bob.id), '2']);
});

test('a reserved seat needs its password and a ticket until the date passes', async () => {
    const tomorrow = () => new Date(Date.now() + 24 * 60 * 60 * 1000);
    const reserve = (values) => ({ json: { action: 'reserveSeat', room_id: room.id, x: 0, y: 0, password: 'open sesame', expires: tomorrow(), ...values } });
    const seat = await db.SeatingSeats.findOne({ where: { room_id: room.id, x: 0 } });
    const own = await db.GatheringTicket.create({ user_id: alice.id, gathering_id: gathering.id, item_id: 5 });
    const a = await as(alice);
    const b = await as(bob);

    assert.equal((await a('/api/seating', reserve())).status, 403);
    for (const role of ['isStaff', 'isAdmin', 'isSuperAdmin']) {
        assert.equal((await (await as(bob, { [role]: true }))('/api/seating', reserve())).status, 200, role);
    }
    const staff = await as(bob, { isStaff: true });
    for (const bad of [{ password: '' }, { password: ' ' }, { password: 5 }, { expires: '' }, { expires: new Date(0) }, { x: 9 }]) {
        assert.equal((await staff('/api/seating', reserve(bad))).status, 400, JSON.stringify(bad));
    }

    await seat.reload();
    assert.doesNotMatch(seat.reserved_password, /sesame/);
    const page = (await a('/seating')).text;
    assert.match(page, /"reserved":true/);
    assert.ok(!page.includes(seat.reserved_password) && !page.includes('reserved_password"'));

    assert.match((await a(...sit(0, own.id))).text, /needs a password/);
    assert.match((await a(...sit(0, own.id, 'wrong'))).text, /not correct/);
    assert.match((await b(...sit(0, own.id, 'open sesame'))).text, /need a ticket/);
    assert.equal((await a(...sit(0, own.id, 'open sesame'))).status, 200);

    // Once the date passes, or staff remove the password, only the ticket is needed.
    const leave = () => db.SeatingSeatUsers.destroy({ where: { ticket_id: own.id } });
    await leave();
    await seat.update({ reserved_password_exipres: new Date(Date.now() - 1000) });
    assert.doesNotMatch((await a('/seating')).text, /"reserved":true/);
    assert.equal((await a(...sit(0, own.id))).status, 200);
    await leave();
    await staff('/api/seating', reserve());
    assert.equal((await a('/api/seating', { json: { action: 'unreserveSeat', room_id: room.id, x: 0, y: 0 } })).status, 403);
    await staff('/api/seating', { json: { action: 'unreserveSeat', room_id: room.id, x: 0, y: 0 } });
    assert.equal((await a(...sit(0, own.id))).status, 200);
});

test('staff can reserve several seats together, or none if one is wrong', async () => {
    const [here, elsewhere] = [gathering.id, gathering.id + 1].map((gathering_id) => ({ gathering_id, name: 'Group', room_height: 9, room_width: 9 }));
    const rooms = [await db.SeatingRoom.create(here), await db.SeatingRoom.create(here), await db.SeatingRoom.create(elsewhere)];
    for (const { id, gathering_id } of rooms) await db.SeatingSeats.create({ gathering_id, room_id: id, x: 0, y: 0, sittable: true, staff: false });
    const place = ({ id }, x = 0) => ({ room_id: id, x, y: 0 });
    const both = [place(rooms[0]), place(rooms[1])];
    const send = (action, seats) => ({ json: { action, seats, password: 'clan', expires: new Date(Date.now() + 60000) } });
    const reserved = () => db.SeatingSeats.count({ where: { room_id: rooms.map(({ id }) => id), reserved: true } });

    const staff = await as(bob, { isStaff: true });
    assert.equal((await (await as(alice))('/api/seating', send('reserveSeat', both))).status, 403);
    for (const bad of [[], [null], [...both, place(rooms[0], 5)], [...both, place(rooms[2])]]) {
        assert.equal((await staff('/api/seating', send('reserveSeat', bad))).status, 400, JSON.stringify(bad));
    }
    assert.equal(await reserved(), 0);

    assert.equal((await staff('/api/seating', send('reserveSeat', both))).status, 200);
    assert.equal(await reserved(), 2);
    const a = await as(alice);
    const take = (password) => a('/api/seating', { json: { action: 'takeSeat', ...both[1], password } });
    assert.match((await take('wrong')).text, /not correct/);
    assert.equal((await take('clan')).status, 200);

    assert.equal((await staff('/api/seating', send('unreserveSeat', both))).status, 200);
    assert.equal(await reserved(), 0);
    assert.doesNotMatch((await a('/seating')).text, /class="reserve-start/);
    assert.match((await staff('/seating')).text, /class="reserve-start/);
});

test('events can be edited and deleted safely', async () => {
    const event = await db.Gathering.create({ name: 'The "Big" <LAN>', visible: false, date_start: new Date(), date_stop: new Date(), createdAt: new Date(0) });
    const admin = await superAdmin();
    const page = (await admin(`/admin/gathering/${event.id}`)).text;
    assert.match(page, /value="The &quot;Big&quot; &lt;LAN&gt;"/);
    assert.doesNotMatch(page, /value="1" selected/); // hidden
    assert.equal((await admin('/admin/gathering/99999')).location, '/admin/gathering');

    const exists = () => db.Gathering.findByPk(event.id);
    const remove = `/admin/gathering/delete/${event.id}`;
    await admin(remove); // following a link does nothing
    await (await as(alice, { isAdmin: true, isStaff: true }))(remove, { method: 'POST' });
    assert.ok(await exists());
    assert.equal((await admin(remove, { method: 'POST' })).location, '/admin/gathering');
    assert.equal(await exists(), null);
});

test('super admins choose admins and staff', async () => {
    const admin = await superAdmin();
    const send = async (visit, values) => visit('/api/admin/gathering', { json: { gathering_id: gathering.id, ...values } });
    for (const [kind, model] of [['Admin', db.GatheringAdmin], ['Staff', db.GatheringStaff]]) {
        const add = { action: `add${kind}`, user_id: alice.id };
        const count = () => model.count({ where: { user_id: alice.id, gathering_id: gathering.id } });
        assert.equal((await send(await as(alice, { isAdmin: true, isStaff: true }), add)).status, 403);
        assert.equal((await send(admin, { ...add, user_id: 9999 })).status, 400);
        assert.equal((await send(admin, { action: 'other', user_id: alice.id })).status, 400);
        const { [`new${kind}`]: id } = JSON.parse((await send(admin, add)).text);
        await send(admin, add); // twice makes no difference
        assert.equal(await count(), 1);
        // The role works, and stops working, without logging in again.
        const visit = await as(alice);
        assert.equal((await visit('/admin/checkin')).status, 200);
        assert.equal((await visit('/admin/sales')).status, kind === 'Admin' ? 200 : 302);
        assert.match((await admin(`/admin/gathering/${kind === 'Admin' ? 'admins' : 'staff'}/${gathering.id}`)).text, new RegExp(`"id":${id},"user_id":${alice.id}`));
        await send(admin, { action: `delete${kind}`, user_id: id });
        assert.equal(await count(), 0);
        assert.equal((await visit('/admin/checkin')).status, 302);
    }
});

test('staff can move people and transfer their tickets, at their own gathering', async () => {
    const make = (values) => db.SeatingRoom.create({ gathering_id: gathering.id, name: 'R', room_height: 9, room_width: 9, ticket_item_id: 8, ...values });
    const [from, other, elsewhere] = [await make(), await make({ ticket_item_id: 9 }), await make({ gathering_id: gathering.id + 1 })];
    for (const { id, gathering_id } of [from, other, elsewhere]) {
        for (const y of [0, 1]) await db.SeatingSeats.create({ gathering_id, room_id: id, x: 0, y, sittable: true, staff: false });
    }
    const theirs = await db.GatheringTicket.create({ user_id: alice.id, gathering_id: gathering.id, item_id: 8 });
    const foreign = await db.GatheringTicket.create({ user_id: alice.id, gathering_id: gathering.id + 1, item_id: 8 });
    const seated = await db.SeatingSeatUsers.create({ gathering_id: gathering.id, room_id: from.id, x: 0, y: 0, ticket_id: theirs.id, user_id: String(alice.id) });
    const move = (values) => ({ json: { action: 'moveSomeone', room_id: from.id, x: 0, y: 0, user_id: alice.id, to_room_id: from.id, to_x: 0, to_y: 1, ...values } });
    const transfer = (id, to) => ({ json: { action: 'transferTicket', ticket_id: id, user_id: to } });

    const plain = await as(bob);
    assert.equal((await plain('/api/seating', move())).status, 403);
    assert.equal((await plain('/api/seating', transfer(theirs.id, bob.id))).status, 400);

    const staff = await as(bob, { isStaff: true });
    assert.match((await staff('/api/seating', move({ to_y: 0 }))).text, /already sitting/);
    assert.match((await staff('/api/seating', move({ to_room_id: other.id }))).text, /different ticket/);
    assert.match((await staff('/api/seating', move({ to_room_id: elsewhere.id }))).text, /not a seat/);
    assert.match((await staff('/api/seating', move({ user_id: bob.id }))).text, /no longer in that seat/);
    assert.equal((await staff('/api/seating', move())).status, 200);
    await seated.reload();
    assert.deepEqual([seated.y, seated.ticket_id, seated.user_id], [1, theirs.id, String(alice.id)]);

    assert.equal((await staff('/api/seating', transfer(foreign.id, bob.id))).status, 400);
    assert.equal((await staff('/api/seating', transfer(theirs.id, bob.id))).status, 200);
    assert.equal((await theirs.reload()).user_id, bob.id);
    assert.equal((await seated.reload()).user_id, String(bob.id));
    await Promise.all([theirs, foreign, seated].map((row) => row.destroy())); // later tests count Bob's tickets
});

test('finding someone to transfer a ticket to', async () => {
    const find = async (visit, search, except = '') => {
        const { status, text } = await visit(`/api/seating/people?${new URLSearchParams({ search, except })}`);
        return { status, ...JSON.parse(text) };
    };
    assert.equal((await find(await app.visitor(), alice.name)).status, 403);
    const a = await as(alice);
    const { people } = await find(a, bob.name.toUpperCase());
    assert.deepEqual(people.map((person) => Object.keys(person).sort()), [['id', 'name', 'steamAvatar', 'steamID']]);
    assert.equal(people[0].id, bob.id);
    assert.deepEqual((await find(a, bob.name, bob.id)).people, []);
    assert.deepEqual((await find(a, 'b')).people, []);

    const crowd = await db.User.bulkCreate(Array.from({ length: 10 }, (_, i) => ({ name: `Crowd ${i}`, steamID: `9${i}` })));
    const found = await find(a, 'crowd');
    assert.deepEqual([found.people.length, found.more], [8, 2]);
    await db.User.destroy({ where: { id: crowd.map(({ id }) => id) } });
});

test('rooms can only be edited by super admins', async () => {
    const form = () => { const data = new URLSearchParams({ newRoomTemplate: 'true', room_name: 'T', room_height: '9', room_width: '9' }); return { form: data }; };
    await (await as(alice))('/seating', form());
    assert.equal(await db.SeatingRoomTemplate.count(), 0);
    const admin = await superAdmin();
    const { location } = await admin('/seating', form());
    const template = await db.SeatingRoomTemplate.findOne();
    assert.equal(location, `/seating?edit_template=${template.id}`);
    await admin('/api/seating', { json: { action: 'staff', type: 'template', room_id: template.id, row: 1, col: 1 } });
    const editor = (await admin(location)).text;
    assert.match(editor, /id="edit_room_grid"/);
    assert.match(editor, /const templateSeats = \[\{/);

    const press = (name, id) => ({ form: new URLSearchParams({ [name]: 'true', room_id: id }) });
    const copies = () => db.SeatingRoom.count({ where: { name: 'T' } });
    await (await as(alice))('/seating', press('templateToRoom', template.id));
    assert.equal(await copies(), 0);
    await admin('/seating', press('templateToRoom', template.id));
    const copy = await db.SeatingRoom.findOne({ where: { name: 'T' } });
    assert.equal((await db.SeatingSeats.findOne({ where: { room_id: copy.id } })).staff, true);

    // Changing seats, but not those of another event.
    const seats = () => db.SeatingSeats.count({ where: { room_id: copy.id } });
    const change = (action, x) => admin('/api/seating', { json: { action, room_id: copy.id, x, y: 0 } });
    assert.equal((await change('SAmakeSeat', 0)).status, 200);
    assert.equal(await seats(), 2);
    await copy.update({ gathering_id: gathering.id + 1 });
    assert.equal((await change('SAdeleteSeat', 0)).status, 400);
    await admin('/seating', press('deleteActiveRoom', copy.id));
    assert.deepEqual([await seats(), await copies()], [2, 1]);
    await copy.update({ gathering_id: gathering.id });

    // Following a link never deletes anything.
    await admin(`/seating?delete_active_room=${copy.id}&delete_template=${template.id}`);
    await (await as(alice))('/seating', press('deleteActiveRoom', copy.id));
    assert.equal(await copies(), 1);
    await admin('/seating', press('deleteActiveRoom', copy.id));
    await admin('/seating', press('deleteRoomTemplate', template.id));
    assert.deepEqual([await seats(), await copies(), await db.SeatingRoomTemplate.count()], [0, 0, 0]);
});

test('a room ticket is picked from the seat items of this gathering', async () => {
    const make = (name, values) => db.StoreItem.create({ name, gathering_id: gathering.id, is_seat: true, ...values });
    const seat = await make('Seat item');
    const everywhere = await make('Everywhere item', { gathering_id: 0 });
    await make('Shirt item', { is_seat: false });
    await make('Other LAN item', { gathering_id: gathering.id + 1 });
    const own = await db.SeatingRoom.create({ gathering_id: gathering.id, name: 'Tickets', room_height: 9, room_width: 9 });

    const admin = await superAdmin();
    await admin('/seating/manage_activate');
    const picker = async () => {
        const { text } = await admin('/seating');
        const form = text.split(`id="room_form_${own.id}"`)[1].split('</form>')[0];
        return [...form.matchAll(/<option value="(\d*)" *(selected)?>([^<]*)</g)].map(([, id, selected, label]) => ({ id, selected: !!selected, label }));
    };
    const save = (id) => admin('/seating', { form: new URLSearchParams({ editActiveRoom: 'true', room_id: own.id, room_name: 'Tickets', room_ticket: id }) });

    const options = await picker();
    const labels = options.map((option) => option.label);
    assert.ok(labels.includes(seat.name) && labels.includes(everywhere.name));
    assert.ok(!labels.includes('Shirt item') && !labels.includes('Other LAN item'));
    assert.ok(options.every((option) => !option.selected));

    await save(seat.id);
    assert.deepEqual((await picker()).filter((option) => option.selected).map((option) => option.label), ['Seat item']);
    await seat.update({ is_seat: false });
    assert.match((await picker()).find((option) => option.selected).label, /not a seat item/);
    await save('');
    assert.equal((await own.reload()).ticket_item_id, null);
});

test('event dates keep their exact time and are never guessed', async () => {
    const admin = await superAdmin();
    const guest = await app.visitor();
    const { id } = await db.Gathering.findOne({ order: [['createdAt', 'DESC']] });
    const save = (start) => admin(`/admin/gathering/${id}`, { form: new URLSearchParams({ save_item_name: 'LAN', save_item_visible: '1', save_item_date_start: start, save_item_date_stop: '2027-03-02T23:00:00.000Z' }) });
    await save('2027-03-01T10:00:00-05:00');
    assert.match((await guest('/')).text, /datetime="2027-03-01T15:00:00.000Z"/); // also: visitors see edits right away
    for (const unclear of ['2027-03-01T10:00', '2027-03-01', 'soon']) assert.equal((await save(unclear)).status, 400, unclear);
    assert.equal((await db.Gathering.findByPk(id)).date_start.toISOString(), '2027-03-01T15:00:00.000Z');
});

test('news can be added, scheduled, edited and deleted', async () => {
    const admin = await superAdmin();
    const guest = await app.visitor();
    await admin('/api/news', { json: { action: 'addNews', title: 'Launch', article: 'x', visible: '1', date_start: '', date_stop: '' } });
    assert.match((await guest('/')).text, /Launch/);
    const { id } = await db.GatheringNews.findOne({ where: { title: 'Launch' } });
    const edit = (values) => admin('/api/news', { json: { action: 'editNews', id, title: 'Launch', article: 'x', visible: '1', ...values } });
    await edit({ date_stop: '2020-01-01T00:00:00Z' });
    assert.doesNotMatch((await guest('/')).text, /Launch/);
    await edit({ date_start: '2020-01-01T00:00:00Z' });
    assert.match((await guest('/')).text, /Launch/);
    assert.equal((await guest('/api/news', { json: { action: 'deleteNews', id } })).status, 403);
    await admin('/api/news', { json: { action: 'deleteNews', id } });
    assert.equal(await db.GatheringNews.findByPk(id), null);
});


test('admins can upload images for news', async (t) => {
    const folder = path.join(__dirname, '../webapp/static/images/news');
    const upload = (visit, type, name) => {
        const form = new FormData();
        form.append('files[0]', new Blob(['picture'], { type }), name);
        return visit('/api/news/images', { form });
    };
    const admin = await app.visitor({ siteUID: 1, isAdmin: true, gatheringID: 1 });
    const saved = JSON.parse((await upload(admin, 'image/png', '../../evil.html')).text);
    const [name] = saved.data.files;
    t.after(() => fs.rmSync(path.join(folder, name), { force: true }));
    assert.equal(saved.success, true);
    assert.match(name, /^[0-9a-f-]{36}\.png$/);
    assert.equal((await admin(saved.data.baseurl + name)).text, 'picture');

    const refused = await upload(admin, 'image/svg+xml', 'a.svg');
    assert.equal(refused.status, 400);
    assert.match(JSON.parse(refused.text).data.messages[0], /PNG/);
    assert.equal((await admin('/api/news/images', { method: 'POST' })).status, 400);
    const staff = await app.visitor({ siteUID: 1, isStaff: true, gatheringID: 1 });
    assert.equal((await upload(staff, 'image/png', 'a.png')).status, 403);
});

test('new sponsors save with a banner, note and status', async (t) => {
    const admin = await superAdmin();
    const form = new FormData();
    const values = { save_item_id: '0', save_item_company: 'Acme', save_item_contact: 'Jo', save_item_email: 'jo@acme.test', save_item_link: 'https://acme.test', save_item_status: '4', save_item_assigned_to: String(bob.id), save_item_newnote: 'Called' };
    for (const [key, value] of Object.entries(values)) form.append(key, value);
    form.append('save_item_banner_file', new Blob(['img'], { type: 'image/jpeg' }), 'b.jpg');
    // Use an ID that no real sponsor image has, so the test never overwrites one.
    await db.Sponsors.create({ id: 99999998, company: 'Filler' });
    const banner = path.join(__dirname, '../webapp/static/images/sponsors/99999999_banner.jpg');
    t.after(() => fs.rmSync(banner, { force: true }));

    assert.equal((await admin('/api/admin/sponsors', { form })).status, 200);
    const sponsor = await db.Sponsors.findOne({ where: { company: 'Acme' } });
    assert.deepEqual([sponsor.id, sponsor.banner, sponsor.assigned_handle], [99999999, '99999999_banner.jpg', 'Bob']);
    assert.ok(fs.existsSync(banner));
    assert.equal(await db.SponsorsNotes.count({ where: { sponsor_id: sponsor.id } }), 1);

    const guest = await app.visitor();
    const listed = await guest('/api/sponsorsdata?draw=1&search[value]=acm');
    assert.match(listed.text, /Acme/);
    assert.doesNotMatch(listed.text, /jo@acme|Filler/);
    assert.equal(JSON.parse((await guest('/api/sponsorsdata?draw=1&search[value]=nobody')).text).recordsTotal, 0);
});

test('sponsor outreach keeps each event apart, and earlier answers in view', async () => {
    const staff = await as(alice, { isStaff: true });
    const sponsor = await db.Sponsors.create({ company: 'Chairs Inc', link: 'chairs.test' });
    await db.SponsorsStatus.create({ sponsor_id: sponsor.id, gathering_id: gathering.id + 1, status: 4, assigned_to: bob.id });
    await db.SponsorsNotes.create({ sponsor_id: sponsor.id, gathering_id: gathering.id + 1, created_by: bob.id, note: 'Sent ten chairs' });
    const page = `/api/admin/sponsors/${sponsor.id}`;
    const details = async () => JSON.parse((await staff(page)).text);

    const first = await details();
    assert.deepEqual([first.sponsor.status, first.sponsor.assigned_to], [0, 0]);
    assert.deepEqual(first.past, [{ event: `Earlier event #${gathering.id + 1}`, status: 4, assigned: 'Bob' }]);
    assert.deepEqual(first.notes.map(({ author, note }) => [author, note]), [['Bob', 'Sent ten chairs']]);

    const save = (values) => staff('/api/admin/sponsors', { form: new URLSearchParams({
        save_item_id: sponsor.id, save_item_company: 'Chairs Inc', save_item_link: 'chairs.test', save_item_status: '1', save_item_assigned_to: alice.id, ...values,
    }) });
    for (const bad of [{ save_item_company: ' ' }, { save_item_status: '9' }, { save_item_status: 'x' }, { save_item_link: 'javascript:alert(1)' }]) {
        assert.equal((await save(bad)).status, 400);
    }
    const listed = JSON.parse((await save({ save_item_newnote: 'Emailed them' })).text).sponsors.find(({ id }) => id === sponsor.id);
    assert.deepEqual([listed.status, listed.assigned_to, listed.note, listed.link, listed.past.length], [1, alice.id, 'Emailed them', 'https://chairs.test/', 1]);
    assert.deepEqual((await details()).notes.map(({ note }) => note), ['Emailed them', 'Sent ten chairs']);
    assert.equal((await db.SponsorsStatus.findOne({ where: { sponsor_id: sponsor.id, gathering_id: gathering.id + 1 } })).status, 4);

    const guest = await as(bob);
    // Old links are completed, or left out if they aren't web pages.
    const publicLink = async (link) => {
        await save({ save_item_status: '4' });
        await sponsor.update({ link });
        return JSON.parse((await guest('/api/sponsorsdata?draw=1&search[value]=chairs')).text).aaData[0].link;
    };
    assert.equal(await publicLink('www.chairs.test'), 'https://www.chairs.test/');
    assert.equal(await publicLink('javascript:alert(1)'), null);
    assert.equal((await guest(page)).status, 403);
    assert.equal((await guest('/api/admin/sponsors', { form: new URLSearchParams({ save_item_company: 'X' }) })).status, 403);
});

test('check-in lists this event and checks people in', async () => {
    const staff = await as(alice, { isStaff: true });
    const oldTicket = await db.GatheringTicket.create({ user_id: bob.id, gathering_id: gathering.id + 1, item_id: 5 });
    const list = async () => JSON.parse((await staff('/admin/checkindata')).text).tickets;
    const bobs = (await list()).filter((row) => row.user.id === bob.id);
    assert.equal(bobs.length, 2);
    assert.deepEqual(bobs.find((row) => row.id === ticket.id).seat, { room: 'Main', x: 1, y: 0 });
    assert.ok(bobs.some((row) => row.seat === null)); // Bob's other ticket has no seat

    // Staff see the real name of someone who paid, but no other private details.
    const order = { gathering_id: gathering.id, user_id: bob.id, paid: true, payment_type: 'paypal', payer_first_name: 'Robert', payer_last_name: 'Tables', payer_email: 'bob@example.test' };
    const orders = [await db.StoreOrder.create(order), await db.StoreOrder.create(order)];
    orders.push(await db.StoreOrder.create({ ...order, gathering_id: gathering.id + 1, payer_first_name: 'Elsewhere' }));
    orders.push(await db.StoreOrder.create({ ...order, payment_type: null, payer_first_name: 'admin', payer_last_name: null }));
    const { user } = (await list()).find((row) => row.id === ticket.id);
    assert.deepEqual(Object.keys(user).sort(), ['id', 'minor', 'name', 'noPolicy', 'payer', 'photos', 'steamAvatar', 'steamID']);
    assert.equal(user.payer, 'Robert Tables');
    await Promise.all(orders.map((row) => row.destroy()));

    const ids = bobs.map((row) => row.id);
    const save = async (visit, tickets, checked_in = true) => visit('/api/admin/checkin', { json: { tickets, checked_in } });
    assert.equal((await save(await as(bob), ids)).status, 403);
    assert.equal((await (await as(bob))('/admin/checkindata')).status, 403);
    for (const bad of [[], ['x'], undefined, [...ids, oldTicket.id]]) assert.equal((await save(staff, bad)).status, 400);
    assert.ok((await list()).every((row) => !row.checked_in));

    assert.deepEqual(JSON.parse((await save(staff, [ids[0]])).text).changed, [ids[0]]);
    // The first was already done, as if by another desk.
    assert.deepEqual(JSON.parse((await save(staff, ids)).text).changed, [ids[1]]);
    assert.ok((await list()).filter((row) => row.user.id === bob.id).every((row) => row.checked_in));
    await save(staff, ids, false);
    assert.equal((await ticket.reload()).checked_in, false);
    await oldTicket.destroy();

    const map = await staff(`/admin/checkin/seat/${ticket.id}`);
    assert.equal(map.text.match(/class="[^"]* found"/g).length, 1);
    assert.match(map.text, /class="satperson found" title="1 x 0 - /);
    assert.equal((await staff('/admin/checkin/seat/99999')).status, 404);
    assert.equal((await (await as(alice))(`/admin/checkin/seat/${ticket.id}`)).location, '/');
});

test('the menu shows staff only the pages they can use', async () => {
    const menu = async (session) => {
        const visit = await app.visitor(session);
        const { text } = await visit('/schedule');
        return ['/admin/checkin', '/admin/store', '/admin/gathering', '/auth/steam/logout'].map((part) => text.includes(part));
    };
    const user = { siteUID: 1, steamID: '1', steamHandle: 'Someone' };
    assert.deepEqual(await menu(), [false, false, false, false]);
    assert.deepEqual(await menu(user), [false, false, false, true]);
    assert.deepEqual(await menu({ ...user, isStaff: true }), [true, false, false, true]);
    assert.deepEqual(await menu({ ...user, isStaff: true, isAdmin: true }), [true, true, false, true]);
    assert.deepEqual(await menu({ ...user, isStaff: true, isAdmin: true, isSuperAdmin: true }), [true, true, true, true]);
});

test('admins have their own menu, apart from the one under their name', async () => {
    const menus = async (session) => {
        const { text } = await (await app.visitor({ siteUID: 1, steamID: '1', steamHandle: 'Someone', ...session }))('/schedule');
        const [before, own] = text.split('id="navbarDropdown"');
        const admin = before.split('id="adminDropdown"')[1];
        return { admin: admin && [...admin.matchAll(/href="(\/[^"]+)"/g)].map((match) => match[1]), own };
    };
    const staff = await menus({ isStaff: true });
    assert.equal(staff.admin, undefined);
    assert.match(staff.own, /\/admin\/checkin/);
    const admin = await menus({ isAdmin: true, isStaff: true });
    assert.deepEqual([admin.admin[0], admin.admin.at(-1)], ['/admin/announce', '/admin/users']);
    const boss = await menus({ isSuperAdmin: true, isAdmin: true, isStaff: true });
    assert.equal(boss.admin.at(-1), '/admin/backup');
    assert.match(boss.own, /\/admin\/checkin/);
    assert.doesNotMatch(boss.own.slice(0, boss.own.indexOf('/auth/steam/logout')), /\/admin\/(announce|store|backup)/);
});

test('the menu only has Tournaments when there is one to show', async () => {
    const visit = await app.visitor();
    const inMenu = async () => (await visit('/schedule')).text.includes('href="/tournaments"');
    await db.Tournament.destroy({ where: {} });
    assert.equal(await inMenu(), false);
    const tournament = await db.Tournament.create({ gathering_id: (await db.findLiveGathering()).id, name: 'Chess', kind: 'single', team_size: 1, visible: false });
    assert.equal(await inMenu(), false);
    await tournament.update({ visible: true });
    assert.equal(await inMenu(), true);
});
