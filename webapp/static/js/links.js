// The staff page for links in the "At the LAN" menu. Uses send.js, datetime.js and icon_picker.js. "start" and "stop" are when the event is.
function manageLinks({ links, start, stop }) {
    const get = (id) => document.getElementById(id);
    let editing = null;
    const icon = createIconPicker(get('link_icon'));

    function open(link) {
        editing = link;
        get('link_title').textContent = link ? 'Edit Link' : 'Add Link';
        get('link_name').value = link?.name || '';
        get('link_url').value = link?.url || '';
        icon.set(link?.icon);
        setDateInput(get('link_start'), link?.date_start);
        setDateInput(get('link_stop'), link?.date_stop);
        get('link_visible').checked = link ? link.visible : true;
        showMessage('link_problem', '');
        bootstrap.Modal.getOrCreateInstance(get('link_dialog')).show();
    }

    get('link_dialog').addEventListener('shown.bs.modal', () => get('link_name').focus());
    get('link_add').addEventListener('click', () => open(null));
    get('link_event').hidden = !start && !stop;
    get('link_event').addEventListener('click', () => {
        setDateInput(get('link_start'), start);
        setDateInput(get('link_stop'), stop);
    });

    get('link_form').addEventListener('submit', async (event) => {
        event.preventDefault();
        get('link_save').disabled = true;
        const { error } = await sendJSON('/api/admin/links', {
            id: editing?.id,
            name: get('link_name').value,
            url: get('link_url').value,
            icon: icon.get(),
            date_start: getDateInput(get('link_start')),
            date_stop: getDateInput(get('link_stop')),
            visible: get('link_visible').checked,
        });
        if (!error) return window.location.reload(); // the menu on this page changes too
        get('link_save').disabled = false;
        showMessage('link_problem', error);
    });

    for (const button of document.querySelectorAll('[data-edit]')) {
        button.addEventListener('click', () => open(links.find((link) => link.id === Number(button.dataset.edit))));
    }
    for (const button of document.querySelectorAll('[data-delete]')) {
        button.addEventListener('click', async () => {
            const link = links.find((entry) => entry.id === Number(button.dataset.delete));
            if (!window.confirm(`Delete the link "${link.name}"?`)) return;
            const { error } = await sendJSON(`/api/admin/links/${link.id}/delete`);
            if (error) showMessage('links_problem', error);
            else window.location.reload();
        });
    }
}
