// A small QR code maker for links. Text goes in as bytes at error level M, in sizes 1 to 6, which holds up to 106 bytes.
const BLOCKS = [null, [1, 16, 10], [1, 28, 16], [1, 44, 26], [2, 32, 18], [2, 43, 24], [4, 27, 16]]; // size -> blocks, data bytes and check bytes in each
export const QR_MAX = 106;

const EXP = [], LOG = [];
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x = x & 128 ? (x << 1) ^ 0x11d : x << 1; }
const times = (a, b) => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0);

// Reed-Solomon check bytes.
function checks(data, count) {
  let poly = [1];
  for (let i = 0; i < count; i++) poly = [...poly, 0].map((v, j) => v ^ times(poly[j - 1] ?? 0, EXP[i]));
  const rest = [...data, ...Array(count).fill(0)];
  for (let i = 0; i < data.length; i++) { const lead = rest[i]; poly.forEach((v, j) => { rest[i + j] ^= times(v, lead); }); }
  return rest.slice(data.length);
}

function codewords(text, version) {
  const [blocks, size, count] = BLOCKS[version];
  const bits = [4, 4, text.length, 8, ...[...text].flatMap((b) => [b, 8])];
  let all = '';
  for (let i = 0; i < bits.length; i += 2) all += bits[i].toString(2).padStart(bits[i + 1], '0');
  all += '0000'; // the end mark, which always fits
  const data = all.padEnd(Math.ceil(all.length / 8) * 8, '0').match(/.{8}/g).map((b) => parseInt(b, 2));
  for (let i = 0; data.length < blocks * size; i++) data.push(i % 2 ? 0x11 : 0xec);
  const parts = Array.from({ length: blocks }, (_, i) => data.slice(i * size, (i + 1) * size));
  const ends = parts.map((p) => checks(p, count));
  const weave = (rows, n) => Array.from({ length: n }, (_, i) => rows.map((r) => r[i])).flat();
  return [...weave(parts, size), ...weave(ends, count)];
}

const MASKS = [
  (r, c) => (r + c) % 2, (r) => r % 2, (r, c) => c % 3, (r, c) => (r + c) % 3,
  (r, c) => ((r >> 1) + Math.floor(c / 3)) % 2, (r, c) => ((r * c) % 2) + ((r * c) % 3),
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2,
];

function draw(words, version, mask) {
  const size = version * 4 + 17;
  const grid = Array.from({ length: size }, () => Array(size).fill(null));
  const set = (r, c, on) => { if (r >= 0 && c >= 0 && r < size && c < size) grid[r][c] = Boolean(on); };
  const square = (r, c, reach, dark) => { for (let y = -reach; y <= reach; y++) for (let x = -reach; x <= reach; x++) set(r + y, c + x, dark(Math.max(Math.abs(x), Math.abs(y)))); };
  for (const [r, c] of [[3, 3], [3, size - 4], [size - 4, 3]]) square(r, c, 4, (d) => d < 2 || d === 3);
  if (version > 1) square(size - 7, size - 7, 2, (d) => d !== 1);
  for (let i = 8; i < size - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  // The format: level M is 00, then the mask, then check bits.
  let rest = mask << 10;
  for (let i = 12; i >= 10; i--) if (rest >> i & 1) rest ^= 0x537 << (i - 10);
  const format = (mask << 10 | rest) ^ 0x5412;
  for (let i = 0; i < 15; i++) {
    const on = format >> i & 1;
    set(i < 6 ? i : i < 8 ? i + 1 : size - 15 + i, 8, on);
    set(8, i < 8 ? size - 1 - i : i < 9 ? 7 : 14 - i, on);
  }
  set(size - 8, 8, true);
  // The bytes go up and down in columns of two, from the right.
  let at = 0;
  for (let right = size - 1, up = true; right > 0; right -= 2, up = !up) {
    if (right === 6) right--;
    for (let i = 0; i < size; i++) {
      const r = up ? size - 1 - i : i;
      for (const c of [right, right - 1]) {
        if (grid[r][c] !== null) continue;
        const bit = words[at >> 3] >> (7 - (at & 7)) & 1;
        at++;
        grid[r][c] = Boolean(bit) !== (MASKS[mask](r, c) === 0);
      }
    }
  }
  return grid;
}

// Long runs, solid blocks and shapes like the corner squares are hard on scanners, so the mask with the least of them wins.
function cost(grid) {
  const size = grid.length;
  let total = 0, dark = 0;
  for (const lines of [grid, grid.map((_, c) => grid.map((row) => row[c]))]) {
    for (const line of lines) {
      const s = line.map(Number).join('');
      for (const run of s.match(/0{5,}|1{5,}/g) ?? []) total += run.length - 2;
      total += 40 * (s.match(/(?=10111010000|00001011101)/g) ?? []).length;
    }
  }
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) {
    dark += grid[r][c];
    if (r && c && grid[r][c] === grid[r - 1][c] && grid[r][c] === grid[r][c - 1] && grid[r][c] === grid[r - 1][c - 1]) total += 3;
  }
  return total + 10 * Math.floor(Math.abs(dark / size / size - 0.5) * 20);
}

// Rows of true (dark) and false, or null if the text is too long. Leave 4 light squares around it when you show it.
export function qrCode(text) {
  const data = new TextEncoder().encode(text);
  const version = BLOCKS.findIndex((b) => b && b[0] * b[1] - 2 >= data.length);
  if (version < 0) return null;
  const words = codewords(data, version);
  return MASKS.map((_, mask) => draw(words, version, mask)).reduce((best, grid) => (cost(grid) < cost(best) ? grid : best));
}
