// Shows a computer: on the profile, and on the card of someone in the seating chart. Uses make() from people.js.
const COMPUTER_SPECS = { cpu: 'Processor', gpu: 'Graphics card', memory: 'Memory', storage: 'Storage', motherboard: 'Motherboard', case: 'Case', monitor: 'Monitor', peripherals: 'Peripherals' };

// The years someone had it, such as "2015 to 2021", or ''.
function computerYears({ from, to }) {
    if (from && to) return from === to ? String(from) : `${from} to ${to}`;
    return from ? `Since ${from}` : to ? `Until ${to}` : '';
}

// A picture that opens in a new tab. "photo" has its file, or a url before it is uploaded.
function computerPhoto(photo, name) {
    const link = make('a');
    const image = make('img');
    image.src = photo.url || `/computers/photo/${photo.file}_small.jpg`;
    image.alt = `Picture of ${name}`;
    image.loading = 'lazy';
    Object.assign(link, { href: photo.url || `/computers/photo/${photo.file}.jpg`, target: '_blank', rel: 'noopener' });
    link.append(image);
    return link;
}

// The specs, story and pictures. "photoButton" can make a button for below each picture.
function computerDetails({ specs, photos }, photoButton) {
    const box = make('div');
    const list = make('dl', 'computer-specs');
    const add = (name, value) => { if (value) list.append(make('dt', '', name), make('dd', '', value)); };
    add('Years', computerYears(specs));
    for (const [key, name] of Object.entries(COMPUTER_SPECS)) add(name, specs[key]);
    if (list.children.length) box.append(list);
    if (specs.story) box.append(make('p', 'computer-story', specs.story));
    if (photos.length) {
        const pictures = make('div', 'computer-photos mb-2');
        for (const photo of photos) {
            const figure = make('figure');
            figure.append(computerPhoto(photo, specs.name));
            if (photo.hidden) figure.append(make('span', 'badge text-bg-warning', 'Hidden by staff'));
            if (photoButton) figure.append(photoButton(photo));
            pictures.append(figure);
        }
        box.append(pictures);
    }
    return box;
}
