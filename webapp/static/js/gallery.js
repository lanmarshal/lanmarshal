// The photo gallery. Uses make() from people.js, shrink() from shrink.js, and galleryPhotos and galleryEvent from the page.
(() => {
    const byID = (id) => document.getElementById(id);
    const dialog = byID('photo_dialog');
    let photos = galleryPhotos;
    let shown = null; // the picture in the large view

    const address = (photo, small) => `/gallery/photo/${photo.file}${small ? '_small' : ''}.jpg`;
    // The pictures that Previous and Next go through: everyone's pictures, the ones waiting for approval, or the hidden ones.
    const kind = (photo) => (photo.approved ? 'approved' : photo.hidden ? 'hidden' : 'waiting');
    const group = (wanted) => photos.filter((photo) => kind(photo) === wanted);
    const count = (list) => `${list.length} ${list.length === 1 ? 'picture' : 'pictures'}`;

    function showProblem(message) {
        byID('photo_problem').textContent = message || '';
        byID('photo_problem').hidden = !message;
        if (message) byID('photo_problem').scrollIntoView({ block: 'center' });
    }

    function thumbnail(photo) {
        const button = make('button', 'photo-open');
        button.type = 'button';
        button.setAttribute('aria-label', `Open picture by ${photo.by}`);
        const image = make('img');
        image.loading = 'lazy';
        image.alt = '';
        image.addEventListener('load', () => {
            photo.shape = Math.min(2.5, Math.max(0.5, image.naturalWidth / image.naturalHeight));
            button.style.setProperty('--shape', photo.shape);
        });
        if (photo.shape) button.style.setProperty('--shape', photo.shape); // so it doesn't jump when drawn again
        image.src = address(photo, true);
        button.append(image);
        button.addEventListener('click', () => {
            show(photo);
            bootstrap.Modal.getOrCreateInstance(dialog).show();
        });
        return button;
    }

    function draw() {
        const waiting = group('waiting');
        const approved = group('approved');
        const hidden = group('hidden');
        byID('photo_waiting').hidden = !waiting.length;
        byID('photo_waiting').querySelector('.photo-rows').replaceChildren(...waiting.map(thumbnail));
        byID('photo_hidden').hidden = !hidden.length;
        byID('photo_hidden').querySelector('.photo-rows').replaceChildren(...hidden.map(thumbnail));
        byID('photo_waiting_link').hidden = !waiting.length;
        byID('photo_waiting_link').textContent = `${count(waiting)} waiting for approval`;
        byID('photo_approved').replaceChildren(...approved.map(thumbnail));
        byID('photo_count').textContent = approved.length ? ` · ${count(approved)}` : '';
        byID('photo_none').hidden = photos.length > 0;
    }

    function show(photo) {
        shown = photo;
        byID('photo_large').src = address(photo);
        byID('photo_large').alt = `Picture by ${photo.by}`;
        byID('photo_by').textContent = `Added by ${photo.by} on ${formatDate(photo.date)}${{ approved: '', waiting: '. Waiting for approval', hidden: '. Hidden by staff' }[kind(photo)]}`;
        byID('photo_delete').hidden = !photo.removable;
        if (byID('photo_approve')) {
            byID('photo_approve').hidden = photo.approved;
            byID('photo_approve').textContent = photo.hidden ? 'Show Again' : 'Approve';
            byID('photo_hide').hidden = !photo.approved;
        }
        const list = group(kind(photo));
        const place = list.indexOf(photo);
        byID('photo_place').textContent = `${place + 1} of ${list.length}`;
        byID('photo_previous').hidden = place === 0;
        byID('photo_next').hidden = place === list.length - 1;
        if (list[place + 1]) new Image().src = address(list[place + 1]); // so the next one shows right away
    }

    function step(by) {
        const list = group(kind(shown));
        const photo = list[list.indexOf(shown) + by];
        if (photo) show(photo);
    }

    // Approves, hides or deletes. Returns whether it worked.
    async function change(action, ids) {
        showProblem('');
        try {
            const response = await fetch(`/api/gallery/${action}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ids }),
            });
            if (response.ok) {
                if (action === 'delete') photos = photos.filter((photo) => !ids.includes(photo.id));
                else for (const photo of photos) if (ids.includes(photo.id)) Object.assign(photo, { approved: action === 'approve', hidden: action === 'hide' });
                draw();
                return true;
            }
            showProblem((await response.json().catch(() => ({}))).error || 'Something went wrong. Please try again.');
        } catch {
            showProblem('Could not reach the site. Please try again.');
        }
        bootstrap.Modal.getInstance(dialog)?.hide(); // the message is behind it
        return false;
    }

    // Does something to the large picture, then moves on to the next one, or closes after the last.
    async function changeShown(action) {
        const list = group(kind(shown));
        const next = list[list.indexOf(shown) + 1] || list[list.indexOf(shown) - 1];
        if (!await change(action, [shown.id])) return;
        if (next) show(next);
        else bootstrap.Modal.getInstance(dialog).hide();
    }

    byID('photo_previous').addEventListener('click', () => step(-1));
    byID('photo_next').addEventListener('click', () => step(1));
    byID('photo_delete').addEventListener('click', () => {
        if (window.confirm('Delete this picture? This cannot be undone.')) changeShown('delete');
    });
    byID('photo_approve')?.addEventListener('click', () => changeShown('approve'));
    byID('photo_hide')?.addEventListener('click', () => changeShown('hide'));
    byID('photo_approve_all')?.addEventListener('click', () => {
        const ids = group('waiting').map((photo) => photo.id);
        if (window.confirm(`Show ${ids.length === 1 ? 'this picture' : `all ${ids.length} pictures`} to everyone?`)) change('approve', ids);
    });
    // On the whole page, as the focus is lost when the button that has it is hidden.
    document.addEventListener('keydown', (event) => {
        if (!dialog.classList.contains('show')) return;
        if (event.key === 'ArrowLeft') step(-1);
        if (event.key === 'ArrowRight') step(1);
    });

    // Swiping on a phone. Not while zoomed in, as that moves the picture around.
    let touch = null;
    const stage = byID('photo_stage');
    stage.addEventListener('touchstart', (event) => {
        touch = event.touches.length === 1 && !(window.visualViewport?.scale > 1.05) ? event.touches[0] : null;
    }, { passive: true });
    stage.addEventListener('touchend', (event) => {
        if (!touch) return;
        const x = event.changedTouches[0].clientX - touch.clientX;
        const y = event.changedTouches[0].clientY - touch.clientY;
        touch = null;
        if (Math.abs(x) > 50 && Math.abs(x) > Math.abs(y) * 1.5) step(x < 0 ? 1 : -1);
    });

    // Returns an error message, or null.
    async function upload(file) {
        const form = new FormData();
        form.append('gathering_id', galleryEvent);
        try {
            const bitmap = await createImageBitmap(file);
            form.append('photo', await shrink(bitmap, 2048, 0.85), 'photo.jpg');
            form.append('small', await shrink(bitmap, 480, 0.8), 'small.jpg');
            bitmap.close();
        } catch {
            return "your browser can't read it. Try saving it as a JPG first";
        }
        try {
            const response = await fetch('/api/gallery/photos', { method: 'POST', body: form });
            const result = await response.json().catch(() => ({}));
            if (!response.ok) return result.error || 'something went wrong';
            photos.unshift(result);
            draw();
            return null;
        } catch {
            return 'could not reach the site';
        }
    }

    let uploading = false;
    async function uploadAll(files) {
        if (uploading || !files.length) return;
        uploading = true;
        byID('photo_files').disabled = true;
        showProblem('');
        const problems = [];
        const before = photos.length;
        for (const [index, file] of files.entries()) {
            byID('photo_progress').textContent = `Uploading ${index + 1} of ${files.length}…`;
            const problem = await upload(file); // one at a time, so a phone doesn't run out of memory
            if (problem) problems.push(`${file.name}: ${problem}.`);
        }
        const added = photos.length - before;
        byID('photo_progress').textContent = added ? `${added} ${added === 1 ? 'picture' : 'pictures'} added. Thank you!` : '';
        if (problems.length) showProblem(problems.join(' '));
        byID('photo_files').disabled = false;
        byID('photo_files').value = '';
        uploading = false;
    }

    const drop = byID('photo_drop');
    if (drop) {
        byID('photo_files').addEventListener('change', (event) => uploadAll([...event.target.files]));
        for (const type of ['dragenter', 'dragover', 'dragleave', 'drop']) {
            drop.addEventListener(type, (event) => {
                event.preventDefault();
                drop.classList.toggle('over', type === 'dragenter' || type === 'dragover');
            });
        }
        drop.addEventListener('drop', (event) => uploadAll([...event.dataTransfer.files]));
        window.addEventListener('beforeunload', (event) => { if (uploading) event.preventDefault(); });
    }

    draw();
})();
