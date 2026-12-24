// The event's schedule, for visitors and for staff. Times are shown in the visitor's own time zone, as in datetime.js,
// so the days are worked out here and not on the server.

const scheduleTime = (moment) => new Date(moment).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const scheduleDay = (moment) => new Date(moment).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

// When an item ends, such as "9:00 PM", or "Sat 2:00 AM" if that is another day.
function scheduleEnd(item) {
    if (!item.date_stop) return '';
    const sameDay = new Date(item.date_start).toDateString() === new Date(item.date_stop).toDateString();
    return (sameDay ? '' : `${new Date(item.date_stop).toLocaleDateString('en-US', { weekday: 'short' })} `) + scheduleTime(item.date_stop);
}

const wholeMinute = (moment) => new Date(moment).setSeconds(0, 0); // people choose whole minutes, but an event can have seconds

// 'before' or 'after' when an item starts outside the event, or null.
function scheduleOutside(item, start, stop) {
    if (!start || !stop) return null;
    const time = wholeMinute(item.date_start);
    return time < wholeMinute(start) ? 'before' : time > wholeMinute(stop) ? 'after' : null;
}

// The items in order, with a "mark" where the event starts and where it ends.
function scheduleWithMarks(items, start, stop) {
    if (!start || !stop || !items.length) return items;
    const before = items.filter((item) => scheduleOutside(item, start, stop) === 'before');
    const after = items.filter((item) => scheduleOutside(item, start, stop) === 'after');
    const during = items.filter((item) => !scheduleOutside(item, start, stop));
    return [...before, { mark: 'Event Starts', date_start: start }, ...during, { mark: 'Event Ends', date_start: stop }, ...after];
}

// Items that are already in order, as a list of { day, items }.
function scheduleDays(items) {
    const days = [];
    for (const item of items) {
        const key = new Date(item.date_start).toDateString();
        if (days.at(-1)?.key !== key) days.push({ key, day: scheduleDay(item.date_start), items: [] });
        days.at(-1).items.push(item);
    }
    return days;
}

// 'past', 'now' or 'later'. Something without an end counts as happening for its first half hour.
// A tournament that has started says so itself.
function scheduleState(item, now = new Date()) {
    if (item.state) return item.state;
    const start = new Date(item.date_start);
    if (start > now) return 'later';
    const stop = item.date_stop ? new Date(item.date_stop) : new Date(start.getTime() + 30 * 60 * 1000);
    return stop > now ? 'now' : 'past';
}

function scheduleElement(tag, className, ...content) {
    const element = document.createElement(tag);
    element.className = className;
    element.append(...content);
    return element;
}

// The dialog for adding or editing an item, in partials/schedule_dialog. Returns { add, open }.
// "saved" gets the site's reply.
function scheduleForm({ start, stop, url, addTitle, saved }) {
    const get = (id) => document.getElementById(id);
    const form = get('schedule_form');
    const fields = form.elements;
    const dialog = new bootstrap.Modal(get('schedule_dialog'));
    let editing = null; // the item's ID, or null for a new one
    let length = null; // milliseconds between start and end, kept when the start moves
    let latest = start; // where the next new item probably starts

    // Usually a typo in the date, but setting up early is fine, so it can still be saved.
    function checkDates() {
        const date_start = getDateInput(fields.date_start);
        get('schedule_outside').hidden = !date_start || !scheduleOutside({ date_start }, start, stop);
    }
    function measure() {
        const [from, to] = [getDateInput(fields.date_start), getDateInput(fields.date_stop)];
        length = from && to && to > from ? new Date(to) - new Date(from) : null;
    }
    function fillStop() {
        const from = getDateInput(fields.date_start);
        if (from && length) setDateInput(fields.date_stop, new Date(from).getTime() + length);
    }

    function open(item, id) {
        editing = id;
        form.reset();
        for (const name of ['title', 'location', 'description']) fields[name].value = item[name] || '';
        fields.kind.value = item.kind || 'general';
        if (fields.visible) fields.visible.checked = item.visible ?? true;
        setDateInput(fields.date_start, item.date_start);
        setDateInput(fields.date_stop, item.date_stop);
        get('schedule_title').textContent = id ? 'Edit Item' : addTitle;
        showMessage('schedule_form_problem');
        measure();
        checkDates();
        dialog.show();
    }
    function add() {
        open({ date_start: latest }, null);
        length = 30 * 60 * 1000; // until another end is chosen
        fillStop();
    }

    get('schedule_dialog').addEventListener('shown.bs.modal', () => fields.title.focus());
    fields.date_start.addEventListener('change', () => {
        fillStop();
        checkDates();
    });
    fields.date_stop.addEventListener('change', measure);
    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const values = {
            id: editing,
            title: fields.title.value,
            location: fields.location.value,
            description: fields.description.value,
            kind: fields.kind.value,
            visible: fields.visible?.checked,
            date_start: getDateInput(fields.date_start),
            date_stop: getDateInput(fields.date_stop),
        };
        get('schedule_save').disabled = true;
        const { reply, error } = await sendJSON(url, values);
        get('schedule_save').disabled = false;
        showMessage('schedule_form_problem', error);
        if (error) return;
        latest = values.date_stop || values.date_start;
        dialog.hide();
        saved(reply);
    });
    return { add, open };
}

