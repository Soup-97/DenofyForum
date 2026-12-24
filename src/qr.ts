/** QR codes (ISO 18004): byte mode, error correction M, versions 1 to 20. Drawn here so the secret never leaves the server. */
const ECC = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26];
const BLOCKS = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16];

/** Multiplication in GF(2^8) with the polynomial 0x11d. */
function mul(a: number, b: number): number {
  let r = 0;
  for (let i = 7; i >= 0; i--) r = ((r << 1) ^ ((r >> 7) * 0x11d)) ^ (((b >> i) & 1) * a);
  return r & 255;
}
function ecc(data: number[], n: number): number[] {
  const gen = [...Array(n - 1).fill(0), 1];
  let root = 1;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) gen[j] = mul(gen[j], root) ^ (gen[j + 1] ?? 0);
    root = mul(root, 2);
  }
  const rest: number[] = Array(n).fill(0);
  for (const b of data) {
    const f = b ^ rest.shift()!;
    rest.push(0);
    gen.forEach((g, i) => { rest[i] ^= mul(g, f); });
  }
  return rest;
}
/** Modules available for data in a version, function patterns excluded. */
function capacity(v: number): number {
  let n = (16 * v + 128) * v + 64;
  if (v >= 2) { const a = Math.floor(v / 7) + 2; n -= (25 * a - 10) * a - 55; if (v >= 7) n -= 36; }
  return n;
}
function centres(v: number): number[] {
  if (v === 1) return [];
  const n = Math.floor(v / 7) + 2, size = v * 4 + 17;
  const step = Math.ceil((size - 13) / (n * 2 - 2)) * 2;
  return [6, ...Array.from({ length: n - 1 }, (_, i) => size - 7 - (n - 2 - i) * step)];
}
const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0, (_, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => (x * y) % 2 + (x * y) % 3 === 0,
  (x, y) => ((x * y) % 2 + (x * y) % 3) % 2 === 0, (x, y) => ((x + y) % 2 + (x * y) % 3) % 2 === 0,
];

/** Rows of modules, true = dark. Undefined if the text is too long. */
export function qr(text: string): boolean[][] | undefined {
  const data = [...Buffer.from(text, "utf8")];
  let v = 1;
  const room = (x: number) => Math.floor(capacity(x) / 8) - ECC[x - 1] * BLOCKS[x - 1];
  while (v <= 20 && 4 + (v < 10 ? 8 : 16) + data.length * 8 > room(v) * 8) v++;
  if (v > 20) return undefined;

  const bits: number[] = [];
  const put = (value: number, n: number) => { for (let i = n - 1; i >= 0; i--) bits.push((value >> i) & 1); };
  put(4, 4); put(data.length, v < 10 ? 8 : 16);
  for (const b of data) put(b, 8);
  put(0, Math.min(4, room(v) * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const bytes = Array.from({ length: bits.length / 8 }, (_, i) => parseInt(bits.slice(i * 8, i * 8 + 8).join(""), 2));
  for (let pad = 0xec; bytes.length < room(v); pad ^= 0xec ^ 0x11) bytes.push(pad);

  // Split into blocks and interleave them
  const n = BLOCKS[v - 1], total = Math.floor(capacity(v) / 8), short = n - (total % n), len = Math.floor(total / n) - ECC[v - 1];
  const blocks: { d: number[]; e: number[] }[] = [];
  for (let i = 0, at = 0; i < n; i++) {
    const d = bytes.slice(at, at += len + (i < short ? 0 : 1));
    blocks.push({ d, e: ecc(d, ECC[v - 1]) });
  }
  const stream: number[] = [];
  for (let i = 0; i <= len; i++) for (const b of blocks) if (i < b.d.length) stream.push(b.d[i]);
  for (let i = 0; i < ECC[v - 1]; i++) for (const b of blocks) stream.push(b.e[i]);

  const size = v * 4 + 17;
  const grid = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const fixed = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const set = (x: number, y: number, on: boolean) => { if (grid[y]?.[x] !== undefined) { grid[y][x] = on; fixed[y][x] = true; } };
  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const r = Math.max(Math.abs(dx), Math.abs(dy));
      set(cx + dx, cy + dy, r !== 2 && r !== 4);
    }
  }
  const c = centres(v);
  c.forEach((cx, i) => c.forEach((cy, j) => {
    const last = c.length - 1;
    if ((i === 0 && (j === 0 || j === last)) || (i === last && j === 0)) return;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }));
  const format = (mask: number) => { // error correction M is 00
    let rem = mask;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >> 9) * 0x537);
    const f = ((mask << 10) | rem) ^ 0x5412;
    const bit = (i: number) => ((f >> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
  };
  format(0);
  if (v >= 7) {
    let rem = v;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >> 11) * 0x1f25);
    const info = (v << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const on = ((info >> i) & 1) === 1, a = size - 11 + (i % 3), b = Math.floor(i / 3);
      set(a, b, on); set(b, a, on);
    }
  }
  let i = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let k = 0; k < size; k++) for (const x of [right, right - 1]) {
      const y = ((right + 1) & 2) === 0 ? size - 1 - k : k;
      if (!fixed[y][x] && i < stream.length * 8) { grid[y][x] = ((stream[i >> 3] >> (7 - (i & 7))) & 1) === 1; i++; }
    }
  }

  // Try all masks and keep the one that is easiest to scan
  const flip = (m: number) => { for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!fixed[y][x] && MASKS[m](x, y)) grid[y][x] = !grid[y][x]; };
  let best = 0, least = Infinity;
  for (let m = 0; m < 8; m++) {
    flip(m); format(m);
    const p = penalty(grid);
    if (p < least) { least = p; best = m; }
    flip(m);
  }
  flip(best); format(best);
  return grid;
}

function penalty(g: boolean[][]): number {
  const size = g.length;
  let p = 0, dark = 0;
  for (const rows of [g, g[0].map((_, x) => g.map((r) => r[x]))]) for (const row of rows) {
    const s = row.map((d) => (d ? "1" : "0")).join("");
    for (const run of s.match(/0{5,}|1{5,}/g) ?? []) p += run.length - 2;
    p += 40 * ((s.match(/(?=00001011101|10111010000)/g) ?? []).length);
  }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    if (g[y][x]) dark++;
    if (y && x && g[y][x] === g[y - 1][x] && g[y][x] === g[y][x - 1] && g[y][x] === g[y - 1][x - 1]) p += 3;
  }
  return p + Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
}

/** SVG with its own white background and quiet zone, so it can be scanned in dark mode too. */
export function qrSvg(text: string): string {
  const g = qr(text);
  if (!g) return "";
  const n = g.length + 8;
  const d = g.flatMap((row, y) => row.map((on, x) => (on ? `M${x + 4} ${y + 4}h1v1h-1z` : ""))).join("");
  return `<svg class="qr" viewBox="0 0 ${n} ${n}" role="img" aria-label="QR code for your authenticator app" shape-rendering="crispEdges"><path fill="#fff" d="M0 0h${n}v${n}H0z"/><path fill="#000" d="${d}"/></svg>`;
}
