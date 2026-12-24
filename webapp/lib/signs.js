// The shapes to choose from for the big screen, and for the banners of sponsors without one. Each is an SVG path around 0 0 that fits in a circle of 96.
const SIZE = 96;
const point = (angle, radius) => `${(radius * Math.cos(angle)).toFixed(2)} ${(radius * Math.sin(angle)).toFixed(2)}`;

// A shape with corners at these distances from the middle. "back" draws it the other way around, which makes a hole.
function corners(distances, back) {
    const points = distances.map((distance, i) => point(-Math.PI / 2 + i * Math.PI * 2 / distances.length, distance));
    return `M${(back ? points.reverse() : points).join('L')}Z`;
}
const hexagon = (radius, back) => corners(Array(6).fill(radius), back);

function trefoil() {
    const [hole, inner] = [SIZE * 0.17, SIZE * 0.26];
    const blades = [0, 1, 2].map((i) => {
        const from = -Math.PI / 2 + i * Math.PI * 2 / 3 - Math.PI / 6 + Math.PI / 3;
        const to = from + Math.PI / 3;
        return `M${point(from, inner)}L${point(from, SIZE)}A${SIZE} ${SIZE} 0 0 1 ${point(to, SIZE)}L${point(to, inner)}A${inner} ${inner} 0 0 0 ${point(from, inner)}Z`;
    });
    return `${blades.join('')}M${-hole} 0a${hole} ${hole} 0 1 0 ${hole * 2} 0a${hole} ${hole} 0 1 0 ${-hole * 2} 0Z`;
}

const SIGNS = {
    hexagon: { label: 'Hexagon', path: hexagon(SIZE) + hexagon(SIZE * 0.68, true) + hexagon(SIZE * 0.4) },
    star: { label: 'Star', path: corners(Array.from({ length: 10 }, (_, i) => (i % 2 ? SIZE * 0.42 : SIZE))) },
    trefoil: { label: 'Radiation sign', path: trefoil() },
};

module.exports = { SIGNS };
