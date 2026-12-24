// Room Management on the seating page: the forms, and changing seats by clicking the charts.
// Needs the markup from the room_manager and seat_tools partials, and seat_counts.js.

// data: { seats, people, isTemplate }. The lists are kept up to date as seats change.
// Returns { tool(), apply(cell, x, y, roomID) }.
function createRoomManager(data) {
    const problem = document.querySelector('#seatTools .tool-problem');
    const roomActions = {
        sittable: 'SAmakeSeat', staff: 'SAmakeStaffSeat', nosit: 'SAmakeNonsittableSeat', unseat: 'SAclearSeat', delete: 'SAdeleteSeat',
    };
    const kinds = {
        sittable: { sittable: true, staff: false },
        staff: { sittable: true, staff: true },
        nosit: { sittable: false, staff: false },
    };
    let queue = Promise.resolve(); // changes are saved one at a time, in the order they were clicked

    const indexAt = (list, x, y, roomID) => list.findIndex((entry) => entry.room_id == roomID && entry.x == x && entry.y == y);
    const removeAt = (list, x, y, roomID) => {
        const index = indexAt(list, x, y, roomID);
        if (index >= 0) list.splice(index, 1);
    };

    function showProblem(message) {
        problem.textContent = message;
        problem.hidden = !message;
    }

    function redraw(cell, x, y, roomID) {
        const seat = data.seats[indexAt(data.seats, x, y, roomID)];
        cell.className = '';
        if (seat) cell.classList.add(seat.sittable ? 'sittable' : 'nosit');
        if (seat?.staff) cell.classList.add('staff');
        if (seat?.reserved) cell.classList.add('reserved');
        cell.style.backgroundImage = '';
        for (const name of ['data-handle', 'data-siteUID', 'data-ticketUsed']) cell.removeAttribute(name);
    }

    async function save(tool, cell, x, y, roomID) {
        const body = data.isTemplate
            ? { type: 'template', action: tool, room_id: roomID, row: x, col: y }
            : { action: roomActions[tool], room_id: roomID, x, y };
        try {
            const response = await fetch('/api/seating', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            if (!response.ok) {
                showProblem(response.status === 400 ? await response.text() : 'That square was not saved. Refresh the page and try again.');
                return;
            }
        } catch {
            showProblem('Could not reach the site, so that square was not saved. Please try again.');
            return;
        }
        removeAt(data.people, x, y, roomID);
        if (tool !== 'unseat') {
            removeAt(data.seats, x, y, roomID);
            if (kinds[tool]) data.seats.push({ room_id: roomID, x, y, reserved: false, ...kinds[tool] });
        }
        redraw(cell, x, y, roomID);
        showSeatCounts(data);
    }

    const tool = () => document.querySelector('input[name="seat_tool"]:checked').value;

    function apply(cell, x, y, roomID) {
        const chosen = tool();
        const person = data.people[indexAt(data.people, x, y, roomID)];
        const seat = data.seats[indexAt(data.seats, x, y, roomID)];
        if (cell.classList.contains('saving')) return;
        if (chosen === 'unseat' && !person) return;
        if (chosen === 'delete' && !seat && !person) return;
        if (person && !window.confirm(`${person.user_handle} is sitting here and will lose this seat. They keep their ticket. Continue?`)) return;
        if (!person && seat?.reserved && !window.confirm('This seat has a password, which will be removed. Continue?')) return;
        showProblem('');
        cell.classList.add('saving');
        queue = queue.then(() => save(chosen, cell, x, y, roomID)).finally(() => cell.classList.remove('saving'));
    }

    // Says how many squares a template's size makes.
    for (const output of document.querySelectorAll('.grid-size')) {
        const form = output.closest('form');
        const gridSize = () => {
            const [rows, columns] = ['room_height', 'room_width'].map((name) => Math.ceil(form.elements[name].value / 3));
            output.textContent = rows > 0 && columns > 0 ? `${rows} ${rows === 1 ? 'row' : 'rows'} of ${columns}.` : '';
        };
        form.addEventListener('input', gridSize);
        form.addEventListener('reset', () => setTimeout(gridSize));
        gridSize();
    }

    showSeatCounts(data);
    return { tool, apply };
}
