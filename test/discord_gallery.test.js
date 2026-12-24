const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { startApp, db } = require('./helpers');
const { checkChannel } = require('../webapp/lib/discord_gallery');

const realFetch = globalThis.fetch;
const day = 86400000;
let app, old, live, messages, asked, media;
let number = 0;

// Discord IDs contain the time.
const idAt = (ago) => String((BigInt(Date.now() - ago - 1420070400000) << 22n) + BigInt(++number));
function post(ago, { attachments = 1, bot = false, type = 'image/png' } = {}) {
    const message = {
        id: idAt(ago), timestamp: new Date(Date.now() - ago).toISOString(),
        author: { username: 'gamer', global_name: 'Gamer <b>', bot },
        attachments: Array.from({ length: attachments }, () => {
            const id = idAt(ago);
            return { id, content_type: type, width: 4000, height: 2000, proxy_url: `https://media.discordapp.net/attachments/1/${id}/a.png?ex=1&hm=2` };
        }),
    };
    messages.push(message);
    return message;
}

test.before(async () => {
    app = await startApp();
    old = await db.Gathering.create({ name: 'Old LAN', visible: false, date_start: new Date(Date.now() - 100 * day), date_stop: new Date(Date.now() - 98 * day) });
    live = await db.Gathering.create({ name: 'This LAN', visible: true, date_start: new Date(Date.now() - 2 * day), date_stop: new Date(Date.now() + day) });
});
test.after(() => { globalThis.fetch = realFetch; return app.close(); });

test.beforeEach(async () => {
    messages = []; asked = [];
    media = () => new Response(new Uint8Array([0xff, 0xd8, 0xff, 1]));
    Object.assign(process.env, { AUTH_DISCORD_TOKEN: 'secret', DISCORD_GALLERY_CHANNEL_ID: '123456789012345678' });
    delete process.env.DISCORD_GALLERY_SINCE;
    for (const model of [db.DiscordChannel, db.DiscordPhoto, db.GalleryPhoto]) await model.destroy({ where: {} });
    globalThis.fetch = async (url, options) => {
        const { hostname, searchParams } = new URL(url);
        if (hostname === '127.0.0.1') return realFetch(url, options);
        asked.push({ url: String(url), auth: options.headers?.Authorization });
        if (hostname === 'media.discordapp.net') return media();
        assert.equal(hostname, 'discord.com');
        const after = BigInt(searchParams.get('after'));
        const next = messages.filter((message) => BigInt(message.id) > after).sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1)).slice(0, 100);
        return Response.json(next.reverse()); // newest first, like Discord
    };
});

test('new pictures wait for approval in the right gallery', async () => {
    post(5000); // from before it was set up
    await checkChannel();
    assert.equal(await db.GalleryPhoto.count(), 0);

    post(-1000, { attachments: 2 });
    post(-1000, { type: 'application/pdf' });
    post(-1000, { type: 'image/svg+xml' });
    post(-1000, { bot: true });
    await checkChannel();
    await checkChannel();
    const photos = await db.GalleryPhoto.findAll();
    assert.deepEqual(photos.map((photo) => [photo.gathering_id, photo.approved]), [[live.id, false], [live.id, false]]);
    for (const { file } of photos) assert.ok(fs.existsSync(`gallery/${file}.jpg`) && fs.existsSync(`gallery/${file}_small.jpg`));

    const [large, small] = asked.filter(({ url }) => url.includes('media.')).map(({ url }) => new URL(url).searchParams);
    assert.deepEqual([large.get('format'), large.get('width'), large.get('height'), large.get('hm')], ['jpeg', '2048', '1024', '2']);
    assert.equal(small.get('width'), '480');
    // The token only goes to Discord's API.
    for (const { url, auth } of asked) assert.equal(auth, url.startsWith('https://discord.com/api/') ? 'Bot secret' : undefined);

    const guest = await app.visitor();
    assert.equal((await guest(`/gallery/photo/${photos[0].file}.jpg`)).status, 404);
    const staff = await app.visitor({ siteUID: 1, isStaff: true });
    const { text } = await staff(`/gallery/${live.id}`);
    assert.match(text, /\(Discord\)/);
    assert.doesNotMatch(text, /Gamer <b>/);
});

test('earlier pictures can be added too, all of them once', async () => {
    for (let i = 0; i < 230; i++) post(50 * day - i * 1000, { attachments: i % 50 ? 0 : 1 });
    post(-1000);
    await checkChannel();
    assert.equal(await db.GalleryPhoto.count(), 1);
    process.env.DISCORD_GALLERY_SINCE = new Date(Date.now() - 60 * day).toISOString().slice(0, 10);
    await checkChannel();
    assert.equal(await db.GalleryPhoto.count({ where: { gathering_id: old.id } }), 5);
    assert.equal(await db.GalleryPhoto.count(), 6);
    // Deleted pictures stay deleted.
    await db.GalleryPhoto.destroy({ where: {} });
    process.env.DISCORD_GALLERY_SINCE = '2020-01-01';
    await checkChannel();
    assert.equal(await db.GalleryPhoto.count(), 0);
});

test('a picture that fails is tried again, but never blocks the rest', async (t) => {
    t.mock.method(console, 'error', () => {});
    await checkChannel();
    post(-1000);
    media = () => new Response('', { status: 500 });
    await assert.rejects(checkChannel(), /could not get a picture/);
    media = () => new Response(new Uint8Array([0xff, 0xd8, 0xff, 1]));
    await checkChannel();
    assert.equal(await db.GalleryPhoto.count(), 1);

    post(-2000);
    media = () => new Response('', { status: 415 });
    await checkChannel(); // skipped at once, because trying again won't help
    post(-3000);
    media = () => new Response(new Uint8Array([0xff, 0xd8, 0xff, 1]));
    await checkChannel();
    assert.equal(await db.GalleryPhoto.count(), 2);
});
