// Runs the site on this computer, for development only: npm run dev
require('../webapp/lib/env');

process.env.WEBSERVER_PORT ||= '8085';
process.env.WEBSERVER_HOST = 'localhost';
process.env.SITE_URL_FROM_REQUEST = '1'; // Steam and PayPal return to the address you are browsing from
process.env.SESSION_SECRET ||= 'local-development-only';
process.env.DISCORD_MODE = 'test'; // use the TEST_DISCORD_ settings, never the live server
process.env.PAYPAL_MODE = 'sandbox'; // never take real payments from a development copy

require('../server').start().catch((error) => {
    console.error(error);
    process.exit(1);
});
