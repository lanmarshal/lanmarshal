// A sponsor's banner, linked to their website. Without a banner, or if its file is missing,
// it is the default picture with their name on it.
function sponsorBanner(sponsor) {
    const link = document.createElement(sponsor.link ? 'a' : 'div');
    if (sponsor.link) {
        link.href = sponsor.link;
        link.target = '_blank';
        link.rel = 'noopener';
    }

    const showDefault = () => {
        const svg = (tag, attributes) => {
            const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
            for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
            return element;
        };
        const picture = svg('svg', { viewBox: '0 0 1170 230', width: '100%', role: 'img', 'aria-label': sponsor.company, style: 'display: block' });
        const text = svg('text', {
            x: 585, y: 115, 'text-anchor': 'middle', 'dominant-baseline': 'central',
            fill: '#ffffff', 'font-family': 'Arial, Helvetica, sans-serif', 'font-weight': 'bold', 'font-size': 110,
        });
        text.textContent = sponsor.company; // plain text, so a name can't contain HTML
        picture.append(svg('image', { href: '/images/default_banner.svg', width: 1170, height: 230 }), text);
        link.replaceChildren(picture);
        // Long names shrink to fit. The width is only known once it is on the page.
        requestAnimationFrame(() => {
            const width = text.getComputedTextLength();
            if (width > 1050) text.setAttribute('font-size', (110 * 1050) / width);
        });
    };

    if (!sponsor.banner) {
        showDefault();
        return link;
    }
    const image = document.createElement('img');
    image.width = 1170;
    image.style.cssText = 'width: 100%; height: auto;';
    image.alt = sponsor.company;
    image.addEventListener('error', showDefault);
    image.src = `/images/sponsors/${encodeURIComponent(sponsor.banner)}?${new Date(sponsor.updatedAt).getTime()}`;
    link.append(image);
    return link;
}

// Returns a function that puts sponsors in a random order, so nobody is always first.
// The same function always gives the same order, also for only some of the sponsors.
function sponsorShuffler() {
    const places = new Map();
    const placeOf = ({ id }) => {
        if (!places.has(id)) places.set(id, Math.random());
        return places.get(id);
    };
    return (sponsors) => sponsors.toSorted((a, b) => placeOf(a) - placeOf(b));
}
