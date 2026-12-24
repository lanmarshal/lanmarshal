// The caffeine log, for visitors and for staff. Uses make() from people.js, and send.js.

const ML_PER_OUNCE = 29.5735;

// The public page.
function showCaffeine(data) {
    const get = (id) => document.getElementById(id);
    const { kinds, drinks } = data;
    const form = get('caffeine_form'); // only for people who can add drinks

    function draw({ people, top, me, recent }) {
        get('caffeine_standings').replaceChildren(...people.map((person, index) => {
            const row = make('tr', person.level ? `level-${person.level}` : '');
            const name = make('td', 'person');
            const link = make('a', '', person.name);
            link.href = `/caffeine/${person.id}`;
            name.append(link);
            if (person.label) name.append(make('div', 'small', person.label));
            const last = new Date(person.last).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' });
            row.append(make('td', 'number', index + 1), name, make('td', 'number', `${person.mg.toLocaleString('en-US')} mg`),
                make('td', 'number', person.hourly === null ? '–' : person.hourly.toFixed(1)),
                make('td', 'number', person.day.toLocaleString('en-US')), make('td', 'number', person.drinks), make('td', 'text-nowrap', last));
            return row;
        }));
        get('caffeine_table').hidden = !people.length;
        get('caffeine_none').hidden = people.length > 0;
        get('caffeine_top').replaceChildren(...top.map(({ name, count }) => make('li', '', `${name} × ${count}`)));
        get('caffeine_top_box').hidden = !top.length;

        get('caffeine_me').hidden = !me;
        if (me) {
            get('caffeine_me').className = `mb-3 level-${me.level}`;
            get('caffeine_day').textContent = `${me.day.toLocaleString('en-US')} mg`;
            get('caffeine_advice').textContent = me.advice;
            get('caffeine_mine').href = `/caffeine/${me.id}`;
        }
        if (!form) return;
        const again = recent.filter((entry) => drinks.some((drink) => drink.id === entry.drink_id));
        get('caffeine_again').hidden = !again.length;
        get('caffeine_again').querySelector('div').replaceChildren(...again.map(({ drink_id, name, oz }) => {
            const button = make('button', 'btn btn-sm btn-caffeine-line', `${name}, ${Number(oz.toFixed(1))} oz`);
            button.type = 'button';
            button.addEventListener('click', () => add({ drink_id, oz, quantity: 1 }, button));
            return button;
        }));
    }

    async function add(values, button) {
        button.disabled = true;
        const { reply, error } = await sendJSON('/api/caffeine', values);
        button.disabled = false;
        showMessage('caffeine_problem', error);
        showMessage('caffeine_added', reply && 'Added.');
        if (reply) draw(reply);
        return !error;
    }

    if (form) {
        const { drink, size, unit, quantity } = form.elements;
        const chosen = () => drinks.find(({ id }) => String(id) === drink.value);
        const ounces = () => size.value / (unit.value === 'ml' ? ML_PER_OUNCE : 1);
        const setSize = (oz) => { size.value = unit.value === 'ml' ? Math.round(oz * ML_PER_OUNCE) : Number(oz.toFixed(2)); };
        const total = () => {
            const item = chosen();
            const mg = item && Math.round(item.mg / item.oz * ounces() * quantity.value);
            get('caffeine_total').textContent = mg >= 0 ? `About ${mg} mg` : '';
        };
        for (const [kind, name] of Object.entries(kinds)) {
            const own = drinks.filter((item) => item.kind === kind);
            if (!own.length) continue;
            const group = document.createElement('optgroup');
            group.label = name;
            group.append(...own.map((item) => new Option(item.name, item.id)));
            drink.append(group);
        }
        let before = unit.value;
        drink.addEventListener('change', () => { if (chosen()) setSize(chosen().oz); });
        unit.addEventListener('change', () => {
            const oz = size.value / (before === 'ml' ? ML_PER_OUNCE : 1);
            before = unit.value;
            if (size.value) setSize(oz);
        });
        form.addEventListener('input', total);
        form.addEventListener('change', total);
        form.addEventListener('submit', async (event) => {
            event.preventDefault();
            if (!await add({ drink_id: Number(drink.value), oz: ounces(), quantity: Number(quantity.value) }, get('caffeine_add'))) return;
            form.reset();
            before = unit.value;
            total();
        });
    }

    setInterval(async () => {
        if (document.hidden) return;
        try {
            const response = await fetch('/api/caffeine');
            if (response.ok) draw(await response.json());
        } catch { /* offline: keep showing what we have */ }
    }, 60 * 1000);
    draw(data);
}

