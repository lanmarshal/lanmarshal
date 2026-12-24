const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, db } = require('./helpers');
const { TABLES, collect, showPage, makeDownload } = require('../webapp/lib/my_data');
const { zip } = require('../webapp/lib/zip');

const HOUR = 3600000;
let app, nora, mate, visitor, boss;
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const bytes = async (pieces) => { const all = []; for await (const piece of pieces) all.push(piece); return Buffer.concat(all); };

test.before(async () => {
    app = await startApp();
    const lan = await db.Gathering.create({ name: 'LAN', visible: true, date_start: new Date(Date.now() - HOUR), date_stop: new Date(Date.now() + HOUR) });
    const secret = await db.Gathering.create({ name: 'Secret LAN', visible: false, date_start: new Date(Date.now() + HOUR), date_stop: new Date(Date.now() + 2 * HOUR) });
    nora = await db.User.create({ name: 'Nora <b>&', steamID: '111' });
    mate = await db.User.create({ name: 'Teammate', steamID: '222' });
    visitor = await app.visitor({ siteUID: nora.id });
    boss = await app.visitor({ siteUID: mate.id, isSuperAdmin: true });
    const [mine, theirs] = [nora, mate].map(({ id: user_id }) => ({ user_id, gathering_id: lan.id }));
    const item = await db.StoreItem.create({ name: 'Seat', gathering_id: lan.id });
    for (const [who, email] of [[mine, 'nora@example.test'], [theirs, 'mate@example.test']]) {
        const order = await db.StoreOrder.create({ ...who, paid: true, total: 40, payer_first_name: 'Real', payer_email: email, payer_address: '1 Street', payer_ip: '203.0.113.9', api_token: 'PAY1' });
        await db.StoreOrderDetailLine.create({ order_id: order.id, item_id: item.id, quantity: 2, options: '{}' });
        await db.StoreRefund.create({ order_id: order.id, paypal_id: `R${who.user_id}`, status: 'completed', cents: 500, refunded_by: mate.id });
    }
    await db.GatheringTicket.create({ ...mine, item_id: item.id, ticket_uuid: 'aaaa' });
    await db.GatheringTicket.create({ ...mine, gathering_id: secret.id });
    const cup = await db.Tournament.create({ gathering_id: lan.id, name: 'Cup', kind: 'single', team_size: 2, visible: true, started: false, date_start: new Date() });
    const team = await db.TournamentTeam.create({ tournament_id: cup.id, name: 'Aces', captain_id: nora.id, join_password: 'hashed-password' });
    for (const { id } of [nora, mate]) await db.TournamentPlayer.create({ tournament_id: cup.id, team_id: team.id, user_id: id });
    const contest = await db.Tournament.create({ gathering_id: lan.id, name: 'Builds', kind: 'contest', team_size: 1, visible: true, started: true, date_start: new Date() });
    const solo = await db.TournamentTeam.create({ tournament_id: contest.id, name: 'Nora', captain_id: nora.id });
    await db.TournamentPlayer.create({ tournament_id: contest.id, team_id: solo.id, user_id: nora.id });
    await db.TournamentTry.create({ tournament_id: contest.id, team_id: solo.id, value: 0, title: 'Castle', status: 'counted', file: 'castle', entered_by: nora.id, checked_by: mate.id });
    write('gallery/screenshots/castle.jpg', 'castle picture');
    const policy = await db.Policy.create({ gathering_id: lan.id, text: 'Be nice', created_by: mate.id });
    const agreement = await db.PolicyAgreement.create({ policy_id: policy.id, user_id: nora.id });
    await db.PolicyWitness.create({ agreement_id: agreement.id, staff_id: mate.id });
    await db.Waiver.create({ ...mine, under_18: true, received_by: mate.id, received_at: new Date() });
    await db.WaiverPhoto.create({ ...mine, file: 'signed', created_by: mate.id });
    await db.WaiverPhoto.create({ ...theirs, file: 'others', created_by: mate.id });
    write('waivers/signed/signed.jpg', 'signature');
    write('waivers/signed/others.jpg', 'signature of someone else');
    await db.GalleryPhoto.create({ ...mine, file: 'gone', approved: true });
    await db.DiscordLink.create({ user_id: nora.id, discord_id: '999', name: 'nora' });
    await db.CaffeineEntry.create({ ...mine, name: 'Cola', oz: 12, quantity: 1, mg: 34 });
    await db.Sponsors.create({ company: 'X', contact: 'Contact person' });
    await db.SponsorsNotes.create({ sponsor_id: 1, created_by: nora.id, note: 'Private sponsor note' });
});
test.after(() => app.close());

