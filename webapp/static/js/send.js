// Sends something to the site as JSON. Returns { reply }, or { error } to show.
async function sendJSON(url, body = {}) {
    try {
        const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const reply = await response.json();
        return response.ok ? { reply } : { error: reply.error || 'That did not work. Try again' };
    } catch {
        return { error: 'Could not reach the site. Check your connection and try again' };
    }
}

// Shows a message in the box with this ID, or hides it when there is none.
function showMessage(id, message) {
    const box = document.getElementById(id);
    box.textContent = message || '';
    box.hidden = !message;
}
