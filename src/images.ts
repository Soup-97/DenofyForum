/**
 * Recognises images by their content and removes everything that isn't needed to show them:
 * place and time of the photo, camera, owner, comments, embedded thumbnails and videos.
 * The pixels stay untouched. Of the EXIF data only the orientation is written back.
 */
export interface Image { mime: string; ext: string; width: number; height: number; data: Buffer }
class Broken extends Error { constructor() { super("This image is damaged or in an unknown format."); } }

export function readImage(b: Buffer): Image | null {
  if (b.length > 12 && b[0] === 0xff && b[1] === 0xd8) return jpeg(b);
  if (b.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return png(b);
  if (/^GIF8[79]a$/.test(b.toString("latin1", 0, 6))) return gif(b);
  if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return webp(b);
  return null;
}

function orientation(exif: Buffer): number {
  // "Exif\0\0", then a TIFF header and the first directory
  if (exif.toString("latin1", 0, 6) !== "Exif\0\0" || exif.length < 20) return 1;
  const t = exif.subarray(6), le = t.toString("latin1", 0, 2) === "II";
  const u16 = (o: number) => o + 2 > t.length ? 0 : le ? t.readUInt16LE(o) : t.readUInt16BE(o);
  const start = le ? t.readUInt32LE(4) : t.readUInt32BE(4);
  for (let i = 0; i < Math.min(u16(start), 100); i++) {
    const e = start + 2 + i * 12;
    if (u16(e) === 0x0112) { const v = u16(e + 8); return v >= 1 && v <= 8 ? v : 1; }
  }
  return 1;
}

function jpeg(b: Buffer): Image {
  const keep: Buffer[] = [];
  let width = 0, height = 0, turn = 1, i = 2;
  for (;;) {
    while (b[i] === 0xff && b[i + 1] === 0xff) i++;
    const m = b[i + 1];
    if (b[i] === 0xff && m === 0xd9) break;
    if (i + 4 > b.length || b[i] !== 0xff) throw new Broken();
    const len = b.readUInt16BE(i + 2), end = i + 2 + len;
    if (len < 2 || end > b.length) throw new Broken();
    const part = b.subarray(i, end);
    if (m === 0xe1) { const o = orientation(part.subarray(4)); if (o > 1) turn = o; }
    // Keep: JFIF (E0), colour profile (E2, but not the "MPF" index of further pictures), Adobe colours (EE)
    const useful = m === 0xe0 || m === 0xee || (m === 0xe2 && part.toString("latin1", 4, 15) === "ICC_PROFILE");
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) { if (len < 8) throw new Broken(); height = b.readUInt16BE(i + 5); width = b.readUInt16BE(i + 7); }
    if (!(m >= 0xe0 && m <= 0xef) && m !== 0xfe || useful) keep.push(part);
    i = end;
    if (m !== 0xda) continue;
    // Picture data: ends at the next real marker
    let e = i;
    for (;;) {
      e = b.indexOf(0xff, e);
      if (e < 0 || e + 1 >= b.length) { e = b.length; break; } // cut off, browsers still show it
      if (b[e + 1] === 0 || (b[e + 1] >= 0xd0 && b[e + 1] <= 0xd7)) { e += 2; continue; }
      if (b[e + 1] === 0xff) { e++; continue; }
      break;
    }
    keep.push(b.subarray(i, e));
    i = e;
    if (i >= b.length) break;
  }
  if (!width || !height) throw new Broken();
  const exif = Buffer.from("ffe1002245786966000049492a00080000000100120103000100000001000000000000000000", "hex").subarray(0, 36);
  exif[28] = turn;
  if (turn >= 5) [width, height] = [height, width];
  // Anything behind the end marker (other pictures, a short video) is left out.
  return { mime: "image/jpeg", ext: "jpg", width, height, data: Buffer.concat([Buffer.from([0xff, 0xd8]), ...(turn > 1 ? [exif] : []), ...keep, Buffer.from([0xff, 0xd9])]) };
}