test('someone gets everything about them, and nothing private about others', async () => {
    const data = await collect(nora);
    const text = JSON.stringify(data.sections);
    for (const part of ['nora@example.test', '1 Street', '203.0.113.9', 'PAY1', 'Aces', 'Castle', 'Be nice', 'Out loud', 'Cola', '"999"', '$5.00', '2 × Seat', 'aaaa']) assert.ok(text.includes(part), part);
    assert.doesNotMatch(text, /Teammate|222|mate@|hashed|Secret LAN|Private sponsor|Contact person|others/);
    assert.match(text, /not announced yet/);
    assert.match(text, /This picture is missing/);
    assert.deepEqual(data.pictures.map(({ file }) => path.basename(file)), ['signed.jpg', 'castle.jpg']);
    const page = showPage(data, 'https://example.test', new Date());
    assert.ok(page.includes('Nora &#60;b&#62;&#38;') && !page.includes('Nora <b>'));
});

test('someone without anything gets a short one', async () => {
    const data = await collect(await db.User.create({ name: 'New', steamID: '333' }));
    assert.deepEqual(data.sections.map(({ title }) => title), ['Account']);
});

test('every table about people is part of it, or left out on purpose', () => {
    const known = new Set([...TABLES.included, ...TABLES.leftOut]);
    const personal = /^(user_id|user_steamid|steam_?id|discord_id|captain_id|staff_id|added_by_user|assigned_to|assigned_handle|email|payer_.*|.*_by)$/i;
    for (const [name, model] of Object.entries(db)) {
        if (typeof model?.getAttributes !== 'function') continue;
        const column = Object.keys(model.getAttributes()).find((key) => personal.test(key));
        assert.ok(!column || known.has(name), `${name} has ${column}. Add it to the download in lib/my_data.js`);
    }
});

test('the download is a zip that other programs can open', async (t) => {
    const names = ['index.html', 'data.json', 'pictures/waiver-1.jpg', 'pictures/screenshot-2.jpg'];
    fs.writeFileSync('mine.zip', await bytes(makeDownload(await collect(nora), 'https://example.test')));
    try { execFileSync('python3', ['--version']); } catch { return t.skip('Python is not installed'); }
    const read = JSON.parse(execFileSync('python3', ['-c', 'import zipfile,json; z=zipfile.ZipFile("mine.zip"); print(json.dumps([z.testzip(), z.namelist(), z.read("pictures/waiver-1.jpg").decode(), json.loads(z.read("data.json"))["about"]["Account"][0]["Steam ID"]]))']));
    assert.deepEqual(read, [null, names, 'signature', '111']);
    fs.writeFileSync('empty.zip', await bytes(zip([])));
    assert.equal(execFileSync('python3', ['-c', 'import zipfile; print(len(zipfile.ZipFile("empty.zip").namelist()))']).toString().trim(), '0');
});

test('only for whoever is logged in, and super admins see who did it', async () => {
    const guest = await app.visitor();
    assert.equal((await guest('/profile/data', { json: {} })).status, 302);
    assert.equal(await db.DataDownload.count(), 0);
    assert.match((await visitor('/profile')).text, /action="\/profile\/data"/);
    const { status, text } = await visitor('/profile/data', { json: { user_id: mate.id } }); // asking for someone else changes nothing
    assert.deepEqual([status, text.slice(0, 2)], [200, 'PK']);
    assert.deepEqual((await db.DataDownload.findAll()).map((row) => row.user_id), [nora.id]);
    assert.equal((await visitor('/admin/data')).status, 302);
    assert.match((await boss('/admin/data')).text, /Nora &lt;b&gt;/);
});
