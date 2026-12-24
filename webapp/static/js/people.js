// Shows people in lists: on the admins and staff pages, and when transferring a ticket.

// Makes an element. Text is always added as plain text, so names can't contain HTML.
function make(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
}

// One person, with their Steam profile and a button. onClick gets the button.
function personRow(user, buttonText, buttonStyle, onClick) {
    const row = make('div', 'd-flex align-items-center gap-2 border-top py-2');
    if (user.steamAvatar) {
        const avatar = make('img', 'rounded');
        avatar.src = user.steamAvatar;
        avatar.alt = '';
        avatar.width = 40;
        row.append(avatar);
    }
    const text = make('div', 'flex-grow-1 text-break');
    text.append(make('div', '', user.name));
    if (user.steamID) {
        const link = make('a', 'small', user.steamID);
        link.href = `https://steamcommunity.com/profiles/${encodeURIComponent(user.steamID)}`;
        link.target = '_blank';
        link.rel = 'noopener';
        text.append(link);
    }
    const button = make('button', `btn btn-sm ${buttonStyle}`, buttonText);
    button.type = 'button';
    button.addEventListener('click', () => onClick(button));
    row.append(text, button);
    return row;
}

// The name to sort someone by: without a clan's tag or symbols at the start, so "[CLAN] Ann" is under A. A name that is only a tag keeps it.
function sortName(user) {
    const name = String(user.name);
    const trim = (text) => text.replace(/^[^\p{L}\p{N}]+/u, '');
    return trim(name.replace(/^[^\p{L}\p{N}]*(\[[^\]]*\]|\([^)]*\)|\{[^}]*\}|<[^>]*>)/u, '')) || trim(name) || name;
}

// Sorts people by name.
const byName = (a, b) => sortName(a).localeCompare(sortName(b));