// The staff page.
function manageCaffeine({ kinds, drinks, people }) {
    const get = (id) => document.getElementById(id);
    const form = get('drink_form');
    const fields = form.elements;
    const dialog = new bootstrap.Modal(get('drink_dialog'));
    let editing = null; // the drink's ID, or null for a new one

    function action(label, color, about, onClick) {
        const button = make('button', `btn btn-sm btn-outline-${color} ms-1`, label);
        button.type = 'button';
        button.setAttribute('aria-label', `${label} ${about}`);
        button.addEventListener('click', () => onClick(button));
        return button;
    }
    async function change(button, question, url) {
        if (!window.confirm(question)) return;
        button.disabled = true;
        const { reply, error } = await sendJSON(url);
        button.disabled = false;
        showMessage('caffeine_problem', error);
        if (reply) update(reply);
    }
    function update(reply) {
        ({ drinks, people } = reply);
        draw();
    }

    function open(drink) {
        editing = drink?.id || null;
        form.reset();
        if (drink) for (const name of ['name', 'kind', 'mg', 'oz']) fields[name].value = drink[name];
        fields.visible.checked = drink ? drink.visible : true;
        get('drink_title').textContent = drink ? 'Edit Drink' : 'Add Drink';
        showMessage('drink_problem');
        dialog.show();
    }

    function draw() {
        const order = Object.keys(kinds);
        const sorted = [...drinks].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind)); // already by name
        get('drink_table').replaceChildren(...sorted.map((drink) => {
            const row = make('tr');
            const name = make('td', 'text-break fw-semibold', drink.name);
            if (!drink.visible) name.append(' ', make('span', 'badge text-bg-secondary', 'Hidden'));
            const actions = make('td', 'text-end text-nowrap');
            actions.append(action('Edit', 'primary', drink.name, () => open(drink)),
                action('Delete', 'danger', drink.name, (button) => change(button, `Delete "${drink.name}"? What people already logged stays.`, `/api/admin/caffeine/drinks/${drink.id}/delete`)));
            row.append(name, make('td', '', kinds[drink.kind] || 'Other'), make('td', 'text-end', `${drink.mg} mg`), make('td', 'text-end', `${drink.oz} oz`), actions);
            return row;
        }));
        get('people_table').replaceChildren(...people.map((person) => {
            const row = make('tr');
            const name = make('td', 'text-break');
            const link = make('a', '', person.name);
            link.href = `/caffeine/${person.id}`;
            name.append(link);
            const day = make('td', 'text-end', `${person.day.toLocaleString('en-US')} mg`);
            if (person.label) day.append(' ', make('span', `badge ${person.level > 1 ? 'text-bg-danger' : 'text-bg-warning'}`, person.label));
            const actions = make('td', 'text-end');
            actions.append(action('Reset', 'danger', person.name, (button) => change(button, `Delete everything ${person.name} logged at this event? This can't be undone.`, `/api/admin/caffeine/people/${person.id}/reset`)));
            row.append(name, day, make('td', 'text-end', `${person.mg.toLocaleString('en-US')} mg`), actions);
            return row;
        }));
        get('people_none').hidden = people.length > 0;
        get('people_box').hidden = !people.length;
    }

    get('drink_add').addEventListener('click', () => open());
    get('drink_dialog').addEventListener('shown.bs.modal', () => fields.name.focus());
    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        get('drink_save').disabled = true;
        const { reply, error } = await sendJSON('/api/admin/caffeine/drinks', {
            id: editing, name: fields.name.value, kind: fields.kind.value, mg: Number(fields.mg.value), oz: Number(fields.oz.value), visible: fields.visible.checked,
        });
        get('drink_save').disabled = false;
        showMessage('drink_problem', error);
        if (error) return;
        dialog.hide();
        update(reply);
    });
    draw();
}
