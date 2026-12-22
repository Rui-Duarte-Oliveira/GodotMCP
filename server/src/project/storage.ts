import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Ctx } from "../context.ts";
import { fail } from "../errors.ts";
import { capped } from "./fs_helpers.ts";
import { VERSION } from "../version.ts";

export const DAY = 86400000;
/** Backups are kept this many days after their session last wrote. */
export const BACKUP_DAYS = 30;
/** The same for backups another version of the server made. */
export const OLD_BACKUP_DAYS = 15;
/** The newest sessions stay whatever their age, so a long break or a wrong clock never costs them all. */
const KEPT_SESSIONS = 10;
/** Written into each session's backup; versions before it was added left none. */
export const VERSION_FILE = "version";

const MARKER = ".generated.json";
const GROUP = /^capture-(\d+)-[A-Za-z0-9]{6}$/;

function storageRoot(ctx: Ctx): string {
  const root = ctx.project.mcpDir;
  for (const path of [dirname(root), root, ...["out", "backup", "expired"].map((name) => join(root, name))]) {
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink())
      fail(`Replace the link ${ctx.project.res(path)} with a real folder before managing stored files.`);
  }
  return root;
}

/** One private folder per capture, including all frames or tiles. No marker while writing. */
export function capturePath(ctx: Ctx, stem: string, ext: string): string {
  const out = join(ctx.project.mcpDir, "out");
  mkdirSync(out, { recursive: true });
  ctx.stored = true;
  const dir = mkdtempSync(join(out, `capture-${process.pid}-`));
  return join(dir, stem.replace(/[^\w.-]/g, "_").slice(0, 100) + ext);
}

function stamp(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat?.isFile()) return;
  return { size: stat.size, mtime: stat.mtimeMs, ino: stat.ino };
}

/** Record only completed files, so an interrupted capture or later replacement is protected. */
export function finishCapture(path: string, files: string[] = [path]): void {
  const dir = dirname(path);
  const records = files.map((file) => {
    const name = basename(file);
    const stat = stamp(join(dir, name));
    if (!stat) fail(`Capture did not produce ${name}; check the Godot output.`);
    return { name, ...stat };
  });
  writeFileSync(join(dir, MARKER), JSON.stringify(records), { flag: "wx" });
}

