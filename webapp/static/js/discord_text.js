// Shows text the way Discord does: **bold**, lists, links, times and so on. Needs people.js for make().
// The text always goes into the page as plain text, so it can't contain HTML.

const DISCORD_MARKS = new RegExp([
    /\\([\\*_~`|<>[\]#@:.()-])/, // 1: a sign with a backslash is just that sign
    /`([^`]+)`/, // 2
    /\*\*((?:\\.|[^\\])+?)\*\*(?!\*)/, // 3
    /__((?:\\.|[^\\])+?)__/, // 4
    /\*((?:\\.|[^\\*])+?)\*/, // 5
    /(?<!\w)_((?:\\.|[^\\_])+?)_(?!\w)/, // 6
    /~~((?:\\.|[^\\])+?)~~/, // 7
    /\|\|((?:\\.|[^\\])+?)\|\|/, // 8
    /\[((?:\\.|[^\\\]])+)\]\((https?:\/\/[^\s)]+)\)/, // 9 and 10
    /<t:(\d{1,13})(?::([tTdDfFR]))?>/, // 11 and 12
    /(https?:\/\/[^\s<]+)/, // 13
    /<(@&?|#)\d+>/, // 14
].map((part) => part.source).join('|'), 'gs');

// Splits a line into strings and { type, parts, url, time, style }.
function discordParts(text) {
    const parts = [];
    let last = 0;
    const plain = (piece) => {
        if (!piece) return;
        if (typeof parts.at(-1) === 'string') parts[parts.length - 1] += piece;
        else parts.push(piece);
    };
    for (const found of text.matchAll(DISCORD_MARKS)) {
        plain(text.slice(last, found.index));
        last = found.index + found[0].length;
        if (found[1]) { plain(found[1]); continue; }
        if (found[2]) { parts.push({ type: 'code', parts: [found[2]] }); continue; }
        const inner = { 3: 'strong', 4: 'u', 5: 'em', 6: 'em', 7: 's', 8: 'spoiler' };
        const kind = Object.keys(inner).find((index) => found[index]);
        if (kind) parts.push({ type: inner[kind], parts: discordParts(found[kind]) });
        else if (found[9]) parts.push({ type: 'link', parts: discordParts(found[9]), url: found[10] });
        else if (found[11]) parts.push({ type: 'time', time: Number(found[11]), style: found[12] || 'f' });
        else if (found[13]) parts.push({ type: 'link', parts: [found[13]], url: found[13] });
        else parts.push({ type: 'mention', parts: [found[14] === '#' ? '#channel' : '@someone'] });
    }
    plain(text.slice(last));
    return parts;
}

// Splits text into lines: { type, parts }.
function discordLines(text) {
    const kinds = [['h1', /^# +(.+)/], ['h2', /^## +(.+)/], ['h3', /^### +(.+)/], ['small', /^-# +(.+)/], ['quote', /^> (.*)/], ['item', /^ *[-*] +(.+)/]];
    return text.split('\n').map((line) => {
        for (const [type, pattern] of kinds) {
            const found = pattern.exec(line);
            if (found) return { type, parts: discordParts(found[1]) };
        }
        return { type: 'line', parts: discordParts(line) };
    });
}

function discordTime(seconds, style, now = Date.now()) {
    const date = new Date(seconds * 1000);
    if (Number.isNaN(date.getTime())) return 'Invalid date';
    if (style === 'R') {
        const away = seconds - now / 1000;
        const [unit, size] = [['year', 31536000], ['month', 2592000], ['day', 86400], ['hour', 3600], ['minute', 60], ['second', 1]].find(([, length]) => Math.abs(away) >= length) || ['second', 1];
        return new Intl.RelativeTimeFormat('en-US', { numeric: 'auto' }).format(Math.round(away / size), unit);
    }
    const options = {
        t: { timeStyle: 'short' }, T: { timeStyle: 'medium' }, d: { dateStyle: 'short' }, D: { dateStyle: 'long' },
        f: { dateStyle: 'long', timeStyle: 'short' }, F: { dateStyle: 'full', timeStyle: 'short' },
    };
    return date.toLocaleString('en-US', options[style]);
}

function drawDiscordParts(parts) {
    return parts.map((part) => {
        if (typeof part === 'string') return document.createTextNode(part);
        if (part.type === 'time') return make('span', 'discord-time', discordTime(part.time, part.style));
        const element = make(part.type === 'link' ? 'a' : ['spoiler', 'mention'].includes(part.type) ? 'span' : part.type, ['spoiler', 'mention'].includes(part.type) ? `discord-${part.type}` : '');
        if (part.type === 'link') Object.assign(element, { href: part.url, target: '_blank', rel: 'noopener noreferrer' });
        element.append(...drawDiscordParts(part.parts));
        return element;
    });
}

// Fills an element with text. With "simple", such as for a title, there are no headings or lists.
function drawDiscordText(element, text, simple) {
    const lines = simple ? [{ type: 'line', parts: discordParts(text) }] : discordLines(text);
    element.replaceChildren(...lines.map(({ type, parts }) => {
        const line = make('div', `discord-${type}`);
        line.append(...drawDiscordParts(parts));
        if (!parts.length) line.append(document.createElement('br'));
        return line;
    }));
}
