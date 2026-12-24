// The Discord part of the Settings page. Fills in lists of the servers the bot is in and their channels. Until then, or when
// Discord doesn't answer, there are fields for the IDs.

// Turns a field into a list, or changes the list. Keeps what was chosen, also when it isn't in there.
function showChoices(name, choices, empty) {
    const old = document.getElementById(name);
    const list = document.createElement('select');
    list.className = 'form-select';
    list.id = list.name = name;
    list.add(new Option(empty, ''));
    for (const { id, name: label } of choices) list.add(new Option(label, id));
    if (old.value && !choices.some(({ id }) => id === old.value)) list.add(new Option(`${old.value} (the bot can't see it)`, old.value));
    list.value = old.value;
    old.replaceWith(list);
    return list;
}

function showNotes(notes) {
    const box = document.getElementById('bot_notes');
    box.replaceChildren(...notes.map(([text, link, label]) => {
        const line = document.createElement('div');
        line.className = 'alert alert-warning py-2 mb-2 text-break';
        line.append(`${text} `);
        if (link) line.append(Object.assign(document.createElement('a'), { href: link, target: '_blank', rel: 'noopener', textContent: label }));
        return line;
    }));
}

async function loadBot() {
    const chosen = document.getElementById('DISCORD_SERVER_ID').value.trim();
    const response = await fetch(`/api/admin/settings/discord?server=${encodeURIComponent(chosen)}`).catch(() => null);
    const data = await response?.json().catch(() => null);
    if (!response?.ok || !data) return showMessage('bot_problem', data?.error || 'Could not reach the site. Refresh the page to try again');
    showMessage('bot_problem');
    if (document.getElementById('DISCORD_SERVER_ID').value.trim() !== chosen) return; // they chose another one in the meantime
    const invite = document.getElementById('bot_invite');
    invite.href = data.invite;
    invite.hidden = document.getElementById('bot_reload').hidden = false;
    showChoices('DISCORD_SERVER_ID', data.servers.map((server) => ({ id: server.id, name: server.name })), data.servers.length ? 'None' : 'The bot is not in a server yet').addEventListener('change', () => {
        document.getElementById('DISCORD_GALLERY_CHANNEL_ID').value = ''; // that one is in the other server
        loadBot();
    });
    showChoices('DISCORD_GALLERY_CHANNEL_ID', data.channels.map((channel) => ({ id: channel.id, name: `#${channel.name}` })), 'None');
    const server = data.servers.find((entry) => entry.id === chosen);
    const notes = [];
    if (server?.missing.length) notes.push([`In ${server.name}, the bot doesn't have these permissions: ${server.missing.join(', ')}.`, server.invite, 'Give it these']);
    if (!data.reads) notes.push(['To copy pictures, the bot needs the Message Content Intent.', `${data.portal}/bot`, 'Turn it on in Discord']);
    if (data.redirect) notes.push([`To let people link their Discord account, add this address under Redirects: ${data.redirect}`, `${data.portal}/oauth2`, 'Add it in Discord']);
    showNotes(notes);
}

document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('bot_reload').addEventListener('click', loadBot);
    loadBot();
});
