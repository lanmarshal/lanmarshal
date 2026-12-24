// Turning the mouse wheel over a number input changes it, like its arrows do. Only after clicking the input,
// so scrolling down a page never changes a price or a score by accident.
(() => {
    const NOTCH = 100; // how far one click of a mouse wheel scrolls, about. Touchpads send many small steps
    let turned = 0;
    let last = null;

    function step(input, up) {
        const before = input.value;
        if (input.step === 'any') {
            // The browser doesn't know how far to go, so change it by 1, within the limits.
            const value = Number(((input.valueAsNumber || 0) + (up ? 1 : -1)).toFixed(6));
            const low = input.min === '' ? -Infinity : Number(input.min);
            const high = input.max === '' ? Infinity : Number(input.max);
            input.value = Math.min(high, Math.max(low, value));
        } else if (up) {
            input.stepUp();
        } else {
            input.stepDown();
        }
        if (input.value === before) return;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
    }

    document.addEventListener('wheel', (event) => {
        const input = event.target;
        if (!(input instanceof HTMLInputElement) || input.type !== 'number' || input !== document.activeElement) return;
        if (input.disabled || input.readOnly || event.ctrlKey || !event.deltaY) return; // Ctrl and the wheel zooms
        event.preventDefault(); // the page stays where it is
        if (input !== last || Math.sign(event.deltaY) !== Math.sign(turned)) turned = 0;
        last = input;
        // Some browsers count in lines or pages instead of pixels.
        turned += event.deltaMode === 0 ? event.deltaY : Math.sign(event.deltaY) * NOTCH;
        // A real wheel can send a bit less than a full notch.
        if (Math.abs(turned) < NOTCH / 2) return;
        step(input, turned < 0);
        turned = 0;
    }, { passive: false });
})();
