// The file of a full backup: a .tar.gz, encrypted with a password. It is written and read in pieces, so it can be bigger than the memory.
// The file starts with MAGIC and a random salt. After that come pieces of up to PIECE bytes, each encrypted with AES-256-GCM. Every
// piece has its own number, and the last one is marked, so changed, moved and missing pieces are all noticed.
const { createCipheriv, createDecipheriv, randomBytes, scrypt } = require('node:crypto');
const fs = require('node:fs');
const { pipeline } = require('node:stream/promises');
const { promisify } = require('node:util');
const zlib = require('node:zlib');
const tar = require('tar-stream');
const { refuse } = require('./signup');

const MAGIC = Buffer.from('FITESBK1'); // from before the site was called LAN Marshal. It stays, so earlier backups can be opened
const SALT = 16, TAG = 16, PIECE = 1024 * 1024;
const MIN_PASSWORD = 10;

// Slow on purpose, so that guessing passwords takes long.
const keyFrom = (password, salt) => promisify(scrypt)(password.normalize('NFKC'), salt, 32, { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 });

function nonceOf(number, last) {
    const nonce = Buffer.alloc(12);
    nonce.writeUInt32BE(number, 7);
    nonce[11] = last ? 1 : 0;
    return nonce;
}

// Cuts a stream into pieces of this size, as [piece, last]. There is always a last one, which can be smaller.
async function* cut(source, size) {
    let held = [], length = 0;
    for await (const chunk of source) {
        held.push(chunk);
        length += chunk.length;
        if (length <= size) continue;
        let all = Buffer.concat(held);
        while (all.length > size) {
            yield [all.subarray(0, size), false];
            all = all.subarray(size);
        }
        held = [all];
        length = all.length;
    }
    yield [Buffer.concat(held), true];
}

async function* encrypt(source, password) {
    const salt = randomBytes(SALT);
    const key = await keyFrom(password, salt);
    yield Buffer.concat([MAGIC, salt]);
    let number = 0;
    for await (const [piece, last] of cut(source, PIECE)) {
        const cipher = createCipheriv('aes-256-gcm', key, nonceOf(number++, last));
        yield Buffer.concat([cipher.update(piece), cipher.final(), cipher.getAuthTag()]);
    }
}

async function* decrypt(source, key) {
    let number = 0;
    for await (const [piece, last] of cut(source, PIECE + TAG)) {
        const decipher = createDecipheriv('aes-256-gcm', key, nonceOf(number, last));
        let plain;
        try {
            decipher.setAuthTag(piece.subarray(-TAG));
            plain = Buffer.concat([decipher.update(piece.subarray(0, -TAG)), decipher.final()]);
        } catch {
            throw refuse(400, number ? 'This backup is damaged or not complete. Try another copy of it' : 'That is not the password of this backup, or the file is damaged');
        }
        number++;
        yield plain;
    }
}

// The .tar.gz in a backup, as a stream.
async function openArchive(file, password) {
    const handle = await fs.promises.open(file);
    const start = Buffer.alloc(MAGIC.length + SALT);
    try { await handle.read(start, 0, start.length, 0); } finally { await handle.close(); }
    if (!start.subarray(0, MAGIC.length).equals(MAGIC)) throw refuse(400, 'This is not a full backup of this site');
    const key = await keyFrom(password, start.subarray(MAGIC.length));
    return decrypt(fs.createReadStream(file, { start: start.length }), key);
}

// Writes a backup. "entries" gives { name, size, from }, where "from" is a Buffer or the path of a file that doesn't change meanwhile.
async function writeArchive(file, password, entries) {
    const pack = tar.pack();
    const fill = async () => {
        for await (const { name, size, from } of entries) {
            await new Promise((resolve, reject) => {
                const entry = pack.entry({ name, size, mode: 0o600 }, (error) => (error ? reject(error) : resolve()));
                if (Buffer.isBuffer(from)) entry.end(from);
                else fs.createReadStream(from).on('error', reject).pipe(entry);
            });
        }
        pack.finalize();
    };
    const written = pipeline(pack, zlib.createGzip({ level: 1 }), (source) => encrypt(source, password), fs.createWriteStream(file, { mode: 0o600 }));
    await Promise.all([written, fill().catch((error) => { pack.destroy(error); throw error; })]);
}

// Reads a backup, and calls "each" with the header and contents of every file in it.
async function readArchive(file, password, each) {
    const extract = tar.extract();
    extract.on('entry', (header, stream, next) => { each(header, stream).then(() => next(), next); });
    try {
        await pipeline(await openArchive(file, password), zlib.createGunzip(), extract);
    } catch (error) {
        if (error.forVisitor || error.code === 'ENOSPC') throw error;
        console.error('Could not read a backup:', error);
        throw refuse(400, 'This backup could not be read');
    }
}

module.exports = { MIN_PASSWORD, writeArchive, readArchive, openArchive };
