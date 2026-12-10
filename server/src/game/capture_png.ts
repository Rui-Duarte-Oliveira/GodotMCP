import { crc32, deflateSync, inflateSync } from "node:zlib";

/** 8-bit RGBA pixels, row-major. */
export interface Rgba {
  width: number;
  height: number;
  pixels: Uint8Array;
}

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function encodePng(image: Rgba): Buffer {
  const { width, height, pixels } = image;
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    raw.set(pixels.subarray(y * width * 4, (y + 1) * width * 4), y * stride + 1);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Decodes 8-bit, non-interlaced grayscale/RGB/GA/RGBA PNGs (what Godot writes). */
export function decodePng(bytes: Buffer): Rgba {
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(SIGNATURE)) throw new Error("not a PNG file");
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = -1;
  const idat: Buffer[] = [];
  while (offset + 8 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString("latin1", offset + 4, offset + 8);
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9]!;
      if (data[8] !== 8 || data[12] !== 0) throw new Error("only 8-bit non-interlaced PNGs are supported");
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    offset += 12 + length;
  }
  const channels = ({ 0: 1, 2: 3, 4: 2, 6: 4 } as Record<number, number>)[colorType];
  if (!channels || width < 1 || height < 1) throw new Error("unsupported PNG color type");
  const rowBytes = width * channels;
  const inflated = inflateSync(Buffer.concat(idat));
  const lines = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y++) {
    const filter = inflated[y * (rowBytes + 1)]!;
    const src = y * (rowBytes + 1) + 1;
    const dst = y * rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const raw = inflated[src + x]!;
      const left = x >= channels ? lines[dst + x - channels]! : 0;
      const up = y > 0 ? lines[dst + x - rowBytes]! : 0;
      const upLeft = y > 0 && x >= channels ? lines[dst + x - rowBytes - channels]! : 0;
      let value = raw;
      if (filter === 1) value = raw + left;
      else if (filter === 2) value = raw + up;
      else if (filter === 3) value = raw + ((left + up) >> 1);
      else if (filter === 4) value = raw + paeth(left, up, upLeft);
      lines[dst + x] = value & 0xff;
    }
  }
  const pixels = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const s = i * channels;
    const t = i * 4;
    if (channels >= 3) {
      pixels[t] = lines[s]!;
      pixels[t + 1] = lines[s + 1]!;
      pixels[t + 2] = lines[s + 2]!;
      pixels[t + 3] = channels === 4 ? lines[s + 3]! : 255;
    } else {
      pixels[t] = pixels[t + 1] = pixels[t + 2] = lines[s]!;
      pixels[t + 3] = channels === 2 ? lines[s + 1]! : 255;
    }
  }
  return { width, height, pixels };
}

export interface Diff {
  changed: number;
  total: number;
  /** Bounding box [x, y, w, h] of changed pixels, or null. */
  box: [number, number, number, number] | null;
  /** The actual image dimmed to gray, with changed pixels in red. */
  image: Rgba;
}

/** Pixels whose largest channel difference exceeds `tolerance` (0–255) count as changed. */
export function diffImages(base: Rgba, actual: Rgba, tolerance: number): Diff {
  const { width, height } = actual;
  const out = new Uint8Array(width * height * 4);
  let changed = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    const a = actual.pixels;
    const b = base.pixels;
    const delta = Math.max(
      Math.abs(a[o]! - b[o]!),
      Math.abs(a[o + 1]! - b[o + 1]!),
      Math.abs(a[o + 2]! - b[o + 2]!),
      Math.abs(a[o + 3]! - b[o + 3]!),
    );
    if (delta > tolerance) {
      changed++;
      const x = i % width;
      const y = (i - x) / width;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      out.set([255, 0, 0, 255], o);
    } else {
      const gray = Math.round((a[o]! * 0.3 + a[o + 1]! * 0.59 + a[o + 2]! * 0.11) * 0.35);
      out.set([gray, gray, gray, 255], o);
    }
  }
  const box: Diff["box"] = maxX < 0 ? null : [minX, minY, maxX - minX + 1, maxY - minY + 1];
  return { changed, total: width * height, box, image: { width, height, pixels: out } };
}

/** Downscales so the longest edge is at most `maxEdge`, keeping any red (changed) pixel visible. */
export function fitImage(image: Rgba, maxEdge: number): Rgba {
  const longest = Math.max(image.width, image.height);
  if (longest <= maxEdge) return image;
  const scale = longest / maxEdge;
  const width = Math.max(1, Math.round(image.width / scale));
  const height = Math.max(1, Math.round(image.height / scale));
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor(x * scale);
      const y0 = Math.floor(y * scale);
      const x1 = Math.min(image.width, Math.floor((x + 1) * scale));
      const y1 = Math.min(image.height, Math.floor((y + 1) * scale));
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      let red = false;
      for (let sy = y0; sy < Math.max(y1, y0 + 1); sy++) {
        for (let sx = x0; sx < Math.max(x1, x0 + 1); sx++) {
          const o = (sy * image.width + sx) * 4;
          const p = image.pixels;
          if (p[o] === 255 && p[o + 1] === 0 && p[o + 2] === 0) red = true;
          r += p[o]!;
          g += p[o + 1]!;
          b += p[o + 2]!;
          n++;
        }
      }
      const t = (y * width + x) * 4;
      if (red) pixels.set([255, 0, 0, 255], t);
      else pixels.set([r / n, g / n, b / n, 255], t);
    }
  }
  return { width, height, pixels };
}

/** Width and height from a PNG header without decoding it. */
function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

function paeth(left: number, up: number, upLeft: number): number {
  const p = left + up - upLeft;
  const pa = Math.abs(p - left);
  const pb = Math.abs(p - up);
  const pc = Math.abs(p - upLeft);
  if (pa <= pb && pa <= pc) return left;
  return pb <= pc ? up : upLeft;
}
