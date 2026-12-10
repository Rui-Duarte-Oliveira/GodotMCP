/**
 * The single-file program's embedded files (addon, Godot manual, koffi's native module) as one
 * gzipped blob: a 4-byte length, a JSON index of [path, size] pairs, then the bytes. Our own tiny
 * format, so no archive library ships.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

export interface PayloadFile {
  /** Relative path with `/` separators. */
  path: string;
  data: Uint8Array;
}

/** Written last into an unpacked folder: the folder is whole. */
export const COMPLETE = ".complete";

export function packPayload(files: PayloadFile[]): Buffer {
  const index = Buffer.from(JSON.stringify(files.map((f) => [f.path, f.data.length])));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(index.length);
  return gzipSync(Buffer.concat([head, index, ...files.map((f) => f.data)]), { level: 9 });
}

export function unpackPayload(payload: Uint8Array): PayloadFile[] {
  const raw = gunzipSync(payload);
  const size = raw.readUInt32LE(0);
  const index = JSON.parse(raw.subarray(4, 4 + size).toString("utf8")) as Array<[string, number]>;
  let at = 4 + size;
  return index.map(([path, length]) => {
    const data = raw.subarray(at, at + length);
    at += length;
    return { path, data };
  });
}

/**
 * Writes the payload's files into `target` unless an earlier run did. They go into a temp folder
 * next to it, `.complete` last, then one rename, so nobody sees a partial copy. When another
 * process wins the rename, its copy is used.
 */
export function extractPayload(payload: Uint8Array, target: string): void {
  if (existsSync(join(target, COMPLETE))) return;
  const temp = `${target}.${process.pid}-${randomBytes(4).toString("hex")}.tmp`;
  try {
    for (const file of unpackPayload(payload)) {
      const out = join(temp, ...file.path.split("/"));
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, file.data);
    }
    writeFileSync(join(temp, COMPLETE), "");
    // A folder without the marker is not a whole copy, so nobody uses it.
    if (existsSync(target) && !existsSync(join(target, COMPLETE))) removeWhole(target);
    renameWithRetry(temp, target);
  } catch (error) {
    rmSync(temp, { recursive: true, force: true });
    if (!existsSync(join(target, COMPLETE))) throw error;
  }
}

/**
 * Deletes a folder whole or not at all: it is first moved aside, which Windows refuses while a
 * file in it is open or loaded, so a copy in use is never left half deleted. A `.trash` folder
 * that could not be deleted yet is removed by a later cleanup.
 */
export function removeWhole(path: string): void {
  const trash = path.endsWith(".trash") ? path : `${path}.${process.pid}-${randomBytes(4).toString("hex")}.trash`;
  if (trash !== path) renameSync(path, trash);
  try {
    rmSync(trash, { recursive: true, force: true });
  } catch {
    // Left for a later cleanup.
  }
}

/** On Windows, antivirus briefly holds files that were just written, and the rename fails. */
function renameWithRetry(from: string, to: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      const locked =
        process.platform === "win32" &&
        ["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "");
      if (attempt >= 20 || existsSync(join(to, COMPLETE)) || !locked) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}
