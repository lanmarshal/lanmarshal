// My Computers on the profile page, and which ones someone brought to their events.

// Picks what we need out of the text from Steam's Help > System Information. Returns only what it found.
// Lines can be indented below their section, or not at all, depending on how the text was copied.
function parseSteamInfo(text) {
    const line = (name, part = text) => new RegExp(`^[ \\t]*${name}:[ \\t]*(\\S.*?)[ \\t]*$`, 'im').exec(part)?.[1].replace(/\s+/g, ' ');
    const found = {};
    const cpu = line('CPU Brand');
    if (cpu) found.cpu = cpu.replace(/\((R|TM)\)/gi, '').replace(/ CPU\b| Processor\b| \d+-Core\b| @.*$/gi, '').replace(/ +/g, ' ').trim();
    // The sound card has a "Driver" too, so only look in the part about the video card.
    const card = /^[ \t]*Video Card:[ \t]*$([\s\S]*?)(?=^[ \t]*(?:Sound card|Memory):|(?![\s\S]))/im.exec(text)?.[1] || '';
    const gpu = line('Driver', card);
    // On Linux this can be "AMD AMD Radeon RX 6800 (radeonsi, navi21, ...)" or "NVIDIA Corporation NVIDIA GeForce ...".
    if (gpu) {
        found.gpu = gpu.replace(/\((R|TM)\)/gi, '').replace(/ Corporation\b/i, '').replace(/^(\w+) (?=\1\b)/i, '')
            .replace(/\/PCIe.*$/i, '').replace(/ \([^)]*(,|radeonsi|radv|llvm).*$/i, '').trim();
    }
    const screen = /^(\d{3,5}) x (\d{3,5})$/.exec(line('Primary Display Resolution') || '');
    const rate = /^(\d+) Hz$/i.exec(line('Monitor Refresh Rate') || '')?.[1];
    if (screen) found.monitor = `${screen[1]} x ${screen[2]}${rate ? `, ${rate} Hz` : ''}`;
    // Part of the memory can be taken by the system, so round up to what was bought.
    const memory = Number(/^(\d+) ?MB$/i.exec(line('RAM') || '')?.[1]);
    if (memory) found.memory = memory > 3500 ? `${Math.ceil(memory / 2048) * 2} GB` : `${memory} MB`;
    // The drives themselves, such as "1000G,512G". Without those, the space on the disk with Steam.
    const size = (gigabytes) => (gigabytes >= 950 ? `${Number((gigabytes / 1000).toFixed(1))} TB` : `${Math.round(gigabytes)} GB`);
    const drives = new Map(); // how many there are of each
    for (const kind of ['SSD', 'HDD']) {
        for (const entry of (line(`${kind} sizes`) || '').split(',')) {
            const [, number, unit] = /^ *([\d.]+) ?([GT])B? *$/i.exec(entry) || [];
            if (!Number(number)) continue;
            const drive = `${size(number * (/t/i.test(unit) ? 1000 : 1))} ${kind}`;
            drives.set(drive, (drives.get(drive) || 0) + 1);
        }
    }
    const space = Number(/^(\d+) ?MB$/i.exec(line('Total Hard Disk Space Available') || '')?.[1]) * 1048576;
    if (drives.size) found.storage = [...drives].map(([drive, count]) => (count > 1 ? `${count} × ${drive}` : drive)).join(', ').slice(0, 200);
    else if (space) found.storage = size(space / 1e9);
    // In a desktop, "Model" is usually the motherboard. In a laptop it is the laptop itself.
    const known = (value) => (value && !/^(unknown|default string|to be filled|system )/i.test(value) ? value : '');
    const model = known(line('Model'));
    if (model && /^desktop$/i.test(line('Form Factor') || '')) {
        const maker = known(line('Manufacturer')).replace(/^ASUSTeK.*/i, 'ASUS').replace(/^Micro-Star.*/i, 'MSI').replace(/^Gigabyte.*/i, 'Gigabyte');
        found.motherboard = `${maker} ${model}`.trim().slice(0, 100);
    }
    return found;
}

