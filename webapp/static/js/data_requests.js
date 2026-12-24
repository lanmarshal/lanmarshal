// Forms with a "data-send" address are sent as JSON. After that the page opens again, or the one in "data-next".
// With "data-done", it stays as it is and the button says that instead.
// "data-ask" is a question to answer first.

// Waits until the site has started again. "boot" is from before.
async function waitForRestart(boot) {
    for (let tries = 0; tries < 60; tries++) {
        await new Promise((resolve) => { setTimeout(resolve, 1000); });
        const answer = await fetch('/api/started').then((response) => (response.ok ? response.json() : null)).catch(() => null);
        if (answer && answer.boot !== boot) return true;
    }
    return false;
}

document.addEventListener('submit', async (event) => {
    const form = event.target;
    if (!form.dataset.send) return;
    event.preventDefault();
    if (form.dataset.ask && !window.confirm(form.dataset.ask)) return;
    const [button, problem, label] = [form.querySelector('[type=submit]'), form.querySelector('[role=alert]'), form.querySelector('[type=submit]').textContent];
    const fail = (message) => {
        problem.textContent = message;
        problem.hidden = false;
        button.disabled = false;
        button.textContent = label;
    };
    button.disabled = true;
    problem.hidden = true;
    const { reply, error } = await sendJSON(form.dataset.send, Object.fromEntries(new FormData(form)));
    if (error) return fail(error);
    if (reply.boot) {
        button.textContent = 'Restarting the site…';
        if (!await waitForRestart(reply.boot)) return fail('It is saved, but the site is not back yet. Look at the log of the site');
    }
    if (form.dataset.done) return void (button.textContent = form.dataset.done);
    const next = reply.next || form.dataset.next;
    if (next) location.assign(next);
    else location.reload();
});
