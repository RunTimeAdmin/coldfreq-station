// Makes a zip from a folder, with the same bytes each time so two builds can be compared.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';

const DATE = 0x21; // January 1, 1980, the earliest a zip can hold

export function zipFolder(dir) {
  const names = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
    .map((f) => join(f.parentPath, f.name).slice(join(dir, '/').length).replaceAll('\\', '/')).sort();
  const files = [], index = [];
  let at = 0;
  for (const name of names) {
    const data = readFileSync(join(dir, name)), packed = deflateRawSync(data, { level: 9 }), path = Buffer.from(name);
    // Shared by both headers: version, flags, method, time, date, checksum, sizes, name length, extra length.
    const about = Buffer.alloc(26);
    [20, 0x800, 8, 0, DATE].forEach((v, i) => about.writeUInt16LE(v, i * 2));
    [crc32(data), packed.length, data.length].forEach((v, i) => about.writeUInt32LE(v, 10 + i * 4));
    about.writeUInt16LE(path.length, 22);
    const end = Buffer.alloc(14); // comment, disk and attributes, all empty, then where the file starts
    end.writeUInt32LE(at, 10);
    files.push(Buffer.from('PK\x03\x04'), about, path, packed);
    index.push(Buffer.from('PK\x01\x02\x14\x00'), about, end, path);
    at += 30 + path.length + packed.length;
  }
  const list = Buffer.concat(index), tail = Buffer.alloc(18);
  [names.length, names.length].forEach((v, i) => tail.writeUInt16LE(v, 4 + i * 2));
  tail.writeUInt32LE(list.length, 8);
  tail.writeUInt32LE(at, 12);
  return Buffer.concat([...files, list, Buffer.from('PK\x05\x06'), tail]);
}