function manageComputers(data) {
    const get = (id) => document.getElementById(id);
    const form = get('computer_form');
    const fields = form.elements;
    const dialog = new bootstrap.Modal(get('computer_dialog'));
    const MAX_PHOTOS = 5;
    let open = null; // what the dialog changes: { computer } or { copy }, or {} for a new computer
    let photos = []; // in the dialog: { file } for saved ones, and { blob, small, url } for new ones

    const button = (text, style, action, label) => {
        const element = make('button', `btn btn-sm btn-outline-${style}`, text);
        element.type = 'button';
        if (label) element.setAttribute('aria-label', label);
        element.addEventListener('click', () => action(element));
        return element;
    };
    function update({ computers, brought }) {
        data = { computers, brought };
        draw();
    }
    async function send(url, body, element) {
        if (element) element.disabled = true;
        const { reply, error } = await sendJSON(url, body);
        if (element) element.disabled = false;
        showMessage('computers_problem', error);
        if (error) get('computers_problem').scrollIntoView({ block: 'center' });
        if (reply) update(reply);
    }

    // ---- The lists ----

    function drawComputer(computer) {
        const { id, specs, shared, hidden, retired } = computer;
        const card = make('div', 'card mb-3');
        const body = make('div', 'card-body');
        const top = make('div', 'd-flex flex-wrap justify-content-between gap-2');
        const name = make('h5', 'mb-0 text-break', specs.name);
        if (hidden) name.append(' ', make('span', 'badge text-bg-warning', 'Hidden by staff'));
        else name.append(' ', make('span', `badge ${shared ? 'text-bg-success' : 'text-bg-secondary'}`, shared ? 'Others can see it' : 'Only you'));
        const tools = make('div', 'd-flex gap-2');
        tools.append(
            button('Edit', 'primary', () => edit({ computer }), `Edit ${specs.name}`),
            button('Delete', 'danger', (element) => {
                if (window.confirm(`Delete ${specs.name}? What is kept with past events stays.${retired ? '' : ' If you just stopped using it, you can mark it as retired instead.'}`)) send(`/api/computers/${id}/delete`, {}, element);
            }, `Delete ${specs.name}`),
        );
        top.append(name, tools);
        body.append(top, computerDetails(computer));
        card.append(body);
        return card;
    }

    // What someone brings to an event that isn't over.
    function drawBringing(box) {
        const event = box.dataset.bringing;
        const chosen = (data.brought[event] || []).map((entry) => entry.computer_id);
        box.replaceChildren(make('div', 'mb-1', 'What are you bringing? (optional, just for fun)'));
        const list = data.computers.filter((computer) => !computer.retired || chosen.includes(computer.id));
        if (!list.length) return box.append(button('Add a computer', 'primary', () => edit({})));
        for (const { id, specs } of list) {
            const line = make('div', 'form-check');
            const check = make('input', 'form-check-input');
            Object.assign(check, { type: 'checkbox', id: `bring_${event}_${id}`, checked: chosen.includes(id) });
            check.addEventListener('change', () => send(`/api/computers/events/${event}`, { computers: check.checked ? [...chosen, id] : chosen.filter((entry) => entry !== id) }, check));
            const label = make('label', 'form-check-label text-break', specs.name);
            label.htmlFor = check.id;
            line.append(check, label);
            box.append(line);
        }
    }

    // What is kept with an event that is over.
    function drawBrought(box) {
        const event = box.dataset.brought;
        const copies = data.brought[event] || [];
        box.replaceChildren(...copies.map((copy) => {
            const card = make('details', 'mb-1');
            card.append(make('summary', 'text-break', `Played on ${copy.specs.name}`), computerDetails(copy));
            const tools = make('div', 'd-flex gap-2 mb-2');
            tools.append(
                button('Edit', 'primary', () => edit({ copy }), `Edit ${copy.specs.name} at this event`),
                button('Remove', 'danger', (element) => { if (window.confirm(`Remove ${copy.specs.name} from this event?`)) send(`/api/computers/brought/${copy.id}/delete`, {}, element); }, `Remove ${copy.specs.name} from this event`),
            );
            card.append(tools);
            return card;
        }));
        const left = data.computers.filter((computer) => !copies.some((copy) => copy.computer_id === computer.id));
        if (!left.length) return;
        const select = make('select', 'form-select form-select-sm w-auto mw-100 mt-1');
        select.setAttribute('aria-label', 'Add a computer to this event');
        select.append(new Option(copies.length ? 'Add another computer…' : 'What did you bring? (optional)', ''), ...left.map((computer) => new Option(computer.specs.name, computer.id)));
        select.addEventListener('change', () => { if (select.value) send(`/api/computers/events/${event}`, { computers: [Number(select.value)] }, select); });
        box.append(select);
    }

    function draw() {
        const current = data.computers.filter((computer) => !computer.retired);
        const retired = data.computers.filter((computer) => computer.retired);
        get('computers_list').replaceChildren(...current.map(drawComputer));
        get('computers_retired').hidden = !retired.length;
        get('computers_retired_list').replaceChildren(...retired.map(drawComputer));
        document.querySelectorAll('[data-bringing]').forEach(drawBringing);
        const opened = [...document.querySelectorAll('[data-brought] details')].filter((entry) => entry.open).map((entry) => entry.dataset.copy);
        document.querySelectorAll('[data-brought]').forEach((box) => {
            drawBrought(box);
            [...box.querySelectorAll('details')].forEach((entry, index) => {
                entry.dataset.copy = data.brought[box.dataset.brought][index].id;
                entry.open = opened.includes(entry.dataset.copy);
            });
        });
    }

    // ---- The dialog ----

    function drawPhotos() {
        get('computer_photo_list').replaceChildren(...photos.map((photo) => {
            const figure = make('figure');
            figure.append(computerPhoto(photo, 'this computer'), button('Remove', 'danger', () => {
                photos = photos.filter((entry) => entry !== photo);
                if (photo.url) URL.revokeObjectURL(photo.url);
                drawPhotos();
            }, 'Remove this picture'));
            return figure;
        }));
        get('computer_photos').disabled = photos.length >= MAX_PHOTOS;
    }
    function edit(target) {
        open = target;
        const entry = target.computer || target.copy;
        form.reset();
        for (const [name, value] of Object.entries(entry?.specs || {})) if (fields[name]) fields[name].value = value ?? '';
        fields.shared.checked = Boolean(target.computer?.shared);
        fields.retired.checked = Boolean(target.computer?.retired);
        photos = (entry?.photos || []).map(({ file }) => ({ file }));
        get('computer_title').textContent = entry ? `Edit ${entry.specs.name}` : 'Add Computer';
        get('computer_choices').hidden = Boolean(target.copy);
        get('computer_copy_note').hidden = !target.copy;
        get('steam_info').open = false;
        get('steam_result').textContent = '';
        showMessage('computer_problem', '');
        drawPhotos();
        dialog.show();
    }
    get('computer_add').addEventListener('click', () => edit({}));

    get('steam_text').addEventListener('input', () => {
        const found = parseSteamInfo(get('steam_text').value);
        const names = Object.keys(found);
        for (const name of names) fields[name].value = found[name];
        get('steam_result').textContent = names.length ? `Filled in: ${names.map((name) => COMPUTER_SPECS[name].toLowerCase()).join(', ')}. Check if it is right.` : get('steam_text').value.trim() ? 'Nothing found. It only works with the English text from Steam.' : '';
        if (names.length) get('steam_text').value = '';
    });

    get('computer_photos').addEventListener('change', async ({ target }) => {
        const files = [...target.files];
        get('computer_save').disabled = true;
        const problems = [];
        for (const file of files) {
            if (photos.length >= MAX_PHOTOS) {
                problems.push(`A computer can have up to ${MAX_PHOTOS} pictures.`);
                break;
            }
            try {
                const bitmap = await createImageBitmap(file);
                const blob = await shrink(bitmap, 2048, 0.85);
                photos.push({ blob, small: await shrink(bitmap, 480, 0.8), url: URL.createObjectURL(blob) });
                bitmap.close();
            } catch {
                problems.push(`Your browser can't read ${file.name}. Try saving it as a JPG first.`);
            }
        }
        target.value = '';
        get('computer_save').disabled = false;
        showMessage('computer_problem', problems.join(' '));
        drawPhotos();
    });

    async function upload(url, photo) {
        const body = new FormData();
        body.append('photo', photo.blob, 'photo.jpg');
        body.append('small', photo.small, 'small.jpg');
        try {
            const response = await fetch(url, { method: 'POST', body });
            const reply = await response.json().catch(() => ({}));
            return response.ok ? { reply } : { error: reply.error || 'A picture could not be saved. Try again' };
        } catch {
            return { error: 'Could not reach the site. Check your connection and try again' };
        }
    }
    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const save = get('computer_save');
        const { computer, copy } = open;
        const body = { photos: photos.filter((photo) => photo.file).map((photo) => photo.file) };
        for (const name of ['name', 'story', ...Object.keys(COMPUTER_SPECS)]) body[name] = fields[name].value;
        for (const name of ['from', 'to']) body[name] = fields[name].value ? Number(fields[name].value) : null;
        if (!copy) Object.assign(body, { id: computer?.id, shared: fields.shared.checked, retired: fields.retired.checked });
        save.disabled = true;
        showMessage('computer_problem', '');
        let { reply, error } = await sendJSON(copy ? `/api/computers/brought/${copy.id}` : '/api/computers', body);
        if (reply) {
            const place = copy ? `brought/${copy.id}` : reply.id;
            // From here on it exists, so trying again after a problem with a picture must not add it twice.
            if (!copy) open = { computer: { id: reply.id } };
            for (const photo of photos.filter((entry) => entry.blob)) {
                const before = new Set(filesOf(reply, copy, open));
                const answer = await upload(`/api/computers/${place}/photos`, photo);
                if (answer.error) { error = answer.error; break; }
                reply = answer.reply;
                photo.file = filesOf(reply, copy, open).find((file) => !before.has(file));
                delete photo.blob;
            }
            update(reply);
        }
        save.disabled = false;
        showMessage('computer_problem', error);
        if (!error) dialog.hide();
    });
    // The pictures that are saved for what the dialog changes.
    function filesOf(reply, copy, { computer }) {
        const entry = copy ? Object.values(reply.brought).flat().find((row) => row.id === copy.id) : reply.computers.find((row) => row.id === computer.id);
        return entry.photos.map((photo) => photo.file);
    }
    draw();
}
