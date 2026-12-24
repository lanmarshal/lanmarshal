// The dialog for giving a ticket to someone else.
// Needs the #transferDialog markup from seating.handlebars, and people.js.

// Returns a function that opens the dialog. person: the seated person whose ticket it is.
function createTicketTransfer() {
    const dialog = document.getElementById('transferDialog');
    const modal = new bootstrap.Modal(dialog);
    const title = dialog.querySelector('.modal-title');
    const problem = dialog.querySelector('.transfer-problem');
    const results = dialog.querySelector('.transfer-results');
    const searchBox = document.getElementById('transferSearch');
    let holder = null;
    let timer = null;
    let latest = 0; // so that a slow, older search can't replace newer results

    function showProblem(message) {
        problem.textContent = message;
        problem.hidden = !message;
    }
    const showNote = (text) => results.replaceChildren(make('p', 'text-body-secondary mb-0', text));

    async function transfer(user, button) {
        if (!window.confirm(`Transfer ticket #${holder.ticket_id}, and its seat, to ${user.name}? You cannot take this back.`)) return;
        showProblem('');
        button.disabled = true;
        try {
            const response = await fetch('/api/seating', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'transferTicket', ticket_id: holder.ticket_id, user_id: user.id }),
            });
            if (response.ok) {
                window.location = '/seating';
                return;
            }
            showProblem(response.status === 400 ? await response.text() : 'Something went wrong. Please try again.');
        } catch {
            showProblem('Could not reach the site. Please try again.');
        }
        button.disabled = false;
    }

    async function search() {
        const number = ++latest;
        const wanted = searchBox.value.trim();
        showProblem('');
        if (wanted.length < 2) {
            showNote('Type at least 2 letters of their name.');
            return;
        }
        try {
            const response = await fetch(`/api/seating/people?${new URLSearchParams({ search: wanted, except: holder.user_id })}`);
            if (!response.ok) throw new Error(`Status ${response.status}`);
            const { people, more } = await response.json();
            if (number !== latest) return;
            if (!people.length) {
                showNote('Nobody found.');
                return;
            }
            results.replaceChildren(...people.map((user) => (
                personRow(user, 'Transfer', 'btn-primary', (button) => transfer(user, button)))));
            if (more) results.append(make('p', 'small text-body-secondary mb-0', `${more} more. Type more of the name to narrow it down.`));
        } catch {
            if (number === latest) showProblem('The search did not work. Refresh the page and try again.');
        }
    }

    searchBox.addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(search, 200);
    });
    dialog.addEventListener('shown.bs.modal', () => searchBox.focus());

    return (person) => {
        holder = person;
        title.textContent = `Transfer Ticket #${person.ticket_id}`;
        dialog.querySelector('.transfer-holder').textContent = person.user_handle;
        searchBox.value = '';
        search();
        modal.show();
    };
}
