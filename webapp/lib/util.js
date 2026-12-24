// JSON that is safe to embed inside a <script> block. Escaping "<" stops a value
// containing "</script>" from ending the block early.
function scriptJSON(value) {
    return JSON.stringify(value ?? null).replace(/</g, '\\u003c');
}

// Dates arrive with their time zone, such as 2026-01-02T15:00:00Z, and blank means "not set".
// Anything else is refused, because guessing the time zone would save the wrong time.
function parseDate(value) {
    if (!value) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime()) || !/T.*(Z|[+-]\d\d:\d\d)$/.test(value)) {
        const error = new Error('Dates must include a time and time zone');
        error.status = 400;
        throw error;
    }
    return date;
}

// Whole number of at least 1, or null for anything else.
function positiveInt(value) {
    const text = String(value ?? '');
    return /^[1-9]\d{0,8}$/.test(text) ? Number(text) : null;
}

// Public address of the site. SITE_URL is only needed when it isn't https://HTTPS_DOMAIN.
// In development it is whatever address the visitor is using, such as this computer's network address.
// The live site must not do that, because visitors can send any Host header they like.
function siteURL(req) {
    if (process.env.SITE_URL_FROM_REQUEST && req.host) {
        // A proxy that doesn't say the visitor uses HTTPS would otherwise make this http.
        return `${req.host === process.env.HTTPS_DOMAIN ? 'https' : req.protocol}://${req.host}`;
    }
    return process.env.SITE_URL || `https://${process.env.HTTPS_DOMAIN}`;
}

// The page on this site that linked here, or the home page.
function previousPage(req) {
    const referrer = URL.parse(req.get('referer') || '');
    if (!referrer || referrer.host !== req.host) return '/';
    // A path starting with "//" would lead to another site, and /auth pages would log in or out again.
    if (/^\/(\/|auth\/)/.test(referrer.pathname)) return '/';
    return referrer.pathname + referrer.search;
}

// The images people may upload, and the file extension each is saved with.
const imageTypes = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

module.exports = { siteURL, previousPage, scriptJSON, parseDate, positiveInt, imageTypes };
