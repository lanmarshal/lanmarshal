const { randomBytes, scrypt, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');

const derive = promisify(scrypt);

// Returns "salt:hash", so the password itself is never stored.
async function hashPassword(password) {
    const salt = randomBytes(16).toString('hex');
    return `${salt}:${(await derive(password, salt, 32)).toString('hex')}`;
}

async function checkPassword(password, stored) {
    const [salt, hash] = String(stored).split(':');
    const expected = Buffer.from(hash || '', 'hex');
    if (expected.length !== 32) return false;
    return timingSafeEqual(await derive(password, salt, 32), expected);
}

module.exports = { hashPassword, checkPassword };