function active(pid: number): boolean {
  if (pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

type Stamp = NonNullable<ReturnType<typeof stamp>>;

function matches(file: Stamp | undefined, recorded: Stamp) {
  return file && file.size === recorded.size && file.mtime === recorded.mtime && file.ino === recorded.ino;
}

/** Files to remove together. The marker of a capture folder goes last, then the folder. */
interface Group {
  paths: Map<string, Stamp>;
  bytes: number;
  time: number;
  dir?: string;
  marker?: string;
  metadata?: Stamp;
}

const TIME = "(?:[01]\\d|2[0-3])[0-5]\\d[0-5]\\d";
/**
 * Output with no marker: what versions up to 3.2.1 wrote straight into out/, and the full output of
 * long headless runs. Strict, because people keep files of their own there.
 */
const UNMARKED = [
  new RegExp(`^(?:shot|capture|failed|step|step-.+|diff-[\\w.-]+)-${TIME}-\\d+\\.(?:png|jpg)$`),
  new RegExp(`^(?:tiles-${TIME}-\\d+_(?:r\\d+c\\d+|overview)|frames-${TIME}-\\d+_(?:\\d+|sheet))\\.png$`),
  new RegExp(`^(?:record|movie)-${TIME}-\\d+\\.avi$`),
  /^editor-(?:2d|3d|window)-\d{4,}\.png$/,
  /^preview-\d{6,}\.png$/,
  /^exec-[0-9a-f]{8}\.log$/,
];

function completed(dir: string): Group | undefined {
  const marker = join(dir, MARKER);
  const metadata = stamp(marker);
  if (!metadata) return;
  const records = JSON.parse(readFileSync(marker, "utf8"));
  if (!Array.isArray(records) || !records.length) return;
  const paths = new Map<string, Stamp>();
  let bytes = 0;
  let time = 0;
  for (const record of records) {
    if (!/^[\w.-]+\.(png|jpg|avi|wav)$/.test(record.name)) return;
    const path = join(dir, record.name);
    const file = stamp(path);
    // A previous cleanup may have stopped on a locked file midway through this group.
    if (!file && !lstatSync(path, { throwIfNoEntry: false })) continue;
    if (!file || paths.has(path) || !matches(file, record)) return;
    paths.set(path, file);
    bytes += file.size;
    time = Math.max(time, file.mtime);
  }
  return { dir, paths, marker, metadata, bytes, time };
}

type Usage = { files: number; bytes: number };

/** Count regular files only. Links and junctions are never traversed. */
export function usage(ctx: Ctx) {
  const root = storageRoot(ctx);
  const categories: Record<string, Usage> = {};
  let skipped = 0;
  function visit(path: string, category: string) {
    try {
      const stat = lstatSync(path);
      if (stat.isDirectory()) {
        for (const name of readdirSync(path)) visit(join(path, name), category);
      } else if (stat.isFile()) {
        const group = (categories[category] ??= { files: 0, bytes: 0 });
        group.files++;
        group.bytes += stat.size;
      } else skipped++;
    } catch {
      skipped++;
    }
  }
  if (lstatSync(root, { throwIfNoEntry: false })) {
    for (const name of readdirSync(root)) {
      const category = name.startsWith("addon-")
        ? "addons"
        : name.startsWith("exec.log")
          ? "exec"
          : name.endsWith(".log")
            ? "logs"
            : ["out", "backup", "tmp"].includes(name)
              ? name
              : "other";
      visit(join(root, name), category);
    }
  }
  return { categories, bytes: Object.values(categories).reduce((n, c) => n + c.bytes, 0), skipped };
}

/** The time a session began, from its id (UTC), or undefined for a folder that is not a session's. */
export function sessionTime(id: string): number | undefined {
  const m = /^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)-[0-9a-f]{4}$/.exec(id);
  const time = m ? Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`) : NaN;
  return Number.isNaN(time) ? undefined : time;
}

interface Backup {
  id: string;
  dir: string;
  /** When the session last backed up or recorded a file. */
  time: number;
  days: number;
}

function readBackup(root: string, id: string): Backup | undefined {
  const began = sessionTime(id);
  const dir = join(root, id);
  const folder = lstatSync(dir, { throwIfNoEntry: false });
  if (began === undefined || !folder?.isDirectory()) return;
  const manifest = stamp(join(dir, "manifest.json"));
  const version = stamp(join(dir, VERSION_FILE)) ? readFileSync(join(dir, VERSION_FILE), "utf8").trim() : "";
  return {
    id,
    dir,
    time: Math.max(began, manifest?.mtime ?? folder.mtimeMs),
    days: version === VERSION ? BACKUP_DAYS : OLD_BACKUP_DAYS,
  };
}

/** Session backups past their time, but none of this process's own: its agent may still revert them. */
export function expiredBackups(ctx: Ctx): { expired: Backup[]; skipped: number } {
  const root = join(storageRoot(ctx), "backup");
  const backups: Backup[] = [];
  let skipped = 0;
  for (const id of namesIn(root)) {
    if (ctx.session.history.includes(id)) continue;
    try {
      const backup = readBackup(root, id);
      if (backup) backups.push(backup);
    } catch {
      skipped++;
    }
  }
  backups.sort((a, b) => a.time - b.time);
  const expired = backups.slice(0, -KEPT_SESSIONS).filter((b) => b.time < Date.now() - b.days * DAY);
  return { expired, skipped };
}

/** What a folder holds; nothing when it is missing or not a folder. */
function namesIn(dir: string): string[] {
  return lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() ? readdirSync(dir) : [];
}

function sizeOf(dir: string): number {
  let bytes = 0;
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true }))
    if (entry.isFile()) bytes += lstatSync(join(entry.parentPath, entry.name)).size;
  return bytes;
}

/**
 * Takes a backup away whole: once renamed, nothing finds it. A half-deleted one would make revert
 * delete files it can no longer bring back. False when it was used since it was listed.
 */
function removeBackup(root: string, backup: Backup): boolean {
  if (readBackup(join(root, "backup"), backup.id)?.time !== backup.time) return false;
  const expired = join(root, "expired");
  mkdirSync(expired, { recursive: true });
  renameSync(backup.dir, join(expired, backup.id));
  rmSync(expired, { recursive: true, force: true });
  return true;
}

/** The captures cleanup may remove, oldest first, and how many it must leave alone. */
export function removableCaptures(ctx: Ctx): { groups: Group[]; skipped: number } {
  const out = join(storageRoot(ctx), "out");
  const groups: Group[] = [];
  let skipped = 0;
  for (const name of namesIn(out)) {
    const path = join(out, name);
    if (UNMARKED.some((pattern) => pattern.test(name))) {
      const file = stamp(path);
      if (file) groups.push({ paths: new Map([[path, file]]), bytes: file.size, time: file.mtime });
      continue;
    }
    const match = GROUP.exec(name);
    if (!match || active(Number(match[1]))) continue;
    try {
      if (!lstatSync(path).isDirectory()) continue;
      // A failed capture leaves an empty folder.
      if (!readdirSync(path).length) continue;
      const group = completed(path);
      if (group) groups.push(group);
      else skipped++;
    } catch {
      skipped++;
    }
  }
  return { groups: groups.sort((a, b) => a.time - b.time), skipped };
}

function removeEmptyCaptures(out: string): void {
  for (const name of namesIn(out)) {
    const pid = GROUP.exec(name)?.[1];
    // In our own, a capture may be about to write.
    if (!pid || Number(pid) === process.pid || active(Number(pid))) continue;
    try {
      rmdirSync(join(out, name));
    } catch {
      // Not empty, or another server removed it first.
    }
  }
}

/**
 * Removes captures older than `days`, then the oldest until the rest fit `max_mb` (never one from
 * the last day, which an agent may still be reading, unless `days` is less), and expired session
 * backups. Without `apply` it only counts. The automatic run uses the same rules and defaults.
 */
export function cleanup(
  ctx: Ctx,
  { days = 7, max_mb = 256, apply = false }: { days?: number; max_mb?: number; apply?: boolean },
) {
  const root = storageRoot(ctx);
  const captures = removableCaptures(ctx);
  let skipped = captures.skipped;
  const size = (group: Group) => group.bytes + (group.metadata?.size ?? 0);
  const cutoff = Date.now() - days * DAY;
  const recent = Date.now() - Math.min(days, 1) * DAY;
  const limit = max_mb * 1024 * 1024;
  // Files we may not remove do not count, or a large one would cost every recent capture.
  let remaining = captures.groups.reduce((n, group) => n + size(group), 0);
  const stored = usage(ctx).categories.out?.bytes ?? 0;
  let files = 0,
    bytes = 0;
  for (const group of captures.groups) {
    if (group.time > cutoff && (remaining <= limit || group.time > recent)) break;
    // Also when it cannot be removed: newer captures must not go in its place.
    remaining -= size(group);
    if (!apply) {
      files += group.paths.size;
      bytes += size(group);
      continue;
    }
    try {
      if (group.dir && !lstatSync(group.dir).isDirectory()) throw new Error("Capture changed during cleanup.");
      if (group.marker && !matches(stamp(group.marker), group.metadata!)) {
        skipped++;
        continue;
      }
      for (const [path, file] of group.paths) {
        if (!matches(stamp(path), file)) throw new Error("Capture changed during cleanup.");
        unlinkSync(path);
        files++;
        bytes += file.size;
      }
      if (group.marker) {
        unlinkSync(group.marker);
        bytes += group.metadata!.size;
      }
      if (group.dir && !readdirSync(group.dir).length) rmdirSync(group.dir);
    } catch {
      skipped++;
    }
  }
  if (apply) removeEmptyCaptures(join(root, "out"));

  let backups = 0,
    backup_bytes = 0;
  const deleted: string[] = [];
  if (apply) {
    try {
      // What an earlier run could not finish.
      rmSync(join(root, "expired"), { recursive: true, force: true });
    } catch {
      skipped++;
    }
  }
  const old = expiredBackups(ctx);
  skipped += old.skipped;
  for (const backup of old.expired) {
    try {
      const held = sizeOf(backup.dir);
      const deletions = lstatSync(join(backup.dir, "deleted"), { throwIfNoEntry: false });
      if (apply && !removeBackup(root, backup)) {
        skipped++;
        continue;
      }
      backups++;
      backup_bytes += held;
      if (deletions) deleted.push(backup.id);
    } catch {
      skipped++;
    }
  }
  return {
    applied: apply,
    files,
    bytes,
    backups,
    backup_bytes,
    ...(deleted.length ? { backups_of_deleted_files: capped(deleted, 20) } : {}),
    skipped,
    excess_bytes: Math.max(0, Math.ceil(stored - bytes - limit)),
  };
}
