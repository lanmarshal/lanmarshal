// Scores of high score tournaments: points, or a time, which is saved in milliseconds. In a contest they are votes.

function formatScore(unit, value) {
    if (unit === 'votes') return `${value} ${value === 1 ? 'vote' : 'votes'}`;
    if (unit !== 'time') return value.toLocaleString('en-US');
    const pad = (number, length = 2) => String(number).padStart(length, '0');
    const [hours, minutes, seconds, rest] = [Math.floor(value / 3600000), Math.floor(value / 60000) % 60, Math.floor(value / 1000) % 60, value % 1000];
    return `${hours ? `${hours}:${pad(minutes)}` : minutes}:${pad(seconds)}${rest ? `.${pad(rest, 3).replace(/0+$/, '')}` : ''}`;
}

// What someone typed, such as 12,500 or 1:23.45, as the number to save. Null when it makes no sense.
function parseScore(unit, text) {
    const typed = text.trim();
    if (unit !== 'time') return /^-?(\d{1,9}|\d{1,3}(,\d{3}){1,2})$/.test(typed) ? Number(typed.replaceAll(',', '')) : null;
    const [, hours, minutes, seconds, rest = ''] = /^(?:(?:(\d{1,2}):)?(\d{1,3}):)?(\d{1,5})(?:\.(\d{1,3}))?$/.exec(typed) || [];
    if (!seconds || (minutes && (seconds.length !== 2 || seconds > 59)) || (hours && minutes > 59)) return null;
    return ((Number(hours || 0) * 60 + Number(minutes || 0)) * 60 + Number(seconds)) * 1000 + Number(rest.padEnd(3, '0')) || null;
}
