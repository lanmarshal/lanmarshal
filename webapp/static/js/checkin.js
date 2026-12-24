// The Check-In page. Shows this event's tickets grouped by person.
// Needs the markup from admin_checkin.handlebars, and people.js.

// Each ticket is { id, item, checked_in, due, seat, user }.
// user.payer is the real name they paid with, or null if they didn't buy a ticket themselves.
function createCheckIn(tickets) {
    const list = document.getElementById('checkin_list');
    const searchBox = document.getElementById('checkin_search');
    const notice = document.getElementById('checkin_notice');
    const problem = document.getElementById('checkin_problem');
    const filters = {
        waiting: (ticket) => !ticket.checked_in,
        due: (ticket) => Boolean(ticket.due),
        unseated: (ticket) => !ticket.seat,
        done: (ticket) => ticket.checked_in,
        all: () => true,
    };
    let filter = 'waiting';
    let saving = false;

    function showProblem(message) {
        problem.textContent = message;
        problem.hidden = !message;
    }

    const countOf = (number) => `${number} ${number === 1 ? 'ticket' : 'tickets'}`;

    // A Steam name, a real name, a Steam ID, or a ticket number with or without the #.
    function matches(ticket, wanted) {
        if (!wanted) return true;
        if (wanted.startsWith('#')) return String(ticket.id) === wanted.slice(1).trim();
        return String(ticket.id) === wanted
            || String(ticket.user.name).toLowerCase().includes(wanted)
            || (ticket.user.payer || '').toLowerCase().includes(wanted)
            || (wanted.length > 4 && String(ticket.user.steamID).includes(wanted));
    }

    function makeButton(key, className, text, onClick) {
        const button = make('button', `btn ${className}`, text);
        button.type = 'button';
        button.dataset.key = key; // finds the same button again after the list is redrawn
        button.disabled = saving;
        button.addEventListener('click', onClick);
        return button;
    }

    function seatText(ticket) {
        if (!ticket.seat) return make('span', 'badge text-bg-warning', 'No seat picked');
        // Same "row x column" position as the seating chart.
        const link = make('a', '', `${ticket.seat.room}: ${ticket.seat.x} x ${ticket.seat.y}`);
        link.href = `/admin/checkin/seat/${ticket.id}`;
        link.target = 'seatmap';
        link.title = 'Show on the seating chart';
        // One small window is reused for every seat. If the browser blocks it, the link opens a normal tab.
        link.addEventListener('click', (event) => {
            const map = window.open(link.href, 'seatmap', 'width=700,height=600,resizable=yes,scrollbars=yes');
            if (!map) return;
            event.preventDefault();
            map.focus();
        });
        return link;
    }

    function ticketDetails(ticket, manyItems) {
        const text = make('div', 'd-flex flex-wrap align-items-center column-gap-2');
        text.append(make('span', 'text-body-secondary', `#${ticket.id}`), seatText(ticket));
        if (manyItems) text.append(make('span', 'small text-body-secondary', ticket.item || ''));
        return text;
    }

    function ticketActions(ticket, style) {
        const actions = make('div', 'd-flex align-items-center gap-2 flex-shrink-0');
        if (ticket.checked_in) {
            actions.append(make('span', 'badge text-bg-success', 'Checked in'),
                makeButton(`out${ticket.id}`, 'btn-sm btn-outline-secondary', 'Undo', () => save([ticket], false)));
        } else {
            const button = makeButton(`in${ticket.id}`, style, 'Check In', () => save([ticket], true));
            if (ticket.user.minor === 'waiting') button.disabled = true; // the waiver comes first
            actions.append(button);
        }
        return actions;
    }

    // Whether they still have to agree to the policy, or to hand in the waiver for people under 18.
    function waiverLine(user) {
        const line = make('div', 'd-flex flex-wrap align-items-center gap-2');
        const add = (color, text) => line.append(make('span', `badge text-bg-${color} text-wrap text-start`, text));
        const button = (action, text) => line.append(makeButton(`${action}${user.id}`, 'btn-sm btn-outline-light', text, () => saveWaiver(user, action)));
        if (user.minor === 'received') {
            add('info', `Under 18, waiver received${user.photos ? `, ${user.photos} ${user.photos === 1 ? 'photo' : 'photos'}` : ''}`);
            line.append(photoButton(user, user.photos ? 'Add Photo' : 'Take Photo'));
            button('undo', 'Undo');
        } else if (user.minor === 'waiting') {
            add('danger', 'Under 18, needs a signed waiver');
            line.append(photoButton(user, 'Take Photo of Waiver'));
            button('received', 'Received, No Photo');
            button('adult', 'Is 18 or Older');
        } else if (user.noPolicy) {
            add('danger', 'Has not agreed to the policy');
            line.append(makeButton(`agreed${user.id}`, 'btn-sm btn-outline-success', 'Agreed, 18 or Older', () => saveAgreed(user, true)));
            button('minor', 'Under 18');
            button('received', 'Signed the Waiver');
            const policy = make('a', '', 'our event policy');
            Object.assign(policy, { href: '/policy', target: '_blank' });
            const ask = make('div', 'small text-body-secondary w-100', 'Ask: “Do you agree to ');
            ask.append(policy, ', and are you 18 or older?”');
            line.append(ask);
        }
        if (line.children.length) line.classList.add('my-1');
        return line;
    }

    // What still has to be paid for these tickets. One order can have several of them, and some can be someone else's by now.
    const dollars = (cents) => `$${(cents / 100).toFixed(2)}`;
    function dueLines(shown) {
        const orders = new Map(shown.filter((ticket) => ticket.due).map((ticket) => [ticket.due.order, ticket.due]));
        return [...orders.values()].map((due) => {
            const line = make('div', 'd-flex flex-wrap align-items-center gap-2 my-1');
            const others = due.buyer.id === shown[0].user.id ? '' : `, reserved by ${due.buyer.name}`;
            line.append(make('span', 'badge text-bg-warning text-wrap text-start', `Has to pay ${dollars(due.cents)} for ${countOf(due.tickets)}${others}`),
                makeButton(`cash${due.order}`, 'btn-sm btn-outline-success', 'Paid Cash', () => savePaid(due, 'cash')),
                makeButton(`other${due.order}`, 'btn-sm btn-outline-light', 'Paid Another Way', () => savePaid(due, 'other')));
            return line;
        });
    }
    async function savePaid(due, method) {
        if (!window.confirm(`Did you get ${dollars(due.cents)}${method === 'cash' ? ' in cash' : ''} for order #${due.order} by ${due.buyer.name}?`)) return;
        notice.hidden = true;
        if (await savePolicy('paid', { order: due.order, method })) say(`Order #${due.order} by ${due.buyer.name} is paid. If that was a mistake, an admin can undo it in Sales.`);
    }

    function say(text, ...buttons) {
        notice.replaceChildren(make('span', '', text), ...buttons);
        notice.hidden = false;
    }

    async function saveWaiver(user, action) {
        notice.hidden = true;
        if (await savePolicy('waiver', { user_id: user.id, action }) && action === 'received') say(`Noted the waiver of ${user.name}`, photoButton(user, 'Take Photo'));
    }

    // Takes a photo of someone's signed waiver. It can't be opened here afterwards, only by super admins.
    const camera = document.getElementById('checkin_photo');
    let photoOf = null;
    function photoButton(user, text) {
        return makeButton(`photo${user.id}`, 'btn-sm btn-outline-light', text, () => {
            photoOf = user;
            camera.click();
        });
    }
    camera.addEventListener('change', async () => {
        const user = photoOf;
        const [file] = camera.files;
        if (!file) return;
        notice.hidden = true;
        const form = new FormData();
        form.append('user_id', user.id);
        try {
            const bitmap = await createImageBitmap(file);
            form.append('photo', await shrink(bitmap, 2400, 0.85), 'waiver.jpg');
            bitmap.close();
        } catch {
            return showProblem("That photo can't be read. Try again.");
        } finally {
            camera.value = ''; // so the same file can be chosen again
        }
        if (await savePolicy('photo', form)) say(`Saved the photo of the waiver of ${user.name}`, photoButton(user, 'Add Another'));
    });

    // Notes that they agreed out loud. The line then goes away, so it can be undone from the notice.
    async function saveAgreed(user, agreed) {
        notice.hidden = true;
        if (!await savePolicy('agreed', { user_id: user.id, agreed }) || !agreed) return;
        say(`Noted that ${user.name} agreed to the policy`, makeButton('undo', 'btn-sm btn-outline-light', 'Undo', () => saveAgreed(user, false)));
    }

    // Sends values, or a form with a photo. Returns whether it was saved.
    async function savePolicy(url, values) {
        let saved = false;
        saving = true;
        showProblem('');
        show();
        try {
            const response = await fetch(`/api/admin/checkin/${url}`, {
                method: 'POST',
                ...values instanceof FormData ? { body: values } : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(values) },
            });
            saved = response.ok;
            if (saved) tickets = (await response.json()).tickets;
            else showProblem(response.status === 400 ? await response.text() : 'That was not saved. Refresh the page and try again.');
        } catch {
            showProblem('Could not reach the site, so that was not saved. Please try again.');
        }
        saving = false;
        show();
        return saved;
    }

    // One person, with every ticket of theirs that is being shown. A single ticket goes on the person's own line.
    function personCard(shown, manyItems) {
        const { user } = shown[0];
        const waiting = shown.filter((ticket) => !ticket.checked_in);
        const all = tickets.filter((ticket) => ticket.user.id === user.id);
        const card = make('div', 'card mb-2');
        const body = make('div', 'card-body py-2');
        const top = make('div', 'd-flex align-items-center gap-3');
        if (user.steamAvatar) {
            const avatar = make('img', 'rounded');
            avatar.src = user.steamAvatar;
            avatar.alt = '';
            avatar.width = 48;
            avatar.height = 48;
            top.append(avatar);
        }
        const text = make('div', 'flex-grow-1 text-break');
        const name = make('div', 'fs-5 lh-sm', user.name);
        if (/^\d+$/.test(user.steamID || '')) {
            const link = make('a', 'small fs-6 ms-2 link-secondary', 'Steam');
            link.href = `https://steamcommunity.com/profiles/${user.steamID}`;
            link.target = '_blank';
            link.rel = 'noopener';
            link.title = 'Steam profile';
            name.append(link);
        }
        text.append(name);
        if (user.payer) text.append(make('div', '', `Paid as ${user.payer}`));
        text.append(waiverLine(user), ...dueLines(shown));
        if (shown.length === 1) text.append(ticketDetails(shown[0], manyItems));
        if (all.length > 1) {
            text.append(make('div', 'small text-body-secondary', `${all.filter((ticket) => ticket.checked_in).length} of ${countOf(all.length)} checked in`));
        }
        top.append(text);
        body.append(top);
        card.append(body);
        if (shown.length === 1) {
            top.append(ticketActions(shown[0], 'btn-success'));
            return card;
        }
        if (waiting.length > 1) {
            const button = makeButton(`all${user.id}`, 'btn-success flex-shrink-0', `Check In All ${waiting.length}`, () => save(waiting, true));
            if (user.minor === 'waiting') button.disabled = true;
            top.append(button);
        }
        const rows = make('div', 'mt-2');
        for (const ticket of shown) {
            const row = make('div', 'd-flex justify-content-between align-items-center gap-2 border-top py-2');
            row.append(ticketDetails(ticket, manyItems), ticketActions(ticket, 'btn-sm btn-outline-success'));
            rows.append(row);
        }
        body.append(rows);
        return card;
    }

    function show() {
        const done = tickets.filter((ticket) => ticket.checked_in).length;
        document.getElementById('checkin_progress').textContent = `${done} of ${countOf(tickets.length)} checked in`;
        document.getElementById('checkin_bar').style.width = `${tickets.length ? (done / tickets.length) * 100 : 0}%`;
        for (const button of document.querySelectorAll('[data-filter]')) {
            const name = button.dataset.filter;
            button.classList.toggle('active', name === filter);
            button.setAttribute('aria-pressed', name === filter);
            const number = tickets.filter(filters[name]).length;
            button.querySelector('.badge').textContent = number;
            if (name === 'due') button.hidden = !number && filter !== 'due';
        }

        const wanted = searchBox.value.trim().toLowerCase();
        const people = new Map();
        for (const ticket of tickets.filter((entry) => filters[filter](entry) && matches(entry, wanted))) {
            people.set(ticket.user.id, [...(people.get(ticket.user.id) || []), ticket]);
        }
        const manyItems = new Set(tickets.map((ticket) => ticket.item)).size > 1;
        const focused = document.activeElement?.dataset.key;
        list.replaceChildren(...[...people.values()].map((shown) => personCard(shown, manyItems)));
        if (focused) list.querySelector(`[data-key="${focused}"]`)?.focus();

        if (people.size) return;
        list.append(make('p', 'text-body-secondary', tickets.length ? 'Nobody found here.' : 'No tickets for this event yet.'));
        const hidden = filter === 'all' ? 0 : tickets.filter((ticket) => matches(ticket, wanted)).length;
        if (wanted && hidden) {
            list.append(makeButton('everyone', 'btn-outline-primary', `Show ${countOf(hidden)} matching under Everyone`, () => setFilter('all')));
        }
    }

    function setFilter(name) {
        filter = name;
        show();
    }

    // Says what was just done. Checking someone in can hide them from the list, so it can be undone from here.
    function showNotice(changed, checkedIn) {
        const names = [...new Set(changed.map((ticket) => ticket.user.name))].join(', ');
        notice.replaceChildren(make('span', '', `${checkedIn ? 'Checked in' : 'No longer checked in:'} ${names} (${changed.map((ticket) => `#${ticket.id}`).join(', ')})`));
        const unseated = changed.filter((ticket) => !ticket.seat).length;
        if (checkedIn && unseated) notice.append(make('strong', 'text-warning', `${countOf(unseated)} with no seat picked`));
        if (checkedIn) notice.append(makeButton('undo', 'btn-sm btn-outline-light', 'Undo', () => save(changed, false)));
        notice.hidden = false;
    }

    async function save(chosen, checkedIn) {
        const unpaid = checkedIn && [...new Set(chosen.filter((ticket) => ticket.due).map((ticket) => ticket.due))][0];
        if (unpaid && !window.confirm(`${chosen[0].user.name} still has to pay ${dollars(unpaid.cents)}. Check in anyway?`)) return;
        saving = true;
        showProblem('');
        notice.hidden = true;
        show();
        let changed = null;
        try {
            const response = await fetch('/api/admin/checkin', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ tickets: chosen.map((ticket) => ticket.id), checked_in: checkedIn }),
            });
            if (response.ok) {
                const ids = (await response.json()).changed;
                const all = chosen.map((ticket) => ticket.id);
                tickets = tickets.map((ticket) => (all.includes(ticket.id) ? { ...ticket, checked_in: checkedIn } : ticket));
                changed = chosen.filter((ticket) => ids.includes(ticket.id));
                if (changed.length < chosen.length) {
                    showProblem(`${countOf(chosen.length - changed.length)} had already been ${checkedIn ? 'checked in' : 'changed'}, maybe at another desk.`);
                }
            } else {
                showProblem(response.status === 400 ? await response.text() : 'That was not saved. Refresh the page and try again.');
            }
        } catch {
            showProblem('Could not reach the site, so that was not saved. Please try again.');
        }
        saving = false;
        if (changed?.length) showNotice(changed, checkedIn);
        show();
        // Ready for the next person: typing replaces the last name.
        if (changed) searchBox.select();
    }

    // Keeps up with other desks, and with people picking seats.
    async function refresh() {
        if (saving || document.hidden) return;
        const before = tickets;
        try {
            const response = await fetch('/admin/checkindata');
            if (!response.ok) throw new Error(`Status ${response.status}`);
            const latest = (await response.json()).tickets;
            document.getElementById('checkin_stale').hidden = true;
            // Skip it if something was saved in the meantime, because it may be older than that.
            if (saving || tickets !== before || JSON.stringify(latest) === JSON.stringify(tickets)) return;
            tickets = latest;
            show();
        } catch {
            document.getElementById('checkin_stale').hidden = false;
        }
    }

    searchBox.addEventListener('input', show);
    searchBox.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
            searchBox.value = '';
            show();
        }
        // Enter goes to the first Check In button, and Enter again presses it.
        if (event.key === 'Enter') {
            event.preventDefault();
            list.querySelector('[data-key^="all"], [data-key^="in"]')?.focus();
        }
    });
    for (const button of document.querySelectorAll('[data-filter]')) {
        button.addEventListener('click', () => setFilter(button.dataset.filter));
    }
    setInterval(refresh, 10000);
    document.addEventListener('visibilitychange', refresh);
    show();
    searchBox.focus();
    return { refresh };
}