function png(b: Buffer): Image {
  const keep = [b.subarray(0, 8)];
  let width = 0, height = 0;
  for (let i = 8; i + 12 <= b.length;) {
    const end = i + 12 + b.readUInt32BE(i), type = b.toString("latin1", i + 4, i + 8);
    if (end > b.length) throw new Broken();
    if (type === "IHDR") { width = b.readUInt32BE(i + 8); height = b.readUInt32BE(i + 12); }
    // Critical chunks start with a capital letter. Of the others only what changes the look, including animation.
    if (/^[A-Z]/.test(type) || ["tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "sBIT", "cICP", "acTL", "fcTL", "fdAT", "pHYs"].includes(type)) keep.push(b.subarray(i, end));
    i = end;
    if (type === "IEND") break;
  }
  if (!width || !height) throw new Broken();
  return { mime: "image/png", ext: "png", width, height, data: Buffer.concat(keep) };
}

function gif(b: Buffer): Image {
  if (b.length < 14) throw new Broken();
  const width = b.readUInt16LE(6), height = b.readUInt16LE(8);
  const table = (flags: number) => flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0;
  let i = 13 + table(b[10]);
  const keep = [b.subarray(0, i)];
  const blocks = (at: number) => { while (at < b.length && b[at]) at += b[at] + 1; return at + 1; };
  while (i < b.length && b[i] !== 0x3b) {
    let end: number, useful = true;
    if (b[i] === 0x21) {
      end = blocks(i + 2);
      useful = b[i + 1] === 0xf9 || (b[i + 1] === 0xff && /^(NETSCAPE2\.0|ANIMEXTS1\.0)$/.test(b.toString("latin1", i + 3, i + 14)));
    } else if (b[i] === 0x2c && i + 10 < b.length) end = blocks(i + 11 + table(b[i + 9]));
    else throw new Broken();
    if (end > b.length) throw new Broken();
    if (useful) keep.push(b.subarray(i, end));
    i = end;
  }
  if (!width || !height) throw new Broken();
  return { mime: "image/gif", ext: "gif", width, height, data: Buffer.concat([...keep, Buffer.from([0x3b])]) };
}

function webp(b: Buffer): Image {
  const keep: Buffer[] = [];
  let width = 0, height = 0;
  for (let i = 12; i + 8 <= b.length;) {
    const type = b.toString("latin1", i, i + 4), size = b.readUInt32LE(i + 4), end = i + 8 + size + (size & 1), d = i + 8;
    if (d + size > b.length) throw new Broken();
    let part = b.subarray(i, Math.min(end, b.length));
    if (type === "VP8X" && size >= 10) {
      width = 1 + b.readUIntLE(d + 4, 3); height = 1 + b.readUIntLE(d + 7, 3);
      part = Buffer.from(part); part[8] &= ~0x0c; // no more EXIF and XMP
    } else if (type === "VP8 " && !width && size >= 10) { width = b.readUInt16LE(d + 6) & 0x3fff; height = b.readUInt16LE(d + 8) & 0x3fff; }
    else if (type === "VP8L" && !width && size >= 5) { const v = b.readUInt32LE(d + 1); width = 1 + (v & 0x3fff); height = 1 + ((v >>> 14) & 0x3fff); }
    if (["VP8X", "VP8 ", "VP8L", "ALPH", "ANIM", "ANMF", "ICCP"].includes(type)) keep.push(part, Buffer.alloc(part.length & 1));
    i = end;
  }
  if (!width || !height) throw new Broken();
  const body = Buffer.concat(keep), head = Buffer.from("RIFF\0\0\0\0WEBP", "latin1");
  head.writeUInt32LE(body.length + 4, 4);
  return { mime: "image/webp", ext: "webp", width, height, data: Buffer.concat([head, body]) };
}
