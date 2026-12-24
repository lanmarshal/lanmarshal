// The Refund window on the sales page. Uses make() from people.js and showSalesStatus() from the page.
(() => {
    const byID = (id) => document.getElementById(id);
    const dollars = (cents) => `$${(cents / 100).toFixed(2)}`;
    const count = (number) => `${number} ${number === 1 ? 'ticket' : 'tickets'}`;
    const dialog = byID('refund_dialog');
    const amount = byID('refund_amount');
    const send = byID('refund_send');
    let order = null; // { id, buyer }
    let details = null; // what the site said about it
    let busy = false;

    function showProblem(message) {
        byID('refund_problem').textContent = message || '';
        byID('refund_problem').hidden = !message;
    }

    const chosenTickets = () => [...byID('refund_ticket_list').querySelectorAll('input:checked')].map((box) => Number(box.value));

    // Cents to refund, or null if the amount can't be used.
    function chosenCents() {
        if (!details.left) return 0;
        const text = amount.value.trim();
        if (!/^\d{1,6}(\.\d{1,2})?$/.test(text)) return null;
        const cents = Math.round(Number(text) * 100);
        return cents <= details.left ? cents : null;
    }

    // Says on the button exactly what it is going to do.
    function updateButton() {
        const cents = chosenCents();
        const tickets = chosenTickets().length;
        const refunded = details.refunds.some((refund) => ['completed', 'pending'].includes(refund.status));
        const tooMany = tickets > details.bought;
        amount.classList.toggle('is-invalid', cents === null);
        const parts = [];
        if (cents) parts.push(`${details.door ? 'Note Refund of' : 'Refund'} ${dollars(cents)}`);
        if (tickets) parts.push(`${cents ? 'and cancel' : 'Cancel'} ${count(tickets)}`);
        send.textContent = parts.join(' ') || 'Refund';
        send.disabled = busy || cents === null || tooMany || !parts.length || (!cents && !refunded);
        showProblem(tooMany ? `This order only had ${count(details.bought)}.` : '');
    }

    function ticketRow(ticket) {
        const row = make('div', 'form-check');
        const box = make('input', 'form-check-input');
        box.type = 'checkbox';
        box.value = ticket.id;
        box.id = `refund_ticket_${ticket.id}`;
        // Someone who is already here, or was given the ticket, shouldn't lose it by accident.
        box.checked = details.exact && !ticket.checked_in && !ticket.transferred;
        const label = make('label', 'form-check-label text-break', `${ticket.item} #${ticket.id}, held by ${ticket.holder}`);
        label.htmlFor = box.id;
        label.append(make('span', 'text-body-secondary', ticket.seat ? ` · ${ticket.seat}` : ' · no seat picked'));
        if (ticket.likely) label.append(make('span', 'badge text-bg-info ms-2', 'Made with this payment'));
        if (ticket.transferred) label.append(make('span', 'badge text-bg-warning ms-2', 'Not the buyer'));
        if (ticket.checked_in) label.append(make('span', 'badge text-bg-success ms-2', 'Checked in'));
        row.append(box, label);
        return row;
    }

    function showDetails() {
        byID('refund_history').replaceChildren(
            make('div', '', `Paid ${dollars(details.paid)}`),
            ...details.refunds.map((refund) => make('div', 'text-body-secondary',
                `${dollars(refund.cents)} refund ${refund.status} on ${new Date(refund.date).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })} ${refund.by ? `by ${refund.by}` : "on PayPal's site"}`)));
        byID('refund_money').hidden = !details.left;
        amount.value = (details.left / 100).toFixed(2);
        byID('refund_left').textContent = `Up to ${dollars(details.left)}. ${details.door ? 'This was paid at the door, so give the money back yourself. The site only writes it down.' : 'PayPal usually keeps its fee.'}`;
        if (!details.left) byID('refund_history').append(make('div', 'mt-2', ['completed', 'partially_refunded', 'refunded'].includes(details.status)
            ? 'There is nothing left to refund.' : `PayPal says this payment is ${details.status}, so it can't be refunded now.`));

        byID('refund_tickets').hidden = !details.bought;
        byID('refund_ticket_list').replaceChildren(...details.tickets.map(ticketRow));
        let help = 'Cancelled tickets free their seat and go back on sale.';
        if (!details.tickets.length) help = 'This order has no tickets left to cancel.';
        else if (!details.exact) help = `This order had ${count(details.bought)}, but older orders don't record which. Check before you tick any. ${help}`;
        byID('refund_ticket_help').textContent = help;
        byID('refund_loading').hidden = true;
        byID('refund_details').hidden = false;
        updateButton();
    }

    async function open(button) {
        const current = { id: button.dataset.order, buyer: button.dataset.buyer };
        order = current;
        details = null;
        byID('refund_title').textContent = `Refund order #${order.id} by ${order.buyer}`;
        byID('refund_details').hidden = true;
        byID('refund_loading').hidden = false;
        send.disabled = true;
        send.textContent = 'Refund';
        showProblem('');
        bootstrap.Modal.getOrCreateInstance(dialog).show();
        let result = {};
        let ok = false;
        try {
            const response = await fetch(`/api/admin/sales/${current.id}/refund`);
            ok = response.ok;
            result = await response.json();
        } catch {
            ok = false;
        }
        if (order !== current) return; // another order was opened in the meantime
        if (!ok) {
            byID('refund_loading').hidden = true;
            return showProblem(result.error || 'Could not reach the site. Please try again.');
        }
        details = result;
        showDetails();
    }

    async function submit(event) {
        event.preventDefault();
        if (!details || busy || send.disabled) return;
        const cents = chosenCents();
        const tickets = chosenTickets();
        const what = `${send.textContent} for order #${order.id} by ${order.buyer}?`;
        const warning = cents && details.bought && details.tickets.length && !tickets.length ? ' No tickets will be cancelled.' : '';
        if (!window.confirm(`${what}${warning} This can't be undone.`)) return;

        busy = true;
        send.disabled = true;
        send.textContent = 'Working…';
        let problem = null;
        try {
            const response = await fetch(`/api/admin/sales/${order.id}/refund`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ amount: (cents / 100).toFixed(2), tickets, seen: details.seen }),
            });
            const result = await response.json().catch(() => ({}));
            if (response.ok) {
                const done = [];
                if (result.refunded) done.push(`${result.refunded} was refunded${result.pending ? ' (PayPal is still processing it)' : ''}`);
                if (result.cancelled) done.push(`${count(result.cancelled)} cancelled`);
                sessionStorage.setItem('salesStatus', `Order #${order.id}: ${done.join(', ')}.`);
                return window.location.reload();
            }
            problem = result.error;
        } catch {
            problem = 'Lost the connection, so the refund may or may not have gone through. Close this window and open it again to check';
        }
        // Trying again needs a fresh look at the payment, so the button stays off until the window is opened again.
        busy = false;
        send.textContent = 'Refund';
        showProblem(`${problem || 'Something went wrong. Close this window and open it again to check what happened'}.`.replace(/\.\.$/, '.'));
        byID('refund_details').hidden = true;
    }

    for (const button of document.querySelectorAll('.sale-refund')) button.addEventListener('click', () => open(button));
    byID('refund_form').addEventListener('submit', submit);
    byID('refund_form').addEventListener('input', () => { if (details) updateButton(); });
    dialog.addEventListener('hide.bs.modal', (event) => { if (busy) event.preventDefault(); });

    const saved = sessionStorage.getItem('salesStatus');
    if (saved) {
        sessionStorage.removeItem('salesStatus');
        showSalesStatus(saved);
    }
})();