// The public page.
function showSchedule({ kinds, items, waiting, start, stop }) {
    const list = document.getElementById('schedule_list');
    const filters = document.getElementById('schedule_filters');
    const mine = document.getElementById('schedule_waiting');
    let wanted = ''; // the kind to show, or '' for all

    function card(item, state, quiet) {
        const end = scheduleEnd(item);
        const title = scheduleElement('h4', 'h5 mb-0', item.title);
        if (item.tournament) {
            const link = scheduleElement('a', 'link-light', item.title);
            link.href = `/tournaments/${item.tournament}`;
            title.replaceChildren(link);
        }
        const heading = scheduleElement('div', 'd-flex flex-wrap align-items-center column-gap-3', title, scheduleElement('span', 'kind-label', kinds[item.kind] || 'General'));
        if (state === 'now') heading.append(scheduleElement('span', 'badge text-bg-warning', 'Happening now'));
        const body = scheduleElement('div', 'schedule-card', heading);
        if (item.location) {
            const icon = scheduleElement('i', 'fa-solid fa-location-dot me-1');
            icon.setAttribute('aria-hidden', 'true');
            body.append(scheduleElement('div', 'small text-body-secondary mt-1', icon, item.location));
        }
        if (item.description) body.append(scheduleElement('div', 'schedule-details mt-2', item.description));
        const time = scheduleElement('div', 'schedule-time', scheduleElement('div', 'fw-semibold', scheduleTime(item.date_start)));
        if (end) time.append(scheduleElement('div', 'small text-body-secondary', `to ${end}`));
        return scheduleElement('li', `schedule-item kind-${item.kind} ${quiet ? '' : state}`, time, body);
    }

    const markLine = (mark) => scheduleElement('li', 'schedule-mark',
        scheduleElement('div', 'schedule-time fw-semibold', scheduleTime(mark.date_start)), scheduleElement('div', 'schedule-mark-line', mark.mark));

    function draw() {
        const used = Object.keys(kinds).filter((kind) => items.some((item) => item.kind === kind));
        if (!used.includes(wanted)) wanted = '';
        filters.hidden = used.length < 2;
        filters.replaceChildren(...['', ...used].map((kind) => {
            const button = scheduleElement('button', `btn btn-sm ${kind === wanted ? 'btn-light' : 'btn-outline-light'}`, kind ? kinds[kind] : 'Everything');
            button.type = 'button';
            button.dataset.kind = kind;
            button.setAttribute('aria-pressed', kind === wanted);
            return button;
        }));

        const now = new Date();
        const over = items.every((item) => scheduleState(item, now) === 'past'); // nothing to tell apart any more
        const shown = items.filter((item) => !wanted || item.kind === wanted);
        list.replaceChildren(...scheduleDays(scheduleWithMarks(shown, start, stop)).map(({ day, items: today }) => scheduleElement('section', 'mb-4',
            scheduleElement('h3', 'schedule-day h4 mb-0', day),
            scheduleElement('ol', 'list-unstyled mb-0', ...today.map((item) => (item.mark ? markLine(item) : card(item, scheduleState(item, now), over)))))));

        // Only once it is close. Before that, the first day is at the top anyway.
        const next = items.find((item) => scheduleState(item, now) === 'later');
        const soon = next && new Date(next.date_start) - now < 12 * 60 * 60 * 1000;
        const box = document.getElementById('schedule_next');
        box.hidden = !soon;
        if (soon) {
            const together = items.filter((item) => item.date_start === next.date_start && scheduleState(item, now) === 'later').map((item) => item.title).join(', ');
            const today = new Date(next.date_start).toDateString() === now.toDateString();
            box.replaceChildren(scheduleElement('strong', '', 'Up next: '), `${together} at ${scheduleTime(next.date_start)}${today ? '' : ' tomorrow'}`);
        }
        document.getElementById('schedule_none').hidden = items.length > 0;
        document.getElementById('schedule_zone').hidden = !items.length;

        mine.hidden = !waiting.length;
        mine.querySelector('ol').replaceChildren(...waiting.map((item) => {
            const element = card(item, 'later');
            element.querySelector('.schedule-time').prepend(scheduleElement('div', 'small', scheduleDay(item.date_start)));
            const button = scheduleElement('button', 'btn btn-sm btn-outline-danger mt-2', 'Take Back');
            button.type = 'button';
            button.dataset.id = item.id;
            button.setAttribute('aria-label', `Take back ${item.title}`);
            element.querySelector('.schedule-card').append(button);
            return element;
        }));
    }

    filters.addEventListener('click', (event) => {
        const button = event.target.closest('button');
        if (!button) return;
        wanted = button.dataset.kind;
        draw();
        filters.querySelector(`[data-kind="${wanted}"]`).focus();
    });
    if (items.length) {
        const zone = new Date(items[0].date_start).toLocaleTimeString('en-US', { timeZoneName: 'long' }).replace(/^[\d:]+\s*[AP]M\s*/, '');
        document.getElementById('schedule_zone').textContent = `Times are in ${zone}.`;
    }

    const update = (reply) => {
        ({ items, waiting } = reply);
        draw();
    };
    const add = document.getElementById('schedule_add'); // only for people who can suggest something
    if (add) add.addEventListener('click', scheduleForm({ start, stop, url: '/api/schedule', addTitle: 'Suggest Something', saved: update }).add);
    mine.addEventListener('click', async (event) => {
        const button = event.target.closest('button');
        if (!button || !window.confirm('Take back this suggestion?')) return;
        button.disabled = true;
        const { reply, error } = await sendJSON(`/api/schedule/${button.dataset.id}/delete`);
        button.disabled = false;
        showMessage('schedule_problem', error);
        if (reply) update(reply);
    });

    // Keeps up with the clock and with changes staff make.
    async function refresh() {
        if (document.hidden) return;
        try {
            const response = await fetch('/api/schedule');
            if (response.ok) ({ items, waiting } = await response.json());
        } catch { /* offline: keep showing what we have */ }
        if (!filters.contains(document.activeElement)) draw();
    }
    setInterval(refresh, 60 * 1000);
    document.addEventListener('visibilitychange', refresh);
    draw();
}

