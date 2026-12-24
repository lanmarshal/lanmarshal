// Buttons used by the admin forms:
//  - data-toggle-form="id" shows or hides the form with that id.
//  - data-cancel-form="id" undoes what was typed and hides it.
//  - A form with data-confirm="question" asks before it is sent.
document.addEventListener('DOMContentLoaded', () => {
    const showForm = (id, show) => {
        const form = document.getElementById(id);
        form.hidden = !show;
        document.querySelector(`[data-toggle-form="${id}"]`).setAttribute('aria-expanded', show);
        if (show) form.querySelector('input:not([type="hidden"])').focus();
    };
    for (const button of document.querySelectorAll('[data-toggle-form]')) {
        const id = button.dataset.toggleForm;
        button.addEventListener('click', () => showForm(id, document.getElementById(id).hidden));
    }
    for (const button of document.querySelectorAll('[data-cancel-form]')) {
        button.addEventListener('click', () => {
            const form = document.getElementById(button.dataset.cancelForm);
            form.reset();
            // Dates are filled in by datetime.js, so a reset would leave them empty.
            for (const input of form.querySelectorAll('input[type="datetime-local"]')) setDateInput(input, input.dataset.value);
            showForm(form.id, false);
        });
    }
    for (const form of document.querySelectorAll('[data-confirm]')) {
        form.addEventListener('submit', (event) => {
            if (!window.confirm(form.dataset.confirm)) event.preventDefault();
        });
    }
});
