// Picks a Font Awesome icon. "root" has the .icon-... elements from admin_links.handlebars.
// The list is in icons.json, as [class, words to search for], and is only fetched when someone opens the picker.
function createIconPicker(root) {
    const find = (name) => root.querySelector(`.icon-${name}`);
    const [toggle, clear, panel, search, grid, note] = ['toggle', 'clear', 'panel', 'search', 'grid', 'note'].map(find);
    // Shown first, because they suit a LAN party.
    const suggested = [
        ...['gamepad', 'headset', 'server', 'network-wired', 'wifi', 'download', 'pizza-slice', 'burger', 'utensils', 'mug-hot', 'ticket', 'gift',
            'trophy', 'dice', 'chess', 'music', 'film', 'video', 'tv', 'comments', 'bullhorn', 'circle-info', 'map-location-dot', 'cart-shopping',
            'shirt', 'file-lines', 'clipboard-list', 'square-poll-vertical', 'star', 'heart', 'fire', 'ghost', 'robot', 'rocket'].map((name) => `fa-solid fa-${name}`),
        ...['discord', 'steam', 'twitch', 'youtube'].map((name) => `fa-brands fa-${name}`),
    ];
    let value = '';
    let icons = null;

    const nameOf = (icon) => icon.split(' fa-')[1].replaceAll('-', ' ');

    function showValue() {
        const image = document.createElement('i');
        image.className = `${value || 'fa-solid fa-icons'} fa-fw`;
        toggle.replaceChildren(image, ` ${value ? nameOf(value) : 'Pick an Icon'}`);
        clear.hidden = !value;
        for (const button of grid.children) button.setAttribute('aria-pressed', button.dataset.icon === value);
    }

    function setOpen(open) {
        panel.hidden = !open;
        toggle.setAttribute('aria-expanded', open);
    }

    // The best matches first: names that start with the text, then other names, then related words.
    function matches() {
        const text = search.value.trim().toLowerCase();
        if (!text) return [...suggested, ...icons.map(([icon]) => icon).filter((icon) => !suggested.includes(icon))];
        const words = text.split(/[\s-]+/).filter(Boolean);
        const phrase = words.join(' ');
        return icons
            .map(([icon, related]) => {
                const name = nameOf(icon);
                if (!words.every((word) => ` ${name} ${related}`.includes(` ${word}`))) return null;
                return { icon, rank: name === phrase ? 0 : name.startsWith(phrase) ? 1 : ` ${name}`.includes(` ${phrase}`) ? 2 : 3 };
            })
            .filter(Boolean)
            .sort((a, b) => a.rank - b.rank)
            .map(({ icon }) => icon);
    }

    function draw() {
        if (!icons) return;
        const found = matches();
        grid.replaceChildren(...found.map((icon) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.dataset.icon = icon;
            button.title = nameOf(icon);
            button.setAttribute('aria-label', nameOf(icon));
            button.setAttribute('aria-pressed', icon === value);
            const image = document.createElement('i');
            image.className = icon;
            button.append(image);
            return button;
        }));
        grid.scrollTop = 0;
        note.textContent = found.length ? `${found.length} ${found.length === 1 ? 'icon' : 'icons'}` : 'No icons found. Try another word.';
    }

    async function load() {
        if (icons) return;
        note.textContent = 'Loading…';
        try {
            const response = await fetch('/js/icons.json');
            if (!response.ok) throw new Error(response.status);
            icons = await response.json();
            draw();
        } catch {
            note.textContent = 'Could not load the icons. Close this and try again.';
        }
    }

    toggle.addEventListener('click', () => {
        setOpen(panel.hidden);
        if (panel.hidden) return;
        search.focus();
        load();
    });
    clear.addEventListener('click', () => {
        value = '';
        showValue();
        toggle.focus();
    });
    search.addEventListener('input', draw);
    search.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') event.preventDefault(); // it would save the form
    });
    grid.addEventListener('click', (event) => {
        const button = event.target.closest('button');
        if (!button) return;
        value = button.dataset.icon;
        showValue();
        setOpen(false);
        toggle.focus();
    });

    return {
        get: () => value,
        set(icon) {
            value = icon || '';
            search.value = '';
            setOpen(false);
            draw();
            showValue();
        },
    };
}