// The staff page.
function manageSchedule({ kinds, items, start, stop }) {
    const get = (id) => document.getElementById(id);
    const table = get('schedule_table');
    const update = (reply) => {
        items = reply.items;
        draw();
    };
    const form = scheduleForm({ start, stop, url: '/api/admin/schedule', addTitle: 'Add Item', saved: update });

    function headingRow(text) {
        const heading = scheduleElement('th', 'table-active', text);
        heading.colSpan = 5;
        heading.scope = 'rowgroup';
        return scheduleElement('tr', '', heading);
    }

    function markRow(mark) {
        const text = scheduleElement('td', 'fw-semibold', mark.mark);
        text.colSpan = 4;
        return scheduleElement('tr', 'schedule-mark-row', scheduleElement('td', 'text-nowrap fw-semibold', scheduleTime(mark.date_start)), text);
    }

    function row(item) {
        const end = scheduleEnd(item);
        const time = scheduleElement('td', 'text-nowrap', scheduleTime(item.date_start) + (end ? ` – ${end}` : ''));
        const title = scheduleElement('td', 'text-break', scheduleElement('span', 'fw-semibold', item.title));
        if (!item.visible) title.append(' ', scheduleElement('span', 'badge text-bg-secondary', 'Hidden'));
        const outside = scheduleOutside(item, start, stop);
        if (outside) title.append(' ', scheduleElement('span', 'badge text-bg-warning', outside === 'before' ? 'Before the event' : 'After the event'));
        let buttons = [['edit', 'Edit', 'primary'], ['copy', 'Copy', 'secondary'], ['delete', 'Delete', 'danger']];
        if (!item.approved) {
            time.prepend(scheduleElement('div', 'small text-body-secondary', scheduleDay(item.date_start)));
            title.append(scheduleElement('div', 'small text-body-secondary', `Suggested by ${item.by}`));
            if (item.description) title.append(scheduleElement('div', 'small schedule-details', item.description));
            buttons = [['approve', 'Approve', 'success'], ['edit', 'Edit', 'primary'], ['delete', 'Decline', 'danger']];
        }
        if (item.tournament) buttons = []; // changed on its own page
        const actions = scheduleElement('td', 'text-end text-nowrap', ...buttons.flatMap(([action, label, color]) => {
            const button = scheduleElement('button', `btn btn-sm btn-outline-${color}`, label);
            button.type = 'button';
            button.dataset.action = action;
            button.dataset.id = item.id;
            button.setAttribute('aria-label', `${label} ${item.title}`);
            return [button, ' '];
        }));
        if (item.tournament) {
            const link = scheduleElement('a', 'btn btn-sm btn-outline-primary', 'Manage');
            link.href = `/admin/tournaments/${item.tournament}`;
            link.setAttribute('aria-label', `Manage ${item.title}`);
            actions.append(link);
        }
        return scheduleElement('tr', `kind-${item.kind}`, time, title,
            scheduleElement('td', '', scheduleElement('span', 'kind-label', kinds[item.kind] || 'General')),
            scheduleElement('td', 'text-break', item.location || ''), actions);
    }

    function draw() {
        const waiting = items.filter((item) => !item.approved);
        table.replaceChildren(
            ...waiting.length ? [headingRow(`Waiting for Approval (${waiting.length})`), ...waiting.map(row)] : [],
            ...scheduleDays(scheduleWithMarks(items.filter((item) => item.approved), start, stop)).flatMap(({ day, items: today }) => [headingRow(day), ...today.map((item) => (item.mark ? markRow(item) : row(item)))]),
        );
        get('schedule_none').hidden = items.length > 0;
        get('schedule_table_box').hidden = !items.length;
    }

    get('schedule_add').addEventListener('click', form.add);
    table.addEventListener('click', async (event) => {
        const button = event.target.closest('button');
        const item = button && items.find(({ id }) => String(id) === button.dataset.id);
        if (!item) return;
        const { action } = button.dataset;
        if (action === 'edit') return form.open(item, item.id);
        if (action === 'copy') return form.open(item, null);
        if (action === 'delete' && !window.confirm(`${item.approved ? 'Delete' : 'Decline and delete'} "${item.title}"?`)) return;
        button.disabled = true;
        const { reply, error } = await sendJSON(`/api/admin/schedule/${item.id}/${action}`);
        button.disabled = false;
        showMessage('schedule_problem', error);
        if (reply) update(reply);
    });
    draw();
}
