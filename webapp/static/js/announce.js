// The Announcements page, where people write a card for Discord.
const CARD_COLORS = { Orange: '#f8931f', Green: '#198754', Blue: '#0d6efd', Gold: '#ffc107', Red: '#dc3545', Purple: '#6f42c1' };
const CARD_EMOJI = '🎮 🕹️ 👾 🖥️ ⌨️ 🎧 🏆 🥇 🥈 🥉 ⚔️ 🎯 🎟️ 🪑 📅 ⏰ ⏳ 🕒 📍 🚪 📣 📢 🚨 ⚠️ ✅ ❌ 🛠️ 🔥 🎉 🎁 💜 🤝 🙋 👋 👀 🍕 🥤 ☕ 🌙 📸 📰 🗳️ 🚀 💰 🔗 ❓'.split(' ');

// What would make a card better, most important first. "ping" is who gets notified.
function cardAdvice(card, ping, hasPicture, later) {
    const all = [card.text, card.title, card.description, ...card.fields.flatMap((field) => [field.name, field.value])].join('\n');
    const advice = [];
    const blank = all.match(/\b(PLACE|TIME|WHAT)\b/);
    if (blank) advice.push(`Fill in ${blank[0]}.`);
    if (later && /\b(today|tonight|tomorrow|now|soon|\d+ (days?|hours?|minutes?|left|so far))\b/i.test(all)) advice.push('This is sent later. Check that words and numbers such as "tomorrow" or "3 days" are right by then.');
    if (!card.title) advice.push('Add a title. It is the first thing people read.');
    else if (card.title.length > 70) advice.push('Make the title shorter, so it fits on one or two lines on a phone.');
    if (card.title && !/\p{Extended_Pictographic}/u.test(card.title)) advice.push('Start the title with an emoji, so it stands out.');
    if (/@(everyone|here)\b/.test(all)) advice.push(ping ? 'Leave @everyone and @here out of the text. "Notify" already does that.' : 'Typing @everyone or @here notifies nobody. Choose who to notify under "Notify".');
    if (/\b\d{1,2}(:\d\d)? ?([ap]m)\b/i.test(all)) advice.push('Add times with the clock button. Then everyone sees them in their own time zone.');
    if (card.description.length > 700) advice.push('This is a lot to read. Keep the most important part, and link to the rest.');
    else if (card.description.length > 250 && !/\n/.test(card.description)) advice.push('Split the message into short paragraphs or a list.');
    if (!card.buttons.length && !card.url && !/https?:\/\//.test(all)) advice.push('Is there a page about this? Add a button that leads there.');
    if (!hasPicture && !card.image && !card.thumbnail) advice.push('A picture gets more attention.');
    return advice;
}

// "color" is the group's own.
const emptyCard = (color) => ({ text: '', title: '', url: '', description: '', color, fields: [], image: '', thumbnail: '', footer: '', buttons: [] });

function manageAnnouncements(data) {
    const get = (id) => document.getElementById(id);
    const inputs = Object.fromEntries(['text', 'title', 'url', 'description', 'color', 'image', 'thumbnail', 'footer'].map((name) => [name, get(`card_${name}`)]));
    let channels = [], roles = [];
    let topic = null; // the suggestion the card was made from
    let editing = null; // the sent card that is being changed
    let waiting = null; // the scheduled card that is being changed
    let picture = null; // a chosen file: { blob, name, url }
    let file = null; // a picture that was uploaded for an earlier card
    let saved = ''; // what the card was when it was loaded, to notice changes
    let lastInput = inputs.description; // where the emoji and time buttons put things

    const button = (text, style, action, label) => {
        const element = make('button', `btn btn-sm btn-${style}`, text);
        element.type = 'button';
        if (label) element.setAttribute('aria-label', label);
        element.addEventListener('click', action);
        return element;
    };

    // ---- Reading and filling in the form ----

    const rowsOf = (id) => [...get(id).children];
    function readForm() {
        const card = Object.fromEntries(Object.entries(inputs).map(([name, input]) => [name, input.value.trim()]));
        card.fields = rowsOf('card_fields').map((row) => ({ name: row.querySelector('.detail-name').value.trim(), value: row.querySelector('.detail-value').value.trim(), inline: row.querySelector('.detail-inline').checked })).filter((field) => field.name || field.value);
        card.buttons = rowsOf('card_buttons').map((row) => ({ label: row.querySelector('.link-label').value.trim(), url: row.querySelector('.link-url').value.trim() })).filter((entry) => entry.label || entry.url);
        return card;
    }
    const state = () => JSON.stringify([readForm(), picture?.url, file]);

    function input(className, placeholder, value, most, tag = 'input') {
        const element = make(tag, `form-control form-control-sm ${className}`);
        Object.assign(element, { placeholder, value, maxLength: most });
        element.setAttribute('aria-label', placeholder);
        return element;
    }
    function removeButton(row, label) {
        return button('✕', 'outline-danger', () => { row.remove(); show(); }, label);
    }
    let checks = 0;
    function addField({ name = '', value = '', inline = true } = {}) {
        const row = make('div', 'border rounded p-2 mb-2');
        const top = make('div', 'd-flex gap-2 mb-2');
        top.append(input('detail-name', 'Name, such as 🕒 When', name, 256), removeButton(row, 'Remove this detail'));
        const text = input('detail-value', 'Text', value, 1024, 'textarea');
        text.rows = 2;
        const check = make('div', 'form-check mt-1');
        const box = make('input', 'form-check-input detail-inline');
        Object.assign(box, { type: 'checkbox', checked: inline, id: `detail_inline_${++checks}` });
        const label = make('label', 'form-check-label small', 'Next to other details');
        label.htmlFor = box.id;
        check.append(box, label);
        row.append(top, text, check);
        get('card_fields').append(row);
        return row;
    }
    function addButton({ label = '', url = '' } = {}) {
        const row = make('div', 'd-flex flex-wrap flex-sm-nowrap gap-2 mb-2');
        const link = input('link-url', 'https://…', url, 512);
        link.type = 'url';
        row.append(input('link-label', 'Text on the button', label, 80), link, removeButton(row, 'Remove this button'));
        get('card_buttons').append(row);
        return row;
    }
    function dropPicture() {
        if (picture) URL.revokeObjectURL(picture.url);
        picture = null;
        file = null;
        get('card_picture').value = '';
    }

    // Puts a card in the form. Asks first when that would throw something away.
    function load(card, options = {}) {
        if (state() !== saved && !window.confirm('Replace the card you are working on?')) return false;
        const full = { ...emptyCard(data.accent), ...card };
        for (const [name, element] of Object.entries(inputs)) element.value = full[name];
        get('card_fields').replaceChildren();
        get('card_buttons').replaceChildren();
        full.fields.forEach(addField);
        full.buttons.forEach(addButton);
        dropPicture();
        file = options.file || null;
        topic = options.topic || null;
        editing = options.editing || null;
        waiting = options.waiting || null;
        get('announce_ping').value = '';
        get('when_now').checked = true;
        setDateInput(get('announce_time'), null);
        if (waiting) {
            get('when_later').checked = true;
            setDateInput(get('announce_time'), waiting.send_at);
            showPlace();
        }
        saved = state();
        showMessage('announce_problem', '');
        showMessage('announce_done', '');
        show();
        return true;
    }
    // Chooses the channel and who to notify of the scheduled card. The channels can arrive after someone clicked Edit.
    function showPlace() {
        get('announce_channel').value = channels.some((channel) => channel.id === waiting.channel_id) ? waiting.channel_id : '';
        if ([...get('announce_ping').options].some((option) => option.value === waiting.ping)) get('announce_ping').value = waiting.ping;
    }
    function start(card, options) {
        if (load(card, options)) get('card_editor').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    // ---- The preview ----

    function image(src, className) {
        const element = make('img', className);
        element.alt = '';
        element.src = src;
        element.addEventListener('error', () => element.replaceWith(make('div', 'small text-warning', 'This picture does not load.')));
        return element;
    }
    const isLink = (url) => /^https?:\/\/\S+$/.test(url);
    let shownPictures = ''; // pictures are only drawn again when they change, so they don't flash while typing
    function showPreview(card, ping) {
        const body = get('preview_body');
        const above = get('preview_text');
        if (card.text) drawDiscordText(above, card.text);
        else above.replaceChildren();
        if (ping) above.prepend(make('span', 'discord-mention me-1', ping));
        above.hidden = !card.text && !ping;

        const big = picture?.url || (file ? `/admin/announce/picture/${file}` : isLink(card.image) ? card.image : '');
        const small = isLink(card.thumbnail) ? card.thumbnail : '';
        if (shownPictures !== `${big} ${small}`) {
            shownPictures = `${big} ${small}`;
            get('preview_image').replaceChildren(...big ? [image(big, 'discord-image')] : []);
            get('preview_thumbnail').replaceChildren(...small ? [image(small, 'discord-thumbnail')] : []);
        }
        body.style.borderLeftColor = card.color;
        const title = get('preview_title');
        drawDiscordText(title, card.title, true);
        title.classList.toggle('discord-link', isLink(card.url));
        title.hidden = !card.title;
        drawDiscordText(get('preview_description'), card.description);
        get('preview_description').hidden = !card.description;
        // Discord puts up to three details next to each other.
        const groups = [];
        for (const field of card.fields) {
            const group = groups.at(-1);
            if (field.inline && group?.[0].inline && group.length < 3) group.push(field);
            else groups.push([field]);
        }
        get('preview_fields').replaceChildren(...groups.map((group) => {
            const line = make('div', 'discord-fields');
            line.append(...group.map((field) => {
                const box = make('div');
                const name = make('div', 'discord-field-name');
                const value = make('div');
                drawDiscordText(name, field.name, true);
                drawDiscordText(value, field.value);
                box.append(name, value);
                return box;
            }));
            return line;
        }));
        get('preview_footer').textContent = card.footer;
        get('preview_footer').hidden = !card.footer;
        const empty = !card.title && !card.description && !card.fields.length && !card.footer && !big && !small;
        get('preview_empty').hidden = !empty;
        get('preview_buttons').replaceChildren(...card.buttons.map(({ label, url }) => {
            const link = make('a', 'discord-button', `${label || 'Button'} ↗`);
            if (isLink(url)) Object.assign(link, { href: url, target: '_blank', rel: 'noopener noreferrer' });
            return link;
        }));
        return Boolean(big);
    }

    const isLater = () => !editing && get('when_later').checked;
    const pingText = () => (get('announce_ping').value ? get('announce_ping').selectedOptions[0].dataset.name : '');
    function show() {
        const card = readForm();
        const ping = editing ? '' : pingText();
        const hasPicture = showPreview(card, ping);
        const advice = cardAdvice(card, ping, hasPicture, isLater());
        const started = card.title || card.description || card.fields.length;
        get('card_advice').replaceChildren(...(started ? advice.length ? advice : ['Looks good!'] : ['Pick an idea above, or start typing. Tips for a good card show up here.']).map((text) => make('li', '', text)));
        get('card_count').textContent = `${card.description.length} of 4096`;
        for (const swatch of get('card_colors').querySelectorAll('button')) swatch.setAttribute('aria-pressed', String(swatch.dataset.color === card.color));

        const uploaded = picture || file;
        get('card_picture_now').hidden = !uploaded;
        get('card_picture_name').textContent = picture ? picture.name : 'The uploaded picture';
        inputs.image.disabled = Boolean(uploaded);

        const channel = channels.find((entry) => entry.id === get('announce_channel').value);
        get('announce_where').hidden = Boolean(editing);
        get('announce_editing').hidden = !editing && !waiting;
        if (editing) get('announce_editing_text').textContent = `You are changing the card in #${editing.channel}. Nobody is notified about that.`;
        else if (waiting) get('announce_editing_text').textContent = 'You are changing a scheduled card. It stays as it was until you save it.';
        get('announce_time_box').hidden = !isLater();
        const verb = isLater() ? waiting ? 'Save for' : 'Schedule for' : 'Send to';
        get('announce_send').textContent = editing ? 'Save Changes' : channel ? `${verb} #${channel.name}` : isLater() ? 'Schedule' : 'Send';
        get('announce_send').disabled = !editing && (!channel || (isLater() && !get('announce_time').value));
        for (const option of get('announce_ping').options) {
            const role = roles.find((entry) => entry.id === option.value);
            option.disabled = Boolean(option.value && channel && !channel.ping && !role?.mentionable);
        }
        if (!editing && get('announce_ping').selectedOptions[0]?.disabled) {
            get('announce_ping').value = '';
            show();
        }
        get('announce_ping_help').hidden = !channel || channel.ping;
    }

    // ---- Help with writing ----

    // Puts text around what is selected, or at the cursor.
    function wrap(element, before, after = '', fallback = '') {
        const { selectionStart: from, selectionEnd: to, value } = element;
        const inside = value.slice(from, to) || fallback;
        element.focus();
        element.setRangeText(before + inside + after, from, to, 'end');
        if (fallback && inside === fallback) element.setSelectionRange(from + before.length, from + before.length + inside.length);
        show();
    }
    // Puts a sign in front of each selected line.
    function prefix(sign) {
        const element = inputs.description;
        const from = element.value.lastIndexOf('\n', element.selectionStart - 1) + 1;
        const to = element.selectionEnd;
        const lines = element.value.slice(from, to).split('\n').map((line) => sign + line).join('\n');
        element.focus();
        element.setRangeText(lines, from, to, 'end');
        show();
    }
    const tools = {
        bold: () => wrap(inputs.description, '**', '**', 'bold text'),
        italic: () => wrap(inputs.description, '*', '*', 'italic text'),
        heading: () => prefix('## '),
        list: () => prefix('- '),
        quote: () => prefix('> '),
        link: () => wrap(inputs.description, '[', '](https://)', 'text of the link'),
    };
    for (const element of document.querySelectorAll('[data-tool]')) element.addEventListener('click', () => tools[element.dataset.tool]());
    get('card_emoji').append(...CARD_EMOJI.map((emoji) => button(emoji, 'dark', () => wrap(lastInput, emoji), `Add ${emoji}`)));
    get('time_add').addEventListener('click', () => {
        const moment = getDateInput(get('time_value'));
        if (moment) wrap(lastInput === inputs.title || lastInput === inputs.footer ? inputs.description : lastInput, `<t:${Math.floor(new Date(moment) / 1000)}:${get('time_style').value}>`);
        else get('time_value').focus();
    });
    get('card_colors').append(...Object.entries({ 'Your group': data.accent, ...CARD_COLORS }).filter(([name, color]) => name === 'Your group' || color !== data.accent).map(([name, color]) => {
        const swatch = button('', 'dark', () => { inputs.color.value = color; show(); }, name);
        swatch.className = 'color-swatch';
        swatch.title = name;
        swatch.style.background = color;
        swatch.dataset.color = color;
        return swatch;
    }));
    get('card_logo').addEventListener('click', () => { inputs.thumbnail.value = data.logo; show(); });

    get('card_picture').addEventListener('change', async () => {
        const [chosen] = get('card_picture').files;
        if (!chosen) return;
        showMessage('announce_problem', '');
        try {
            let blob = chosen;
            // Photos are redrawn, which also drops where they were taken. Others stay as they are, because they can move or be see-through.
            if (chosen.type === 'image/jpeg') blob = await shrink(await createImageBitmap(chosen), 2000, 0.88);
            if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(blob.type)) throw new Error('The picture must be a PNG, JPEG, GIF or WebP');
            if (blob.size > 8 * 1024 * 1024) throw new Error('The picture can be up to 8 MB');
            dropPicture();
            picture = { blob, name: chosen.name, url: URL.createObjectURL(blob) };
            inputs.image.value = '';
        } catch (error) {
            get('card_picture').value = '';
            showMessage('announce_problem', /^The picture/.test(error.message) ? error.message : 'That picture could not be read');
        }
        show();
    });
    get('card_picture_remove').addEventListener('click', () => { dropPicture(); show(); });

    // ---- Ideas ----

    const day = (date) => new Date(date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    function showIdeas() {
        const sentOn = (id) => data.sent.find((sent) => sent.topic === id)?.date;
        const plannedOn = (id) => data.scheduled.find((entry) => entry.topic === id && !entry.problem)?.send_at;
        const done = (idea) => Boolean(sentOn(idea.id) || plannedOn(idea.id));
        // What wasn't announced yet comes first.
        const list = [...data.ideas.now].sort((a, b) => done(a) - done(b));
        get('ideas_now').replaceChildren(...list.map((idea) => {
            const element = button('', 'outline-light', () => start(idea.card, { topic: idea.id }));
            element.className = 'idea btn btn-outline-secondary text-start';
            element.style.borderLeftColor = idea.card.color;
            element.append(make('div', 'fw-bold text-body text-break', idea.name), make('div', 'small text-body-secondary', idea.hint));
            if (plannedOn(idea.id)) element.append(make('span', 'badge text-bg-info me-1', `Scheduled ${day(plannedOn(idea.id))}`));
            if (sentOn(idea.id)) element.append(make('span', 'badge text-bg-success', `Announced ${day(sentOn(idea.id))}`));
            return element;
        }));
        get('ideas_none').hidden = list.length > 0;
    }
    get('ideas_templates').append(...data.ideas.templates.map((idea) => button(`${idea.card.title.split(' ')[0]} ${idea.name}`, 'outline-light', () => start(idea.card, { topic: idea.id }))));
    get('card_clear').addEventListener('click', () => load(emptyCard(data.accent)));

    // ---- Sending ----

    async function sendForm(url, body) {
        const form = new FormData();
        form.set('data', JSON.stringify(body));
        if (picture) form.set('picture', picture.blob, 'picture');
        try {
            const response = await fetch(url, { method: 'POST', body: form });
            const reply = await response.json();
            return response.ok ? { reply } : { error: reply.error || 'That did not work. Try again', lists: reply.scheduled && reply };
        } catch {
            return { error: 'Could not reach the site. Look in the channel before you try again' };
        }
    }
    get('card_form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const send = get('announce_send');
        const channel = channels.find((entry) => entry.id === get('announce_channel').value);
        if (send.disabled) return;
        const ping = editing ? '' : get('announce_ping').value;
        const send_at = isLater() ? getDateInput(get('announce_time')) : '';
        if (ping && !window.confirm(`Send this to #${channel.name}${send_at ? ` on ${formatDateTime(send_at)}` : ''} and notify ${pingText()}?`)) return;
        const changed = editing;
        const place = changed ? `/${changed.id}` : waiting ? `/scheduled/${waiting.id}` : '';
        send.disabled = true;
        showMessage('announce_problem', '');
        showMessage('announce_done', '');
        const { reply, error, lists } = await sendForm(`/api/admin/announce${place}`, { card: readForm(), file, topic, ping, channel: channel?.id, send_at });
        send.disabled = false;
        if (lists) update(lists);
        if (error) return showMessage('announce_problem', error);
        saved = state(); // so it can be replaced without asking
        load(emptyCard(data.accent));
        update(reply);
        showMessage('announce_done', changed ? 'The card was changed.' : send_at ? `The bot sends this to #${channel.name} on ${formatDateTime(send_at)}.` : `Sent to #${channel.name}.`);
    });

    function update({ sent, scheduled }) {
        Object.assign(data, { sent, scheduled });
        showIdeas();
        showScheduled();
        showSent();
    }
    // The title of a card and a line below it, for the lists.
    function cardLine(entry, below) {
        const text = make('div', 'text-break');
        const title = make('div', 'fw-bold');
        drawDiscordText(title, nameOf(entry), true);
        text.append(title, make('div', 'small text-body-secondary', below));
        return text;
    }
    const nameOf = ({ card }) => card.title || card.description.slice(0, 80) || 'A card without a title';
    const pingName = (ping) => (['here', 'everyone'].includes(ping) ? `@${ping}` : `@${roles.find((role) => role.id === ping)?.name || 'a role'}`);

    function showScheduled() {
        get('scheduled_box').hidden = !data.scheduled.length;
        get('scheduled_list').replaceChildren(...data.scheduled.map((entry) => {
            const line = make('div', 'list-group-item d-flex flex-wrap justify-content-between align-items-center gap-2');
            const text = cardLine(entry, `${formatDateTime(entry.send_at)} · #${entry.channel}${entry.ping ? ` · notifies ${pingName(entry.ping)}` : ''} · ${entry.by}`);
            if (entry.problem) text.append(make('div', 'small text-danger-emphasis', `Not sent: ${entry.problem}`));
            line.append(text);
            if (entry.mine) {
                const tools = make('div', 'd-flex flex-wrap gap-2');
                tools.append(
                    button('Edit', 'outline-primary', () => start(entry.card, { file: entry.file, topic: entry.topic, waiting: entry }), `Edit ${nameOf(entry)}`),
                    button('Delete', 'outline-danger', () => {
                        if (window.confirm('Delete this scheduled card? It is not sent then.')) removeCard(`scheduled/${entry.id}`, waiting?.id === entry.id);
                    }, `Delete ${nameOf(entry)}`),
                );
                line.append(tools);
            }
            return line;
        }));
    }
    async function removeCard(place, open) {
        const { reply, error } = await sendJSON(`/api/admin/announce/${place}/delete`);
        showMessage('sent_problem', error);
        if (!reply) return;
        if (open) { saved = state(); load(emptyCard(data.accent)); }
        update(reply);
    }

    function showSent() {
        get('sent_list').replaceChildren(...data.sent.map((sent) => {
            const line = make('div', 'list-group-item d-flex flex-wrap justify-content-between align-items-center gap-2');
            const name = nameOf(sent);
            const text = cardLine(sent, `#${sent.channel} · ${formatDateTime(sent.date)} · ${sent.by}`);
            const tools = make('div', 'd-flex flex-wrap gap-2');
            const open = make('a', 'btn btn-sm btn-outline-light', 'Open in Discord');
            Object.assign(open, { href: sent.link, target: '_blank', rel: 'noopener noreferrer' });
            tools.append(open, button('Use Again', 'outline-light', () => start(sent.card, { file: sent.file, topic: sent.topic }), `Use ${name} again`));
            if (sent.mine) tools.append(
                button('Edit', 'outline-primary', () => start(sent.card, { file: sent.file, editing: sent }), `Edit ${name}`),
                button('Delete', 'outline-danger', () => {
                    if (window.confirm(`Delete this card from #${sent.channel}?`)) removeCard(sent.id, editing?.id === sent.id);
                }, `Delete ${name}`),
            );
            line.append(text, tools);
            return line;
        }));
        if (!data.sent.length) get('sent_list').append(make('div', 'list-group-item text-body-secondary', 'Nothing was sent yet.'));
    }

    // Asks for the channels, which come from Discord.
    async function loadPlaces() {
        const select = get('announce_channel');
        let reply, error;
        try {
            const response = await fetch('/api/admin/announce/places');
            reply = await response.json();
            if (!response.ok) error = reply.error;
        } catch { error = 'Could not reach the site. Refresh the page'; }
        if (error) {
            select.replaceChildren(new Option('No channels', ''));
            return showMessage('places_problem', error);
        }
        ({ channels, roles } = reply);
        select.replaceChildren(new Option('Choose a channel…', ''));
        for (const [section, list] of Map.groupBy(channels, (channel) => channel.section)) {
            const group = make('optgroup');
            group.label = section || 'No section';
            group.append(...list.map((channel) => {
                const option = new Option(`#${channel.name}${channel.missing.length ? ` (bot needs: ${channel.missing.join(', ')})` : ''}`, channel.id);
                option.disabled = channel.missing.length > 0;
                return option;
            }));
            select.append(group);
        }
        select.disabled = false;
        const choices = [['', 'Nobody', ''], ['here', '@here, everyone who is online', '@here'], ['everyone', '@everyone', '@everyone'], ...roles.map((role) => [role.id, `@${role.name}`, `@${role.name}`])];
        get('announce_ping').replaceChildren(...choices.map(([value, text, name]) => {
            const option = new Option(text, value);
            option.dataset.name = name;
            return option;
        }));
        if (waiting) showPlace();
        showScheduled(); // now with the names of the roles
        show();
    }

    // ---- Who has access, for admins ----

    function showPeople() {
        if (!get('access_list')) return;
        const set = (user, allowed) => async (element) => {
            element.disabled = true;
            const { reply, error } = await sendJSON('/api/admin/announce/people', { user_id: user.id, allowed });
            element.disabled = false;
            showMessage('access_problem', error);
            if (!reply) return;
            data.people = reply.people;
            if (allowed) get('access_search').value = '';
            showPeople();
        };
        const allowed = data.people.filter((user) => user.allowed).sort(byName);
        get('access_list').replaceChildren(...allowed.map((user) => personRow(user, 'Remove', 'btn-outline-danger', set(user, false))));
        if (!allowed.length) get('access_list').append(make('div', 'text-body-secondary', 'Only admins so far.'));
        const wanted = get('access_search').value.trim().toLowerCase();
        const found = wanted ? data.people.filter((user) => !user.allowed && `${user.name} ${user.steamID}`.toLowerCase().includes(wanted)).sort(byName).slice(0, 8) : [];
        get('access_found').replaceChildren(...found.map((user) => personRow(user, 'Give Access', 'btn-primary', set(user, true))));
        if (wanted && !found.length) get('access_found').append(make('div', 'text-body-secondary', 'Nobody found. They need to log in on this site once first.'));
    }
    get('access_search')?.addEventListener('input', showPeople);

    get('field_add').addEventListener('click', () => { if (rowsOf('card_fields').length < 25) addField().querySelector('input').focus(); });
    get('button_add').addEventListener('click', () => { if (rowsOf('card_buttons').length < 5) addButton().querySelector('input').focus(); });
    get('card_form').addEventListener('input', show);
    get('card_form').addEventListener('change', show);
    get('card_form').addEventListener('focusin', ({ target }) => {
        if (target.matches('#card_text, #card_title, #card_description, #card_footer, .detail-name, .detail-value, .link-label')) lastInput = target;
    });
    get('editing_stop').addEventListener('click', () => load(emptyCard(data.accent)));
    window.addEventListener('beforeunload', (event) => { if (state() !== saved) event.preventDefault(); });

    saved = state();
    get('time_zone').textContent = Intl.DateTimeFormat().resolvedOptions().timeZone.replaceAll('_', ' ');
    showIdeas();
    showScheduled();
    showSent();
    showPeople();
    show();
    loadPlaces();
}
