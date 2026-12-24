// Lets staff select several seats on the seating page and set or remove their passwords together.
// Needs the .reserve-start buttons and #reserveBar markup from seating.handlebars, and datetime.js.

// data: { seats, people }
// While isActive() is true, pass clicks on the seat map to toggle(cell, x, y, roomID).
function createSeatReserver(data) {
    const startButtons = document.querySelectorAll('.reserve-start');
    const bar = document.getElementById('reserveBar');
    if (!bar) return { isActive: () => false, toggle() {} };

    const count = bar.querySelector('.reserve-count');
    const note = bar.querySelector('.reserve-note');
    const problem = bar.querySelector('.reserve-problem');
    const password = document.getElementById('reserveBarPassword');
    const expires = document.getElementById('reserveBarExpires');
    const saveButton = bar.querySelector('.reserve-save');
    const removeButton = bar.querySelector('.reserve-remove');
    const cancelButton = bar.querySelector('.reserve-cancel');
    const selected = new Map(); // seat -> its cell on the map
    let active = false;

    function showProblem(message) {
        problem.textContent = message;
        problem.hidden = !message;
    }

    function refresh() {
        const seats = [...selected.keys()];
        const reserved = seats.filter((seat) => seat.reserved).length;
        const taken = seats.filter((seat) => data.people.some((person) => (
            person.room_id == seat.room_id && person.x == seat.x && person.y == seat.y))).length;

        count.textContent = seats.length ? `${seats.length} ${seats.length === 1 ? 'seat' : 'seats'} selected` : 'Click the seats to reserve';
        const notes = [];
        if (reserved) notes.push(`Already have a password, which will be replaced: ${reserved}.`);
        if (taken) notes.push(`Taken, and the person stays seated: ${taken}.`);
        note.textContent = notes.join(' ');
        saveButton.disabled = !seats.length;
        removeButton.disabled = !reserved;
    }

    function setActive(value) {
        active = value;
        // Hidden without closing the gap, so the charts don't move.
        for (const button of startButtons) button.classList.toggle('invisible', active);
        bar.hidden = !active;
        for (const cell of selected.values()) cell.classList.remove('selected-seat');
        selected.clear();
        password.value = '';
        setDateInput(expires, midnightIn(14));
        showProblem('');
        refresh();
    }

    async function send(values) {
        showProblem('');
        for (const button of [saveButton, removeButton, cancelButton]) button.disabled = true;
        try {
            const seats = [...selected.keys()].map(({ room_id, x, y }) => ({ room_id, x, y }));
            const response = await fetch('/api/seating', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ...values, seats }),
            });
            if (response.ok) {
                window.location = '/seating';
                return;
            }
            showProblem(response.status === 400 ? await response.text() : 'Something went wrong. Please try again.');
        } catch {
            showProblem('Could not reach the site. Please try again.');
        }
        cancelButton.disabled = false;
        refresh();
    }

    for (const button of startButtons) button.addEventListener('click', () => setActive(true));
    cancelButton.addEventListener('click', () => setActive(false));
    removeButton.addEventListener('click', () => send({ action: 'unreserveSeat' }));
    bar.addEventListener('submit', (event) => {
        event.preventDefault();
        send({ action: 'reserveSeat', password: password.value, expires: getDateInput(expires) });
    });

    return {
        isActive: () => active,
        toggle(cell, x, y, roomID) {
            if (saveButton.disabled && cancelButton.disabled) return; // saving
            const seat = data.seats.find((entry) => entry.room_id == roomID && entry.x == x && entry.y == y);
            if (!seat || !seat.sittable) return;
            if (selected.delete(seat)) {
                cell.classList.remove('selected-seat');
            } else {
                selected.set(seat, cell);
                cell.classList.add('selected-seat');
            }
            refresh();
        },
    };
}
