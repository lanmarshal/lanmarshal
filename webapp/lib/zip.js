// Makes a .zip piece by piece, so a download with many pictures doesn't have to fit in the memory.
const { crc32, deflateRawSync } = require('node:zlib');

const MOST = 0xffffffff; // bytes. Bigger needs another kind of zip, which some programs can't open

// "entries" gives { name, contents, packed }: contents is a Buffer, and packed is true for one that can't get smaller, like a picture.
async function* zip(entries, now = new Date()) {
    const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    const list = [];
    let offset = 0;
    for await (const { name, contents, packed } of entries) {
        const file = Buffer.from(name);
        const data = packed ? contents : deflateRawSync(contents);
        // What both the file itself and the list at the end say about it. 0x800 means that the name is UTF-8.
        const about = Buffer.alloc(26);
        [20, 0x800, packed ? 0 : 8, time, date].forEach((value, i) => about.writeUInt16LE(value, i * 2));
        [crc32(contents), data.length, contents.length].forEach((value, i) => about.writeUInt32LE(value, 10 + i * 4));
        about.writeUInt16LE(file.length, 22);
        yield Buffer.concat([Buffer.from('PK\x03\x04'), about, file]);
        yield data;
        const rest = Buffer.alloc(14);
        rest.writeUInt32LE(offset, 10);
        list.push(Buffer.concat([Buffer.from('PK\x01\x02\x14\x00', 'latin1'), about, rest, file]));
        offset += 30 + file.length + data.length;
        if (offset > MOST || list.length > 0xfffe) throw new Error('This is too much for one zip');
    }
    const end = Buffer.concat(list);
    const last = Buffer.alloc(18);
    [list.length, list.length].forEach((value, i) => last.writeUInt16LE(value, 4 + i * 2));
    last.writeUInt32LE(end.length, 8);
    last.writeUInt32LE(offset, 12);
    yield Buffer.concat([end, Buffer.from('PK\x05\x06'), last]);
}

module.exports = { zip };
