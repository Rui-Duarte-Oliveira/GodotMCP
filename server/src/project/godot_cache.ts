import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { readBinaryHeader } from "./binary.ts";
import { outline } from "./gdscript.ts";
import type { Project } from "./paths.ts";
import { declaredUid, escapeRe, isBinary, uidNumber, uidText } from "./refs.ts";

/** Godot keys the import cache by the source res:// path, independent of the destination extension. */
export function importCacheName(path: string): string {
  const id = createHash("md5").update(path).digest("hex");
  return `${basename(path)}-${id}.md5`;
}

/**
 * Brings Godot's caches in line with files that were written, moved or restored while no editor
 * runs. Games and headless runs find a uid:// in uid_cache.bin and a class_name in
 * global_script_class_cache.cfg, which only an editor scan writes, so without this they would look
 * for a moved script at its old path. A project that was never imported has no caches to correct.
 */
export function updateGodotCaches(project: Project, paths: string[]): void {
  const files = [...new Set(paths.map((path) => path.replace(/\.(uid|import)$/, "")))].filter((path) => {
    const abs = path.startsWith("res://") ? project.abs(path) : "";
    return abs && existsSync(abs) && statSync(abs).isFile();
  });
  updateUids(project, files);
  updateClasses(
    project,
    files.filter((path) => /\.gd$/i.test(path)),
  );
}

function updateUids(project: Project, files: string[]): void {
  const cacheFile = join(project.root, ".godot", "uid_cache.bin");
  const cached = existsSync(cacheFile) ? parseUidCache(readFileSync(cacheFile)) : undefined;
  if (!cached) return;
  let changed = false;
  for (const path of files) {
    const uid = uidOf(project, path);
    if (!uid) continue;
    const id = uidNumber(uid);
    const known = cached.get(id);
    // A path that still exists keeps the uid: the other file is a copy with a duplicate one.
    if (known === path || (known && existsSync(project.abs(known)))) continue;
    cached.set(id, path);
    changed = true;
  }
  if (changed) writeFileSync(cacheFile, formatUidCache(cached));
}

function uidOf(project: Project, path: string): string | undefined {
  const text = (file: string) => (existsSync(project.abs(file)) ? readFileSync(project.abs(file), "utf8") : undefined);
  const sidecar = text(`${path}.uid`)?.trim();
  if (sidecar?.startsWith("uid://")) return sidecar;
  const imported = text(`${path}.import`);
  if (imported !== undefined) return declaredUid(`${path}.import`, imported);
  if (/\.(tscn|tres)$/.test(path)) return declaredUid(path, text(path)!);
  const uid = isBinary(path) ? readBinaryHeader(project.abs(path))?.uid : undefined;
  return uid === undefined ? undefined : uidText(uid);
}

/** uid_cache.bin: a count, then per entry the id (64 bits), the path's length in bytes and the path. */
export function parseUidCache(data: Buffer): Map<bigint, string> | undefined {
  const out = new Map<bigint, string>();
  if (data.length < 4) return undefined;
  let at = 4;
  for (let left = data.readUInt32LE(0); left > 0; left--) {
    if (at + 12 > data.length) return undefined;
    const id = data.readBigUInt64LE(at);
    const end = at + 12 + data.readUInt32LE(at + 8);
    if (end > data.length) return undefined;
    out.set(id, data.toString("utf8", at + 12, end));
    at = end;
  }
  return out;
}

export function formatUidCache(entries: Map<bigint, string>): Buffer {
  const count = Buffer.alloc(4);
  count.writeUInt32LE(entries.size);
  const parts = [count];
  for (const [id, path] of entries) {
    const text = Buffer.from(path);
    const head = Buffer.alloc(12);
    head.writeBigUInt64LE(id);
    head.writeUInt32LE(text.length, 8);
    parts.push(head, text);
  }
  return Buffer.concat(parts);
}

function updateClasses(project: Project, scripts: string[]): void {
  const cacheFile = join(project.root, ".godot", "global_script_class_cache.cfg");
  if (!scripts.length || !existsSync(cacheFile)) return;
  const before = readFileSync(cacheFile, "utf8");
  let text = before;
  for (const path of scripts) {
    const name = outline(readFileSync(project.abs(path), "utf8")).class_name;
    if (!name) continue;
    text = text.replace(
      new RegExp(`("class": &"${escapeRe(name)}",[^}]*?"path": ")([^"]*)`),
      (whole, head: string, known: string) => (existsSync(project.abs(known)) ? whole : head + path),
    );
  }
  if (text !== before) writeFileSync(cacheFile, text);
}
