// Turns a full backup into a normal .tar.gz, for when the site itself doesn't work any more.
// Run: node scripts/open-backup.js <file.lanbackup>. The result contains keys and private waivers, and has no password.
const fs = require('node:fs');
const readline = require('node:readline');
const { Writable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { openArchive } = require('../webapp/lib/backup_format');

// Asks without showing what is typed.
function askPassword() {
    const hidden = new Writable({ write: (chunk, encoding, done) => done() });
    const reader = readline.createInterface({ input: process.stdin, output: hidden, terminal: process.stdin.isTTY });
    process.stderr.write('Password: ');
    return new Promise((resolve) => { reader.question('', (answer) => { reader.close(); process.stderr.write('\n'); resolve(answer); }); });
}

async function main() {
    const file = process.argv[2];
    if (!file) throw new Error('Give the file of a full backup');
    const to = `${file.replace(/\.(lan|fites)backup$/, '')}.tar.gz`;
    if (fs.existsSync(to)) throw new Error(`${to} already exists. Move it first`);
    const password = await askPassword();
    try {
        await pipeline(await openArchive(file, password), fs.createWriteStream(to, { mode: 0o600, flags: 'wx' }));
    } catch (error) {
        fs.rmSync(to, { force: true }); // half a backup is worse than none
        throw error;
    }
    console.log(`Saved as ${to}. In it, "sponsors" and "news" go in webapp/static/images, or in /data with Docker.`);
}

main().then(() => process.exit(0), (error) => {
    console.error(error.message);
    process.exit(1);
});
