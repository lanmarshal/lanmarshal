const { isOn } = require('../../lib/features');

// Leaves out the links of what is switched off.
const shown = (links) => links.filter(({ feature }) => !feature || isOn(feature));
const announce = { href: '/admin/announce', icon: 'fa-solid fa-bullhorn', text: 'Announcements' };

// The links for staff in the menu under their name, in groups. The things staff need most during an event come first.
function staffMenu({ canAnnounce, isStaff, isAdmin }) {
    const groups = [];
    if (isStaff) {
        groups.push({ title: 'Staff', links: shown([
            { href: '/admin/checkin', icon: 'fa-regular fa-square-check', text: 'Check-In Manager' },
            { href: '/admin/schedule', icon: 'fa-regular fa-calendar-days', text: 'Schedule Manager' },
            { href: '/admin/tournaments', icon: 'fa-solid fa-trophy', text: 'Tournament Manager', feature: 'tournaments' },
            { href: '/admin/caffeine', icon: 'fa-solid fa-mug-hot', text: 'Caffeine Manager', feature: 'caffeine' },
            { href: '/screen', icon: 'fa-solid fa-display', text: 'Big Screen' },
            { href: '/admin/links', icon: 'fa-solid fa-link', text: 'At the LAN Links' },
            { href: '/admin/sponsors', icon: 'fa-solid fa-hand-holding-hand', text: 'Sponsorship Manager', feature: 'sponsors' },
        ]) });
    }
    // Admins have this one in their own menu.
    if (canAnnounce && !isAdmin) groups.push({ title: 'Discord', links: [announce] });
    return groups;
}

// The Admin menu next to it, also in groups. Empty for everyone else.
function adminMenu({ isAdmin, isSuperAdmin, seatManagerOn }, { dataWaiting, hasSales } = {}) {
    const groups = [];
    if (isAdmin) {
        groups.push({ title: 'Admin', links: shown([
            announce,
            { href: '/admin/news', icon: 'fa-solid fa-newspaper', text: 'News Manager' },
            { href: '/admin/store', icon: 'fa-solid fa-dollar-sign', text: 'Store Manager', feature: 'store' },
            { href: '/admin/sales', icon: 'fa-solid fa-receipt', text: 'Sales', feature: hasSales ? null : 'store' },
            { href: '/admin/users', icon: 'fa-solid fa-users', text: 'User Manager' },
        ]) });
    }
    if (isSuperAdmin) {
        // For super admins only.
        groups.push({ title: 'Event', links: [
            { href: '/admin/gathering', icon: 'fa-solid fa-gear', text: 'Event Management' },
            { href: seatManagerOn ? '/seating/manage_deactivate' : '/seating/manage_activate', icon: 'fa-solid fa-wrench', text: 'Room Management' },
        ] }, { title: 'Legal', links: [
            { href: '/admin/policy', icon: 'fa-solid fa-file-signature', text: 'Event Policy' },
            { href: '/admin/waiver', icon: 'fa-solid fa-file-pdf', text: 'Waiver' },
        ] }, { title: 'Site and Data', links: [
            { href: '/admin/settings', icon: 'fa-solid fa-sliders', text: 'Settings' },
            { href: '/admin/data', icon: 'fa-solid fa-user-shield', text: 'Data Requests', waiting: dataWaiting },
            { href: '/admin/backup', icon: 'fa-solid fa-box-archive', text: 'Backup and Restore' },
        ] });
    }
    return groups;
}

module.exports = {
    // What the menus in layouts/main.handlebars show to this visitor.
    buildHeaderMenu({ session }, res) {
        if (!session.steamID) return { staff: [], admin: [] };
        return { loggedIn: true, name: session.steamHandle, avatar: session.steamAvatar, waiting: res?.locals.dataWaiting, staff: staffMenu(session), admin: adminMenu(session, res?.locals) };
    },
};
