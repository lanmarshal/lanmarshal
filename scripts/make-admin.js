// Makes a user a super admin. They must have logged in once already.
// Run: npm run make-admin -- <Steam ID or exact name>. With no name, it lists the users.
const db = require('../webapp/routes/database');

async function main() {
    await db.ready;
    const who = process.argv[2];
    const users = await db.User.findAll();
    const matches = users.filter((user) => who && (user.steamID === who || user.name === who));
    if (matches.length !== 1) {
        console.log(who ? `Found ${matches.length} users matching "${who}".` : 'Give a Steam ID or name.');
        console.log('Users:');
        for (const user of users) console.log(`  ${user.steamID}  ${user.name}${user.superAdmin ? '  (super admin)' : ''}`);
        process.exitCode = 1;
        return;
    }
    await matches[0].update({ superAdmin: true });
    console.log(`${matches[0].name} is now a super admin. Refresh the site to see the admin menus.`);
}

main();
