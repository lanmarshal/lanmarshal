// The Backup and Restore page.
function formatSize(bytes) {
    const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    for (; bytes >= 1000 && i < units.length - 1; i++) bytes /= 1024;
    return `${i && bytes < 10 ? bytes.toFixed(1) : Math.round(bytes)} ${units[i]}`;
}

// What someone should know before they restore this backup.
function backupWarnings({ counts, paused, admins, you, settings, uploaded }) {
    const orders = counts.find((row) => row.label === 'Paid orders');
    const lost = orders ? orders.now - orders.then : 0;
    return [
        lost > 0 && `${lost} paid ${lost === 1 ? 'order' : 'orders'} will be gone from the site, but the money stays where it is. Look at Sales first.`,
        'Everything that was added or changed since this backup will be gone.',
        'Everyone has to log in again.',
        !admins && 'Nobody in this backup is a super admin. You would need the make-admin command on the server afterwards.',
        admins > 0 && !you && 'You are not a super admin in this backup, so you could not open this page afterwards.',
        paused > 0 && `${paused} scheduled ${paused === 1 ? 'announcement is' : 'announcements are'} paused, so old ones are not sent. Choose a new time for each one you still want.`,
        !settings && (uploaded ? 'There are no settings in this backup, so the ones on this server stay.' : 'The settings and keys on this server stay as they are.'),
        'The site makes a backup of how it is now first. It is then in the list of automatic backups.',
    ].filter(Boolean);
}

function settingsText(settings) {
    if (!settings.length) return 'They are the same as the ones on this server.';
    const list = ['changed', 'added', 'removed'].map((change) => [change, settings.filter((setting) => setting.change === change).map((setting) => setting.name)]).filter(([, names]) => names.length);
    return `${list.map(([change, names]) => `Will be ${change}: ${names.join(', ')}.`).join(' ')} Turn this off for a test copy of the site, so it doesn't use the real PayPal and Discord. The old file is kept on the server as .env.before-restore.`;
}

const BACKUP_JOBS = { full: 'Making a full backup. This can take a few minutes.', nightly: 'Making the automatic backup.', check: 'Unpacking and checking the backup.', restore: 'Restoring the backup. The site will be back in a moment.' };

