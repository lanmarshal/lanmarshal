// Reads .env. This goes before everything else, because a backup that waits to be restored can bring another .env and database.
const initial = { ...process.env }; // without what is in .env, for when the site restarts itself
require('./restore').applyPending();
require('dotenv').config({ quiet: true });

module.exports = { initial };
