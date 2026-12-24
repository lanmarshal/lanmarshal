// The logo and icon on the Settings page. They are saved right away, and the rest of the page stays as it is.
document.addEventListener('DOMContentLoaded', () => {
    for (const row of document.querySelectorAll('[data-picture]')) {
        const [input, image, remove, problem] = ['input', 'img', 'button', '[role=alert]'].map((what) => row.querySelector(what));
        const address = `/api/admin/settings/pictures/${row.dataset.picture}`;
        const done = async (response) => {
            const reply = await response.json().catch(() => ({}));
            problem.textContent = response.ok ? '' : reply.error || 'That did not work. Try again';
            problem.hidden = response.ok;
            if (!response.ok) return;
            image.src = reply.src;
            image.hidden = remove.hidden = !reply.own;
        };
        const offline = () => new Response('{}', { status: 503 });
        input.addEventListener('change', async () => {
            const [file] = input.files;
            input.value = '';
            if (!file) return;
            if (file.size > Number(row.dataset.most)) return done(new Response('{"error":"Choose a picture of up to 1 MB"}', { status: 400 }));
            // The picture itself is what is sent, because other sites can't do that with someone's login.
            done(await fetch(address, { method: 'POST', headers: { 'Content-Type': file.type || 'image/unknown' }, body: file }).catch(offline));
        });
        remove.addEventListener('click', async () => done(await fetch(`${address}/remove`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(offline)));
    }
});
