// The dialog that opens when someone clicks a seat on the seating page.
// Needs the #seatDialog markup from seating.handlebars, datetime.js, people.js, send.js and computer_card.js.

function makeButton(className, text, onClick) {
    const button = make('button', `btn ${className}`, text);
    button.type = 'button';
    button.addEventListener('click', onClick);
    return button;
}

// The person's name, linked to their Steam profile in a new tab.
function steamName(person) {
    if (!/^\d+$/.test(person.user_steamid || '')) return make('div', 'fw-bold', person.user_handle);
    const link = make('a', 'fw-bold', person.user_handle);
    link.href = `https://steamcommunity.com/profiles/${person.user_steamid}`;
    link.target = '_blank';
    link.rel = 'noopener';
    link.title = 'Steam profile';
    return link;
}

// data: { seats, people, rooms, tickets, myUID, hasStore, isStaff, onTransfer }
// Returns a function that opens the dialog for the seat at x, y in a room. Its isMoving()
// says whether staff are choosing a new seat for someone, and stopMoving() cancels that.
function createSeatDialog(data) {
    const dialog = document.getElementById('seatDialog');
    const modal = new bootstrap.Modal(dialog);
    const title = dialog.querySelector('.modal-title');
    const badge = dialog.querySelector('.seat-badge');
    const problem = dialog.querySelector('.seat-problem');
    const body = dialog.querySelector('.seat-body');
    const staffArea = dialog.querySelector('.seat-staff');
    const moveBanner = document.getElementById('seatMoveBanner');
    let moving = null; // the seated person that staff are moving

    const at = (list, x, y, roomID) => list.find((entry) => entry.room_id == roomID && entry.x == x && entry.y == y);
    const roomName = (roomID) => data.rooms.find((room) => room.id == roomID)?.name ?? 'Another room';

    function showProblem(message) {
        problem.textContent = message;
        problem.hidden = !message;
    }

    async function send(values) {
        showProblem('');
        const buttons = [...dialog.querySelectorAll('button')];
        buttons.forEach((button) => { button.disabled = true; });
        try {
            const response = await fetch('/api/seating', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(values),
            });
            if (response.ok) {
                window.location = '/seating';
                return;
            }
            showProblem(response.status === 400 ? await response.text() : 'Something went wrong. Please try again.');
        } catch {
            showProblem('Could not reach the site. Please try again.');
        }
        buttons.forEach((button) => { button.disabled = false; });
    }

    function setMoving(person) {
        moving = person;
        moveBanner.hidden = !person;
        if (person) {
            moveBanner.querySelector('.move-text').textContent =
                `Moving ${person.user_handle} from ${roomName(person.room_id)}: ${person.x} x ${person.y}. Click an open seat.`;
        }
    }
    moveBanner.querySelector('.move-cancel').addEventListener('click', () => setMoving(null));

    // Shown when staff click a seat while moving someone.
    function showMove(person, place) {
        if (person) {
            body.append(make('p', 'mb-0', 'That seat is taken. Close this and click an open seat.'));
            return;
        }
        const from = moving;
        body.append(make('p', '', `Move ${from.user_handle} here from ${roomName(from.room_id)}: ${from.x} x ${from.y}?`));
        body.append(makeButton('btn-primary w-100 seat-move-confirm', 'Move Here', () => {
            send({
                action: 'moveSomeone', room_id: from.room_id, x: from.x, y: from.y, user_id: from.user_id,
                to_room_id: place.room_id, to_x: place.x, to_y: place.y,
            });
        }));
    }

    function transferButton(person) {
        return makeButton('btn-outline-secondary seat-transfer', 'Transfer Ticket', () => {
            dialog.addEventListener('hidden.bs.modal', () => data.onTransfer(person), { once: true });
            modal.hide();
        });
    }

    // Lets staff hide a computer or one of its pictures from others.
    function hideButton(computer, photo, redraw) {
        const entry = photo || computer;
        const what = photo ? 'Picture' : 'Computer';
        return makeButton('btn-sm btn-outline-secondary', `${entry.hidden ? 'Show' : 'Hide'} ${what}`, async (event) => {
            event.target.disabled = true;
            const { error } = await sendJSON(`/api/computers/${computer.id}/hide`, { hidden: !entry.hidden, file: photo?.file });
            event.target.disabled = false;
            showProblem(error || '');
            if (error) return;
            entry.hidden = !entry.hidden;
            redraw();
        });
    }

    // Adds their tournaments, caffeine and computers at this event to the card, once they have loaded.
    async function showActivity(person) {
        const box = make('div', 'seat-activity');
        body.append(box);
        let activity;
        try {
            const response = await fetch(`/api/seating/people/${encodeURIComponent(person.user_id)}`);
            if (!response.ok) return;
            activity = await response.json();
        } catch {
            return; // the rest of the card works without it
        }
        const section = (title) => {
            const part = make('div', 'border-top mt-3 pt-2');
            part.append(make('div', 'small text-body-secondary', title));
            box.append(part);
            return part;
        };
        const link = (text, href) => {
            const anchor = make('a', 'text-break', text);
            anchor.href = href;
            return anchor;
        };
        if (activity.tournaments.length) {
            const part = section('Tournaments');
            for (const { id, name, unofficial, team, captain, result } of activity.tournaments) {
                const row = make('div', 'd-flex justify-content-between align-items-center gap-2 mt-1');
                const text = make('div', 'text-break');
                text.append(link(name, `/tournaments/${id}`));
                if (unofficial) text.append(make('span', 'small text-body-secondary', ' (unofficial)'));
                if (team) text.append(make('span', 'small text-body-secondary', ` ${team}${captain ? ' (captain)' : ''}`));
                row.append(text, make('span', `badge ${result.won ? 'text-bg-success' : 'text-bg-secondary'}`, `${result.won ? '🏆 ' : ''}${result.text}`));
                part.append(row);
            }
        }
        if (activity.caffeine) {
            const { mg, drinks, favorite } = activity.caffeine;
            const part = section('Caffeine');
            part.append(link(`${mg} mg in ${drinks} ${drinks === 1 ? 'drink' : 'drinks'}`, `/caffeine/${person.user_id}`));
            part.append(make('span', 'small text-body-secondary text-break', ` Favorite: ${favorite}`));
        }
        if (activity.computers.length) {
            const part = section(activity.computers.length === 1 ? 'Computer' : 'Computers');
            const list = make('div');
            part.append(list);
            const opened = new Set([activity.computers[0].id]);
            const draw = () => list.replaceChildren(...activity.computers.map((computer) => {
                const card = make('details', 'mt-1');
                card.open = opened.has(computer.id);
                card.addEventListener('toggle', () => opened[card.open ? 'add' : 'delete'](computer.id));
                const name = make('summary', 'text-break', computer.specs.name);
                if (computer.brought) name.append(' ', make('span', 'badge text-bg-success', 'Brought to this event'));
                if (computer.retired) name.append(' ', make('span', 'badge text-bg-secondary', 'Retired'));
                if (computer.hidden) name.append(' ', make('span', 'badge text-bg-warning', 'Hidden'));
                card.append(name, computerDetails(computer, data.isStaff && ((photo) => hideButton(computer, photo, draw))));
                if (data.isStaff) card.append(hideButton(computer, null, draw));
                return card;
            }));
            draw();
        } else if (activity.logInForComputers) {
            section('Computers').append(link('Log in to see what they play on', '/auth/steam'));
        }
    }

    function showTaken(person, place) {
        const mine = data.myUID && person.user_id == data.myUID;
        const row = make('div', 'd-flex align-items-center gap-3');
        if (person.user_avatar) {
            const avatar = make('img', 'rounded');
            avatar.src = person.user_avatar;
            avatar.alt = '';
            avatar.width = 48;
            row.append(avatar);
        }
        const text = make('div');
        text.append(mine ? make('div', 'fw-bold', 'You are sitting here') : steamName(person));
        if (mine || data.isStaff) text.append(make('div', 'text-body-secondary', person.ticket_id ? `Ticket #${person.ticket_id}` : 'No ticket needed'));
        row.append(text);
        body.append(row);
        showActivity(person);
        if (!mine && !data.isStaff) return;

        const actions = make('div', 'd-flex flex-wrap gap-2 mt-3');
        if (!mine) {
            actions.append(makeButton('btn-outline-primary seat-move', 'Move to Another Seat', () => {
                setMoving(person);
                modal.hide();
            }));
            if (person.ticket_id) actions.append(transferButton(person));
            body.append(actions);
            return;
        }
        actions.append(makeButton('btn-outline-warning seat-stand', 'Stand Up', () => {
            const query = new URLSearchParams({
                standFromSteat: 'true', standFromSteatX: place.x, standFromSteatY: place.y, standFromSteatRoom: place.room_id,
            });
            window.location = `/seating?${query}`;
        }));
        if (person.ticket_id) actions.append(transferButton(person));
        body.append(actions);
    }

    // The visitor's choices for a free seat: one row for each ticket they can use.
    function showFree(seat, place) {
        const room = data.rooms.find((candidate) => candidate.id == place.room_id);
        const link = (text, href) => {
            const anchor = make('a', 'btn btn-primary w-100', text);
            anchor.href = href;
            return anchor;
        };
        if (!data.myUID) {
            body.append(make('p', '', 'Log in to pick this seat.'), link('Log in with Steam', '/auth/steam'));
            return;
        }
        if (seat.staff && !data.isStaff) {
            body.append(make('p', 'mb-0', 'This seat is for staff.'));
            return;
        }
        const tickets = data.tickets.filter((ticket) => ticket.item_id == room.ticket_item_id);
        if (room.ticket_item_id && !tickets.length) {
            body.append(make('p', '', `You need a ticket for this room.${data.hasStore ? '' : ' Ask our staff for one.'}`), ...data.hasStore ? [link('Get a Ticket', `/store/item/${room.ticket_item_id}`)] : []);
            return;
        }

        let password = null;
        if (seat.reserved) {
            const label = make('label', 'form-label', 'This seat is reserved. Enter its password:');
            label.htmlFor = 'seatPassword';
            password = make('input', 'form-control mb-3');
            password.id = 'seatPassword';
            password.type = 'password';
            password.maxLength = 100;
            password.autocomplete = 'off';
            body.append(label, password);
        }
        const sit = (ticketID) => {
            if (password && !password.value) {
                showProblem('Enter the password for this seat.');
                password.focus();
                return;
            }
            send({ action: 'takeSeat', ...place, ticket_id: ticketID, password: password ? password.value : '' });
        };

        if (!room.ticket_item_id) {
            body.append(makeButton('btn-primary w-100 seat-sit', 'Sit Here', () => sit(0)));
        } else {
            const list = make('div', 'list-group');
            for (const ticket of tickets) {
                const current = data.people.find((person) => person.ticket_id == ticket.id);
                const row = make('div', 'list-group-item d-flex justify-content-between align-items-center gap-3');
                const text = make('div');
                text.append(make('div', 'fw-bold', `Ticket #${ticket.id}`));
                text.append(make('div', 'small text-body-secondary', current
                    ? `Now at ${roomName(current.room_id)}: ${current.x} x ${current.y}`
                    : 'Not seated yet'));
                row.append(text, current
                    ? makeButton('btn-outline-primary text-nowrap seat-sit', 'Move Here', () => sit(ticket.id))
                    : makeButton('btn-primary text-nowrap seat-sit', 'Sit Here', () => sit(ticket.id)));
                list.append(row);
            }
            body.append(list);
        }

        // Enter works when there is only one choice.
        const choices = body.querySelectorAll('.seat-sit');
        if (password && choices.length === 1) {
            password.addEventListener('keydown', (event) => {
                if (event.key === 'Enter') choices[0].click();
            });
        }
    }

    // Staff can put a password on a seat until a chosen time.
    function showStaffTools(seat, place) {
        const details = make('details', 'border-top mt-3 pt-3');
        details.append(make('summary', '', seat.reserved ? 'Staff: change seat password' : 'Staff: reserve with a password'));

        const field = (labelText, id, type, className) => {
            const label = make('label', 'form-label mt-2 mb-1', labelText);
            label.htmlFor = id;
            const input = make('input', `form-control ${className}`);
            input.id = id;
            input.type = type;
            details.append(label, input);
            return input;
        };
        const password = field(seat.reserved ? 'New password' : 'Password', 'reservePassword', 'text', 'reserve-password');
        password.maxLength = 100;
        password.autocomplete = 'off';
        const expires = field('Needed until', 'reserveExpires', 'datetime-local', 'reserve-expires');
        setDateInput(expires, seat.reserved_until || midnightIn(14));

        const actions = make('div', 'd-flex flex-wrap gap-2 mt-3');
        actions.append(makeButton('btn-warning reserve-save', seat.reserved ? 'Change Password' : 'Reserve Seat', () => {
            send({ action: 'reserveSeat', ...place, password: password.value, expires: getDateInput(expires) });
        }));
        if (seat.reserved) {
            actions.append(makeButton('btn-outline-danger reserve-remove', 'Remove Password', () => {
                send({ action: 'unreserveSeat', ...place });
            }));
        }
        details.append(actions);
        staffArea.append(details);
    }

    dialog.addEventListener('shown.bs.modal', () => document.getElementById('seatPassword')?.focus());

    function openSeat(x, y, roomID) {
        const seat = at(data.seats, x, y, roomID);
        if (!seat || !seat.sittable) return;
        const person = at(data.people, x, y, roomID);
        const place = { room_id: roomID, x, y };

        title.textContent = `${roomName(roomID)}: ${x} x ${y}`;
        const [status, colour] = person ? ['Taken', 'text-bg-secondary']
            : seat.reserved ? ['Reserved', 'text-bg-warning']
            : seat.staff ? ['Staff', 'text-bg-info'] : ['Open', 'text-bg-success'];
        badge.textContent = status;
        badge.className = `seat-badge badge ms-2 ${colour}`;

        showProblem('');
        body.replaceChildren();
        staffArea.replaceChildren();
        if (moving) {
            showMove(person, place);
            modal.show();
            return;
        }
        if (seat.reserved) {
            body.append(make('p', 'small text-body-secondary', `Password needed until ${formatDateTime(seat.reserved_until)}`));
        }
        if (person) showTaken(person, place); else showFree(seat, place);
        if (data.isStaff) showStaffTools(seat, place);
        modal.show();
    }
    openSeat.isMoving = () => Boolean(moving);
    openSeat.stopMoving = () => setMoving(null);
    return openSeat;
}
