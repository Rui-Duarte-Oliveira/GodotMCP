import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { brotliDecompressSync, gunzipSync, inflateSync, zstdDecompressSync } from "node:zlib";

/** What a binary scene or resource (.scn, .res) declares in its header: its uid and the files it loads. */
export interface BinaryHeader {
  uid?: bigint;
  /** External resources: the path saved with each, and its uid when it has one. */
  ext: Array<{ path: string; uid?: bigint }>;
}

/** Godot's Compression::Mode order; FastLZ (0) has no decoder in Node. */
const DECODERS = [undefined, inflateSync, zstdDecompressSync, gunzipSync, brotliDecompressSync];
const INVALID = 0xffffffffffffffffn;

/**
 * Reads the header of a binary resource: "RSRC", or "RSCC" when compressed (the editor's default
 * for .scn). Undefined when it is neither or cannot be read. Strings in its properties (an exported
 * file path) are not read; ext resources are what loading it needs.
 */
export function readBinaryHeader(abs: string): BinaryHeader | undefined {
  const fd = openSync(abs, "r");
  try {
    const size = fstatSync(fd).size;
    // The header comes first; most files need only their first few kilobytes.
    for (const length of [Math.min(size, 65536), size]) {
      const bytes = Buffer.alloc(length);
      readSync(fd, bytes, 0, length, 0);
      try {
        return parse(bytes);
      } catch (error) {
        if (!(error instanceof RangeError) || length === size) return undefined;
      }
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    closeSync(fd);
  }
}

/** FileAccessCompressed: mode, block size, total size, each block's compressed size, then the blocks. */
function decompress(bytes: Buffer): Buffer {
  const decode = DECODERS[bytes.readUInt32LE(4)];
  const blockSize = bytes.readUInt32LE(8);
  if (!decode || !blockSize) throw new Error("unsupported compression");
  const count = Math.floor(bytes.readUInt32LE(12) / blockSize) + 1;
  let at = 16 + count * 4;
  const out: Buffer[] = [];
  for (let i = 0; i < count; i++) {
    const size = bytes.readUInt32LE(16 + i * 4);
    // A block cut off by a partial read: what was decoded so far may already hold the header.
    if (at + size > bytes.length) break;
    if (size) out.push(decode(bytes.subarray(at, at + size)));
    at += size;
  }
  return Buffer.concat(out);
}

function parse(bytes: Buffer): BinaryHeader {
  const magic = bytes.toString("latin1", 0, 4);
  if (magic !== "RSRC" && magic !== "RSCC") throw new Error("not a binary resource");
  // A compressed file has no RSRC magic inside.
  const data = magic === "RSCC" ? decompress(bytes) : bytes.subarray(4);
  const big = data.readUInt32LE(0) !== 0;
  let at = 4;
  const u32 = () => {
    const v = big ? data.readUInt32BE(at) : data.readUInt32LE(at);
    at += 4;
    return v;
  };
  const u64 = () => {
    const v = big ? data.readBigUInt64BE(at) : data.readBigUInt64LE(at);
    at += 8;
    return v;
  };
  // Length (with the trailing NUL), then UTF-8.
  const str = () => {
    const length = u32();
    if (at + length > data.length) throw new RangeError("past the end");
    const text = data.toString("utf8", at, at + Math.max(0, length - 1));
    at += length;
    return text;
  };
  u32(); // real_t is double
  if (u32() < 4) throw new Error("Godot 3 resource");
  u32(); // minor version
  u32(); // format version
  str(); // type
  u64(); // import metadata offset
  const flags = u32();
  const uid = u64();
  // Flags: 1 named scene ids, 2 uids, 4 real_t is double, 8 script class.
  if (flags & 8) str(); // script class
  at += 11 * 4; // reserved
  const strings = u32();
  for (let i = 0; i < strings; i++) str();
  const ext: BinaryHeader["ext"] = [];
  const count = u32();
  for (let i = 0; i < count; i++) {
    str(); // type
    const path = str();
    const id = flags & 2 ? u64() : INVALID;
    ext.push({ path, ...(valid(id) ? { uid: id } : {}) });
  }
  return { ...(flags & 2 && valid(uid) ? { uid } : {}), ext };
}

function valid(id: bigint): boolean {
  return id !== INVALID && id < 1n << 63n;
}
