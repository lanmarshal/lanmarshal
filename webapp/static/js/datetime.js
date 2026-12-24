// Dates and times work the same way on every page:
//  - People pick and see times in their own time zone, using <input type="datetime-local">.
//  - The server is always sent an exact moment, such as 2026-01-02T15:00:00.000Z.
//
// <input type="datetime-local" data-value="..."> starts with that moment filled in.
// <time datetime="..."> shows that moment. Add data-long to include the weekday,
// or data-date for only the date.

// Fills a picker from an exact moment. Pass null to empty it.
function setDateInput(input, moment) {
    const date = moment ? new Date(moment) : null;
    if (!date || Number.isNaN(date.getTime())) {
        input.value = '';
        return;
    }
    const pad = (number, length = 2) => String(number).padStart(length, '0');
    input.value = `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// The exact moment chosen in a picker, or '' if it is empty.
function getDateInput(input) {
    return input.value ? new Date(input.value).toISOString() : '';
}

// The start of a day, that many days from today.
function midnightIn(days) {
    const date = new Date();
    date.setDate(date.getDate() + days);
    date.setHours(0, 0, 0, 0);
    return date;
}

function formatDateTime(moment, long) {
    if (!moment) return '';
    return new Date(moment).toLocaleString('en-US', {
        weekday: long ? 'long' : undefined,
        year: 'numeric',
        month: long ? 'long' : 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        timeZoneName: 'short',
    });
}

function formatDate(moment) {
    return new Date(moment).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

// Time left until a moment, such as "1y 2mo 3d 4h 5m 6s". Returns '' once it has passed.
function formatCountdown(moment, now = new Date()) {
    const end = new Date(moment);
    if (!(end > now)) return '';
    // Months differ in length, so count whole calendar months first. Jan 31 plus a month is the end of February.
    const addMonths = (count) => {
        const date = new Date(now);
        date.setMonth(date.getMonth() + count);
        if (date.getDate() !== now.getDate()) date.setDate(0);
        return date;
    };
    let months = (end.getFullYear() - now.getFullYear()) * 12 + end.getMonth() - now.getMonth();
    if (addMonths(months) > end) months--;
    const seconds = Math.ceil((end - addMonths(months)) / 1000);
    const parts = [
        [Math.floor(months / 12), 'y'], [months % 12, 'mo'], [Math.floor(seconds / 86400), 'd'],
        [Math.floor(seconds / 3600) % 24, 'h'], [Math.floor(seconds / 60) % 60, 'm'], [seconds % 60, 's'],
    ];
    // Leave out the units before the first one that is needed.
    return parts.slice(parts.findIndex(([value]) => value)).map(([value, unit]) => value + unit).join(' ');
}

// Forms send exact moments instead of the picker's own text, which has no time zone.
document.addEventListener('formdata', (event) => {
    for (const input of event.target.querySelectorAll('input[type="datetime-local"][name]')) {
        event.formData.set(input.name, getDateInput(input));
    }
});

document.addEventListener('DOMContentLoaded', () => {
    for (const input of document.querySelectorAll('input[type="datetime-local"][data-value]')) {
        setDateInput(input, input.dataset.value);
    }
    for (const element of document.querySelectorAll('time[datetime]')) {
        const moment = element.getAttribute('datetime');
        if (moment) element.textContent = 'date' in element.dataset ? formatDate(moment) : formatDateTime(moment, 'long' in element.dataset);
    }
});