function backupPage(data) {
    const get = (id) => document.getElementById(id);
    const make = (tag, className, text) => Object.assign(document.createElement(tag), { className, textContent: text ?? '' });
    const wait = (milliseconds) => new Promise((resolve) => { setTimeout(resolve, milliseconds); });
    let shown = null; // the backup in the review, so that typing in it isn't lost

    function busy(text) {
        get('backup_busy').hidden = !text;
        get('backup_busy_text').textContent = text || '';
        for (const button of document.querySelectorAll('[data-busy]')) button.disabled = Boolean(text);
    }

    function drawReview({ staged }) {
        get('review').hidden = !staged;
        if (!staged || shown === staged.id) return;
        shown = staged.id;
        get('review_form').reset();
        get('review_env').checked = true;
        get('review_date').textContent = `Made on ${formatDateTime(staged.date)}.`;
        get('review_counts').replaceChildren(...staged.counts.map(({ label, now, then }) => {
            const row = make('tr', '');
            row.append(make('td', '', label), make('td', 'text-end', now), make('td', `text-end ${then < now ? 'text-warning fw-bold' : ''}`, then));
            return row;
        }));
        get('review_notes').replaceChildren(...backupWarnings(staged).map((text) => make('li', '', text)));
        get('review_settings').hidden = !staged.settings;
        if (staged.settings) get('review_changes').textContent = settingsText(staged.settings);
        get('review').scrollIntoView({ behavior: 'smooth', block: 'center' });
    }

    function draw(next) {
        data = next;
        const { job, download, automatic, last, problem } = data;
        busy(job?.state === 'working' ? BACKUP_JOBS[job.kind] : '');
        if (job?.state === 'failed' && job.kind !== 'nightly') showMessage('backup_problem', job.problem);
        showMessage('backup_nightly', problem && `The last automatic backup failed: ${problem}`);
        showMessage('backup_last', last && (last.problem ? `The backup of ${formatDateTime(last.backup)} could not be restored on ${formatDateTime(last.at)}, so everything was put back: ${last.problem}` : `The backup of ${formatDateTime(last.backup)} was restored on ${formatDateTime(last.at)}${last.env ? ', with its settings and keys' : ''}.`));
        get('backup_last').classList.toggle('alert-success', !last?.problem);
        get('backup_last').classList.toggle('alert-danger', Boolean(last?.problem));
        get('full_ready').hidden = !download;
        if (download) {
            get('full_about').textContent = `${download.name}, ${formatSize(download.size)}.`;
            get('full_download').href = `/admin/backup/download/${download.token}`;
        }
        drawReview(data);
        get('automatic_list').replaceChildren(...automatic.map((backup) => {
            const row = make('tr', '');
            const button = make('button', 'btn btn-sm btn-outline-primary', 'Restore');
            Object.assign(button, { type: 'button', disabled: job?.state === 'working' });
            button.dataset.busy = '';
            button.setAttribute('aria-label', `Restore the backup of ${formatDateTime(backup.date)}`);
            button.addEventListener('click', () => send('/check', { id: backup.id }));
            const actions = make('td', 'text-end');
            actions.append(button);
            row.append(make('td', '', formatDateTime(backup.date)), make('td', '', backup.kind === 'nightly' ? 'Nightly' : 'Before a restore'), make('td', 'text-end', formatSize(backup.size)), actions);
            return row;
        }));
        if (!automatic.length) {
            const cell = make('td', 'text-body-secondary', 'None yet. The first one is made about 10 minutes after the site starts.');
            cell.colSpan = 4;
            const row = make('tr', '');
            row.append(cell);
            get('automatic_list').append(row);
        }
    }

    // Asks how it is going until the job is done.
    let following = false;
    async function follow() {
        if (following) return;
        following = true;
        while (data.job?.state === 'working') {
            await wait(1000);
            try {
                const response = await fetch('/api/admin/backup');
                if (response.ok) draw(await response.json());
                else if (response.status === 403) return window.location.reload(); // logged out
            } catch { /* try again */ }
        }
        following = false;
    }

    async function send(path, body) {
        showMessage('backup_problem');
        const { reply, error } = await sendJSON(`/api/admin/backup${path}`, body);
        if (error) {
            showMessage('backup_problem', error);
            return false;
        }
        draw(reply);
        follow();
        return true;
    }

    get('full_form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const password = get('full_password').value;
        if (password !== get('full_again').value) return showMessage('backup_problem', 'The two passwords are not the same');
        if (await send('/full', { password })) event.target.reset();
    });

    // In parts, because proxies refuse big uploads. A part that fails is tried a few times.
    let uploaded = null; // the file that is already on the server, so another password doesn't need another upload
    async function upload(file) {
        const { reply, error } = await sendJSON('/api/admin/backup/upload', { size: file.size });
        if (error) throw new Error(error);
        for (let from = 0; from < file.size; from += reply.chunk) {
            busy(`Uploading: ${Math.floor((from / file.size) * 100)}%. Keep this page open.`);
            for (let attempt = 1; ; attempt++) {
                let problem = 'Could not reach the site. Check your connection and try again';
                try {
                    const response = await fetch(`/api/admin/backup/upload/${reply.id}?from=${from}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file.slice(from, from + reply.chunk) });
                    if (response.ok) break;
                    problem = (await response.json()).error || problem;
                } catch { /* try again */ }
                if (attempt === 4) throw new Error(problem);
                await wait(attempt * 2000);
            }
        }
    }
    get('upload_file').addEventListener('change', () => { uploaded = null; });
    get('upload_form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const [file] = get('upload_file').files;
        const password = get('upload_password').value;
        showMessage('backup_problem');
        try {
            if (uploaded !== file) await upload(file);
            uploaded = file;
        } catch (error) {
            busy('');
            return showMessage('backup_problem', error.message);
        }
        busy('');
        if (!await send('/check', { password })) uploaded = null;
        await follow();
        if (data.staged) {
            uploaded = null;
            event.target.reset();
        }
    });

    get('review_cancel').addEventListener('click', () => send('/cancel'));
    get('review_form').addEventListener('submit', async (event) => {
        event.preventDefault();
        showMessage('backup_problem');
        const { error } = await sendJSON('/api/admin/backup/restore', { id: data.staged.id, env: get('review_env').checked, confirm: get('review_confirm').value.trim() });
        if (error) return showMessage('backup_problem', error);
        busy(BACKUP_JOBS.restore);
        for (;;) {
            await wait(1500);
            try {
                const response = await fetch('/api/admin/backup');
                if (response.status === 403) { // it is back, and nobody is logged in any more
                    busy('');
                    get('review').hidden = true;
                    get('backup_last').className = 'alert alert-success py-2';
                    get('backup_last').textContent = 'The site is back. Log in and open this page again to see how it went. ';
                    get('backup_last').append(Object.assign(make('a', 'alert-link', 'Log in with Steam'), { href: '/auth/steam' }));
                    get('backup_last').hidden = false;
                    for (const button of document.querySelectorAll('[data-busy]')) button.disabled = true;
                    get('backup_last').scrollIntoView({ block: 'center' });
                    return;
                }
                if (response.ok) { // it didn't get as far as restarting
                    draw(await response.json());
                    return;
                }
            } catch { /* it is restarting */ }
        }
    });

    draw(data);
    follow();
}
