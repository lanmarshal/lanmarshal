// The Sponsorship Manager: which companies staff have contacted, and what they said.
// Needs the markup from admin_sponsors.handlebars, and people.js and datetime.js.

// In the order they usually happen. The position is the number that is saved.
const sponsorStatuses = [
    { name: 'Not Contacted', colour: 'var(--bs-gray-500)' },
    { name: 'No Reply Yet', colour: 'var(--bs-info)' },
    { name: 'Said No', colour: 'var(--bs-danger)' },
    { name: 'In Talks', colour: 'var(--bs-warning)' },
    { name: 'Said Yes', colour: 'var(--bs-success)' },
];
const [NOT_CONTACTED, NO_REPLY, , IN_TALKS, SAID_YES] = [0, 1, 2, 3, 4];
const followUpDays = 14;

// data: { sponsors, people, me }. people are those who can be assigned. me is the visitor's user ID.
function createSponsorManager(data) {
    const byID = (id) => document.getElementById(id);
    const dialog = byID('outreach_dialog');
    const modal = new bootstrap.Modal(dialog);
    const form = byID('outreach_form');
    const fields = form.elements;
    const names = new Map(data.people.map((person) => [person.id, person.name]));
    let { sponsors } = data;
    let filter = 'all';
    let sort = { key: 'updated', down: true };
    let opened = 0; // so that a slow answer can't fill in a company opened later
    let before = ''; // the form as it was opened, to notice unsaved changes

    const dot = (status) => {
        const element = make('span', 'status-dot');
        element.style.backgroundColor = sponsorStatuses[status].colour;
        return element;
    };
    const shortDate = (moment) => new Date(moment).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
    const daysSince = (moment) => Math.floor((Date.now() - new Date(moment)) / 86400000);
    const needsFollowUp = (sponsor) => [NO_REPLY, IN_TALKS].includes(sponsor.status) && daysSince(sponsor.updatedAt) >= followUpDays;
    const answers = (sponsor) => sponsor.past.filter((entry) => entry.status !== NOT_CONTACTED); // only events where they were asked
    const yesCount = (sponsor) => sponsor.past.filter((entry) => entry.status === SAID_YES).length;
    const imageAddress = (sponsor, kind) => `/images/sponsors/${encodeURIComponent(sponsor[kind])}?${new Date(sponsor.updatedAt).getTime()}`;

    function showMessage(element, message) {
        element.textContent = message;
        element.hidden = !message;
    }

    const filters = [
        { key: 'all', name: 'All', test: () => true },
        ...sponsorStatuses.map(({ name }, status) => ({ key: String(status), name, status, test: (sponsor) => sponsor.status === status })),
        { key: 'follow', name: 'Needs Follow-Up', title: `No reply or in talks, and nothing new for ${followUpDays} days`, test: needsFollowUp },
    ];

    const columns = [
        { key: 'company', name: 'Company', value: (sponsor) => sponsor.company?.toLowerCase(), cell: companyCell },
        { key: 'status', name: 'Status', value: (sponsor) => sponsor.status, cell: statusCell },
        { key: 'assigned', name: 'Assigned To', value: (sponsor) => names.get(sponsor.assigned_to)?.toLowerCase(), cell: assignedCell },
        { key: 'past', name: 'Earlier Events', value: (sponsor) => yesCount(sponsor) * 100 + answers(sponsor).length, cell: pastCell },
        { key: 'note', name: 'Latest Note', cell: noteCell },
        { key: 'updated', name: 'Last Updated', value: (sponsor) => sponsor.updatedAt, cell: updatedCell },
        { key: 'banner', name: 'Banner', cell: (sponsor) => imageCell(sponsor, 'banner') },
        { key: 'button', name: 'Button', cell: (sponsor) => imageCell(sponsor, 'button') },
    ];

    function companyCell(sponsor) {
        const cell = make('div', 'text-break');
        const open = make('button', 'btn btn-link p-0 fw-bold text-start text-decoration-none', sponsor.company || 'No name');
        open.type = 'button'; // the row can be clicked too, but this works with a keyboard
        cell.append(open);
        const contact = [sponsor.contact, sponsor.email].filter(Boolean).join(' · ');
        if (contact) cell.append(make('div', 'small text-body-secondary', contact));
        return cell;
    }

    function statusCell(sponsor) {
        const cell = make('div', 'text-nowrap');
        cell.append(dot(sponsor.status), ` ${sponsorStatuses[sponsor.status].name}`);
        if (needsFollowUp(sponsor)) cell.append(make('div', 'small text-warning', `${daysSince(sponsor.updatedAt)} days ago`));
        return cell;
    }

    function assignedCell(sponsor) {
        if (names.has(sponsor.assigned_to)) return make('span', '', names.get(sponsor.assigned_to));
        const last = sponsor.past.find((entry) => entry.assigned)?.assigned;
        return make('span', 'small text-body-secondary', last ? `Last time: ${last}` : '');
    }

    function pastCell(sponsor) {
        const asked = answers(sponsor);
        if (!asked.length) return '';
        const yes = yesCount(sponsor);
        if (yes) return make('span', 'badge text-bg-success', `Yes ${yes} of ${asked.length}`);
        return make('span', 'small text-body-secondary', sponsorStatuses[asked[0].status].name);
    }

    function noteCell(sponsor) {
        if (!sponsor.note) return '';
        // The date matters, because it may be from an earlier event.
        const cell = make('div', 'small');
        cell.append(make('div', 'text-body-secondary', shortDate(sponsor.noted)), make('div', 'latest-note', sponsor.note));
        return cell;
    }

    function updatedCell(sponsor) {
        const cell = make('span', 'small text-nowrap', shortDate(sponsor.updatedAt));
        cell.title = formatDateTime(sponsor.updatedAt);
        return cell;
    }

    function imageCell(sponsor, kind) {
        if (!sponsor[kind]) {
            return kind === 'banner' && sponsor.status === SAID_YES ? make('span', 'badge text-bg-warning', 'Needed') : '';
        }
        const image = make('img', 'outreach-image');
        image.loading = 'lazy';
        image.alt = '';
        image.src = imageAddress(sponsor, kind);
        image.addEventListener('error', () => image.remove());
        return image;
    }

    // Everything except the status buttons, so that those can show how many each would list.
    function matchesOthers(sponsor) {
        const wanted = byID('outreach_search').value.trim().toLowerCase();
        const who = byID('outreach_who').value;
        const past = byID('outreach_past').value;
        if (wanted && ![sponsor.company, sponsor.contact, sponsor.email, sponsor.note].some((text) => (text || '').toLowerCase().includes(wanted))) return false;
        if (who === 'none' ? sponsor.assigned_to : who && sponsor.assigned_to !== Number(who)) return false;
        if (past === 'yes' && !yesCount(sponsor)) return false;
        return past !== 'new' || !answers(sponsor).length;
    }

    function compare(a, b) {
        const { value } = columns.find((column) => column.key === sort.key);
        const [one, two] = [value(a) ?? '', value(b) ?? ''];
        if (one === two) return String(a.company).localeCompare(String(b.company));
        if (one === '' || two === '') return one === '' ? 1 : -1; // blanks always go last
        return (one < two ? -1 : 1) * (sort.down ? -1 : 1);
    }

    function show() {
        const matching = sponsors.filter(matchesOthers);
        byID('outreach_filters').replaceChildren(...filters.map((entry) => {
            const button = make('button', `btn btn-sm btn-outline-${entry.key === 'follow' ? 'warning' : 'light'}`);
            button.type = 'button';
            button.classList.toggle('active', entry.key === filter);
            button.setAttribute('aria-pressed', entry.key === filter);
            if (entry.title) button.title = entry.title;
            if (entry.status !== undefined) button.append(dot(entry.status), ' ');
            button.append(`${entry.name} `, make('span', 'badge text-bg-secondary', matching.filter(entry.test).length));
            button.addEventListener('click', () => {
                filter = entry.key;
                show();
                byID('outreach_filters').querySelector('.active').focus();
            });
            return button;
        }));

        const shown = matching.filter(filters.find((entry) => entry.key === filter).test).sort(compare);
        document.querySelector('#outreach_table tbody').replaceChildren(...shown.map((sponsor) => {
            const row = make('tr');
            for (const column of columns) {
                const cell = make('td');
                cell.append(column.cell(sponsor));
                row.append(cell);
            }
            row.addEventListener('click', () => openSponsor(sponsor.id));
            return row;
        }));
        byID('outreach_none').hidden = shown.length > 0;
    }

    function showHeadings() {
        document.querySelector('#outreach_table thead tr').replaceChildren(...columns.map((column) => {
            const heading = make('th', 'text-nowrap', column.value ? undefined : column.name);
            heading.scope = 'col';
            if (!column.value) return heading;
            const current = sort.key === column.key;
            const button = make('button', 'btn btn-link p-0 text-decoration-none', `${column.name}${current ? (sort.down ? ' ▼' : ' ▲') : ''}`);
            button.type = 'button';
            if (current) heading.setAttribute('aria-sort', sort.down ? 'descending' : 'ascending');
            button.addEventListener('click', () => {
                // Names start at A. The rest start with the newest or furthest along.
                sort = { key: column.key, down: current ? !sort.down : !['company', 'assigned'].includes(column.key) };
                showHeadings();
                show();
                document.querySelector('#outreach_table [aria-sort] button').focus();
            });
            heading.append(button);
            return heading;
        }));
    }

    function fillPeople() {
        const option = (value, text) => new Option(text, value);
        const people = [...names].sort((a, b) => String(a[1]).localeCompare(String(b[1])));
        const who = byID('outreach_who');
        const chosen = who.value;
        const assigned = new Set(sponsors.map((sponsor) => sponsor.assigned_to));
        who.replaceChildren(option('', 'Assigned to anyone'), option('none', 'Not assigned'), option(data.me, 'Assigned to me'),
            ...people.filter(([id]) => id !== data.me && assigned.has(id)).map(([id, name]) => option(id, name)));
        who.value = chosen;
        if (who.selectedIndex < 0) who.value = '';
        byID('outreach_assigned').replaceChildren(option(0, 'No one'), ...people.map(([id, name]) => option(id, name)));
    }

    // The status buttons in the dialog.
    for (const [status, { name }] of sponsorStatuses.entries()) {
        const input = make('input', 'btn-check');
        Object.assign(input, { type: 'radio', name: 'save_item_status', value: status, id: `outreach_status_${status}`, autocomplete: 'off' });
        const label = make('label', 'btn btn-sm btn-outline-light');
        label.htmlFor = input.id;
        label.append(dot(status), ` ${name}`);
        byID('outreach_status').append(input, label);
    }

    const formText = () => JSON.stringify([...new FormData(form)].map(([key, value]) => [key, value instanceof File ? value.name : value]));

    function showHints() {
        const email = fields.save_item_email.value.trim();
        const link = fields.save_item_link.value.trim();
        byID('outreach_email_open').hidden = !/^[^\s@]+@[^\s@]+$/.test(email);
        byID('outreach_email_open').href = `mailto:${email}`;
        byID('outreach_link_open').hidden = !link || /^(?!https?:)[a-z][a-z\d+.-]*:/i.test(link);
        byID('outreach_link_open').href = /^https?:/i.test(link) ? link : `https://${link}`;
        byID('outreach_forgot').hidden = !fields.save_item_newnote.value.trim() || fields.save_item_status.value !== String(NOT_CONTACTED);
        const company = fields.save_item_company.value.trim().toLowerCase();
        const same = company && sponsors.find((sponsor) => sponsor.id !== Number(fields.save_item_id.value) && (sponsor.company || '').trim().toLowerCase() === company);
        showMessage(byID('outreach_same'), same ? 'Another company on the list already has this name.' : '');
    }

    function showHistory({ notes, past }) {
        const history = byID('outreach_history');
        history.replaceChildren();
        if (past.length) {
            history.append(make('h6', '', 'Earlier events'));
            const list = make('ul', 'list-unstyled small');
            for (const entry of past) {
                const line = make('li');
                line.append(dot(entry.status), ` ${entry.event}: ${sponsorStatuses[entry.status].name}${entry.assigned ? ` (${entry.assigned})` : ''}`);
                list.append(line);
            }
            history.append(list);
        }
        if (notes.length) history.append(make('h6', '', 'Notes'));
        for (const note of notes) {
            const entry = make('div', 'border-top py-2');
            entry.append(make('div', 'small text-body-secondary', `${note.author}, ${formatDateTime(note.createdAt)}`), make('div', 'note-text', note.note));
            history.append(entry);
        }
        if (!notes.length && !past.length) history.append(make('p', 'small text-body-secondary mb-0', 'No history yet.'));
    }

    function showImage(input, address) {
        const image = input.parentElement.querySelector('img');
        image.hidden = !address;
        if (address) image.src = address;
    }

    // Opens the dialog for a company, or for a new one when sponsor is null.
    function fillForm(sponsor, details) {
        form.reset();
        byID('outreach_title').textContent = sponsor ? sponsor.company : 'Add Company';
        fields.save_item_id.value = sponsor ? sponsor.id : 0;
        for (const key of ['company', 'contact', 'email', 'link']) fields[`save_item_${key}`].value = sponsor?.[key] || '';
        fields.save_item_status.value = String(sponsor?.status || 0);
        fields.save_item_assigned_to.value = String(sponsor?.assigned_to || 0);
        for (const kind of ['banner', 'button']) showImage(byID(`outreach_${kind}`), sponsor?.[kind] && imageAddress(sponsor, kind));
        showMessage(byID('outreach_form_problem'), '');
        showHistory(details);
        showHints();
        before = formText();
        modal.show();
    }

    async function openSponsor(id) {
        const number = ++opened;
        showMessage(byID('outreach_problem'), '');
        try {
            const response = await fetch(`/api/admin/sponsors/${id}`);
            if (!response.ok) throw new Error(`Status ${response.status}`);
            const details = await response.json();
            if (number !== opened) return;
            if (names.has(details.sponsor.assigned_to) || !details.sponsor.assigned_to) fillForm(details.sponsor, details);
            else throw new Error('Assigned to someone new');
        } catch {
            if (number === opened) showMessage(byID('outreach_problem'), 'Could not open that company. Refresh the page and try again.');
        }
    }

    for (const kind of ['banner', 'button']) {
        const input = byID(`outreach_${kind}`);
        input.parentElement.querySelector('img').addEventListener('error', (event) => { event.target.hidden = true; });
        input.addEventListener('change', () => { if (input.files[0]) showImage(input, URL.createObjectURL(input.files[0])); });
    }
    byID('outreach_mine').addEventListener('click', () => { fields.save_item_assigned_to.value = String(data.me); });
    byID('outreach_mine').hidden = !names.has(data.me);
    form.addEventListener('input', showHints);
    dialog.addEventListener('shown.bs.modal', () => {
        (fields.save_item_id.value === '0' ? byID('outreach_company') : byID('outreach_note')).focus();
    });
    dialog.addEventListener('hide.bs.modal', (event) => {
        if (formText() !== before && !window.confirm('Close without saving your changes?')) event.preventDefault();
    });

    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const problem = byID('outreach_form_problem');
        const button = form.querySelector('[type="submit"]');
        const company = fields.save_item_company.value.trim();
        showMessage(problem, '');
        button.disabled = true;
        try {
            const response = await fetch('/api/admin/sponsors', { method: 'POST', body: new FormData(form) });
            if (response.ok) {
                sponsors = (await response.json()).sponsors;
                before = formText();
                modal.hide();
                fillPeople();
                show();
                showMessage(byID('outreach_saved'), `Saved ${company}.`);
            } else {
                showMessage(problem, response.status === 400 ? (await response.json()).error : 'That was not saved. Refresh the page and try again.');
            }
        } catch {
            showMessage(problem, 'Could not reach the site, so that was not saved. Please try again.');
        }
        button.disabled = false;
    });

    byID('outreach_add').addEventListener('click', () => {
        opened++;
        showMessage(byID('outreach_problem'), '');
        fillForm(null, { notes: [], past: [] });
    });
    byID('outreach_search').addEventListener('input', show);
    byID('outreach_who').addEventListener('change', show);
    byID('outreach_past').addEventListener('change', show);
    dialog.addEventListener('show.bs.modal', () => showMessage(byID('outreach_saved'), ''));
    fillPeople();
    showHeadings();
    show();
}
