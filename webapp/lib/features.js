// The parts of the site that a group can switch off in Settings. Nothing is deleted, so switching one on again brings everything back.
const settings = require('./settings');

// "paths" are the pages and requests that are closed while it is off.
const FEATURES = {
    store: {
        label: 'Store', about: 'Sell tickets and other items with PayPal. Without it, admins give out tickets in the User Manager. Receipts and refunds of earlier orders keep working.',
        paths: /^\/(api\/)?(admin\/)?store(\/|$)/, open: /^\/store\/(receipt|ipn)(\/|$)/, // "ipn" is where people come back from PayPal
    },
    tournaments: { label: 'Tournaments', about: 'Tournaments, high scores and contests, also on the schedule, on the big screen and in Discord.', paths: /^\/(api\/)?(admin\/)?tournaments(\/|$)/ },
    caffeine: { label: 'Caffeine log', about: 'People log what they drink at the event.', paths: /^\/(api\/)?(admin\/)?caffeine(\/|$)/ },
    sponsors: { label: 'Sponsors', about: 'Their banners on the site and the big screen, and the Sponsorship Manager.', paths: /^\/(sponsors|api\/sponsorsdata|(api\/)?admin\/sponsors)(\/|$)/ },
};

const isOn = (name) => !settings.current().features_off.includes(name);
const states = () => Object.fromEntries(Object.keys(FEATURES).map((name) => [name, isOn(name)]));

// "body" has "yes" for the ones that are on.
const save = (body = {}) => settings.set({ features_off: Object.keys(FEATURES).filter((name) => body[name] !== 'yes') });

// Goes before the pages.
function closeOthers(req, res, next) {
    const path = req.path.toLowerCase(); // Express doesn't mind capitals in an address
    const closed = Object.entries(FEATURES).some(([name, { paths, open }]) => paths.test(path) && !open?.test(path) && !isOn(name));
    if (!closed) return next();
    if (path.startsWith('/api/')) return res.status(404).send({ error: 'This part of the site is switched off' });
    res.redirect('/');
}

module.exports = { FEATURES, isOn, states, save, closeOthers };
