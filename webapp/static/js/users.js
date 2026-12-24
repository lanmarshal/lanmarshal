// The page where admins see everyone, and ban Steam accounts.
function manageUsers({ me, ...data }) {
    const get = (id) => document.getElementById(id);
    const dialog = new bootstrap.Modal(get('ban_dialog'));
    const day = (date) => new Date(date).toLocaleDateString([], { dateStyle: 'medium' });
    const money = (cents) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
    const banOf = (person) => data.bans.find((ban) => ban.steam_id === person.steam_id);
    const ticketDialog = new bootstrap.Modal(get('ticket_dialog'));
    let receiver = null; // who gets the ticket in the dialog
    let banning = null; // the person in the dialog, or null for any Steam ID

    const filters = {
        'Everyone': () => true,
        'Discord linked': (person) => person.discord,
        'Discord not linked': (person) => !person.discord,
        'With a ticket': (person) => person.tickets.length,
        'Ticket, but no Discord': (person) => person.tickets.length && !person.discord,
        'Without a ticket': (person) => !person.tickets.length,
        'Staff and admins': (person) => person.role,
        'Banned': banOf,
    };
    get('users_filter').append(...Object.keys(filters).map((name) => new Option(name)));

    function button(text, style, label, action) {
        const element = make('button', `btn btn-sm btn-outline-${style}`, text);
        element.type = 'button';
        element.setAttribute('aria-label', label);
        element.addEventListener('click', action);
        return element;
    }
    function steamLink(steam_id) {
        const link = make('a', 'small', steam_id);
        Object.assign(link, { href: `https://steamcommunity.com/profiles/${encodeURIComponent(steam_id)}`, target: '_blank', rel: 'noopener noreferrer' });
        return link;
    }
    function cell(...lines) {
        const element = make('td');
        element.append(...lines);
        return element;
    }
    const faint = (text) => make('div', 'small text-body-secondary', text);

    function personLine(person) {
        const ban = banOf(person);
        const who = make('div', 'd-flex align-items-center gap-2');
        if (person.avatar) {
            const picture = make('img', 'rounded');
            Object.assign(picture, { src: person.avatar, width: 40, height: 40, alt: '', loading: 'lazy' });
            who.append(picture);
        }
        const text = make('div', 'text-break');
        const name = make('div', 'fw-bold', person.name || 'Unknown');
        if (person.role) name.append(' ', make('span', 'badge text-bg-primary', person.role));
        if (ban) name.append(' ', make('span', 'badge text-bg-danger', 'Banned'));
        text.append(name, steamLink(person.steam_id), faint(`First login ${day(person.since)}`));
        who.append(text);

        const discord = person.discord
            ? cell(make('div', 'text-break', person.discord.name), faint(person.discord.may_move ? 'May be moved' : 'Not to be moved'))
            : cell(make('span', 'badge text-bg-secondary', 'Not linked'));
        const ticket = person.tickets.length
            ? cell(...person.tickets.map((entry) => {
                const line = make('div', '', entry.seat || 'No seat picked');
                if (entry.checked_in) line.append(' ', make('span', 'badge text-bg-success', 'Checked in'));
                if (entry.due) line.append(' ', make('span', 'badge text-bg-warning', 'Not paid'));
                if (entry.given) {
                    const badge = make('span', 'badge text-bg-secondary', 'Given');
                    if (entry.by) badge.title = `By ${entry.by}`;
                    line.append(' ', badge, ' ', button('Take Back', 'secondary', `Take back a ticket from ${person.name}`, () => takeBack(person, entry)));
                }
                return line;
            }))
            : cell(faint('None'));
        const past = cell(make('div', '', `${person.events} ${person.events === 1 ? 'event' : 'events'}`), faint(`${person.orders} ${person.orders === 1 ? 'order' : 'orders'}, ${money(person.cents)}`));
        const games = person.tournaments.length ? cell(...person.tournaments.map((name) => make('div', 'text-break', name))) : cell(faint('None'));
        const actions = make('td', 'text-end text-nowrap');
        if (!ban) actions.append(button('Give Ticket', 'primary', `Give ${person.name} a ticket`, () => openTicket(person)), ' ');
        if (ban) actions.append(button('Unban', 'secondary', `Unban ${person.name}`, () => unban(ban, person.name)));
        else if (person.id !== me.id && person.role !== 'Super Admin' && (me.superAdmin || person.role !== 'Admin')) actions.append(button('Ban', 'danger', `Ban ${person.name}`, () => openBan(person)));
        const line = make('tr');
        line.append(cell(who), discord, ticket, past, games, actions);
        return line;
    }

    function show() {
        const wanted = get('users_search').value.trim().toLowerCase();
        const people = data.people
            .filter(filters[get('users_filter').value])
            .filter((person) => [person.name, person.steam_id, person.discord?.name].some((text) => String(text ?? '').toLowerCase().includes(wanted)))
            .sort((a, b) => (get('users_sort').value === 'new' ? b.id - a.id : byName(a, b)));
        get('users_count').textContent = `${people.length} of ${data.people.length} people. ${data.people.filter((person) => person.discord).length} linked Discord.`;
        get('users_list').replaceChildren(...people.map(personLine));
        if (!people.length) {
            const none = make('td', 'text-body-secondary', 'Nobody found.');
            none.colSpan = 6;
            const line = make('tr');
            line.append(none);
            get('users_list').append(line);
        }

        get('bans_list').replaceChildren(...data.bans.map((ban) => {
            const person = data.people.find((entry) => entry.steam_id === ban.steam_id);
            const name = person?.name || 'Never logged in here';
            const text = make('div', 'text-break');
            text.append(make('div', 'fw-bold', name), steamLink(ban.steam_id), make('div', '', ban.reason || 'No reason given'), faint(`Banned ${day(ban.date)}${ban.by ? ` by ${ban.by}` : ''}`));
            const line = make('div', 'list-group-item d-flex justify-content-between align-items-center gap-3');
            line.append(text, button('Unban', 'secondary', `Unban ${person ? name : ban.steam_id}`, () => unban(ban, person ? name : ban.steam_id)));
            return line;
        }));
        if (!data.bans.length) get('bans_list').append(make('div', 'list-group-item text-body-secondary', 'Nobody is banned.'));
    }

    function openTicket(person) {
        receiver = person;
        showMessage('ticket_problem', data.types.length ? '' : 'There is no kind of ticket for this event yet. Add an item that is a ticket in the Store Manager first.');
        get('ticket_title').textContent = `Give ${person.name} a Ticket`;
        get('ticket_type').replaceChildren(...data.types.map(({ id, name, left }) => new Option(left === null ? name : `${name} (${left} left)`, id)));
        get('ticket_has').hidden = !person.tickets.length;
        get('ticket_save').disabled = !data.types.length;
        ticketDialog.show();
    }
    async function takeBack(person, ticket) {
        if (!window.confirm(`Take back this ticket from ${person.name}?${ticket.seat ? ` They lose their seat, ${ticket.seat}.` : ''}`)) return;
        const { reply, error } = await sendJSON('/api/admin/users/ticket/back', { ticket_id: ticket.id });
        showMessage('users_problem', error);
        if (reply) { data = reply; show(); }
    }
    get('ticket_form').addEventListener('submit', async (event) => {
        event.preventDefault();
        get('ticket_save').disabled = true;
        const { reply, error } = await sendJSON('/api/admin/users/ticket', { user_id: receiver.id, item_id: get('ticket_type').value });
        get('ticket_save').disabled = false;
        showMessage('ticket_problem', error);
        if (!reply) return;
        data = reply;
        show();
        ticketDialog.hide();
    });

    function openBan(person) {
        banning = person;
        get('ban_form').reset();
        showMessage('ban_problem', '');
        get('ban_title').textContent = person ? `Ban ${person.name}` : 'Ban a Steam ID';
        get('ban_steam_box').hidden = Boolean(person);
        get('ban_steam').required = !person;
        dialog.show();
    }
    async function unban(ban, name) {
        if (!window.confirm(`Let ${name} log in again?`)) return;
        const { reply, error } = await sendJSON('/api/admin/users/unban', { steam_id: ban.steam_id });
        showMessage('users_problem', error);
        if (reply) { data = reply; show(); }
    }

    get('ban_form').addEventListener('submit', async (event) => {
        event.preventDefault();
        get('ban_save').disabled = true;
        const { reply, error } = await sendJSON('/api/admin/users/ban', { ...(banning ? { user_id: banning.id } : { steam_id: get('ban_steam').value }), reason: get('ban_reason').value });
        get('ban_save').disabled = false;
        showMessage('ban_problem', error);
        if (!reply) return;
        data = reply;
        show();
        dialog.hide();
    });
    get('users_ban_other').addEventListener('click', () => openBan(null));
    get('users_search').addEventListener('input', show);
    get('users_filter').addEventListener('change', show);
    get('users_sort').addEventListener('change', show);
    show();
}
