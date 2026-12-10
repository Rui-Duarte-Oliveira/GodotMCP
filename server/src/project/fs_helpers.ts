import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fail } from "../errors.ts";

/**
 * Runs a delete or rename, waiting out Windows' short locks: a file another program has open
 * (Godot reading it, a virus scanner checking it) cannot be replaced or deleted until it lets go.
 * `recheck` runs before each retry, so a change the developer saved during the wait is not lost.
 */
export async function unlocked(path: string, change: () => void, recheck: () => void = () => {}): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      if (attempt > 1) recheck();
      return change();
    } catch (error) {
      const locked =
        process.platform === "win32" &&
        ["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "");
      if (!locked) throw error;
      if (attempt === 10) fail(`Windows keeps ${path} locked (another program has it open); close it there and retry.`);
      await sleep(attempt * 100);
    }
  }
}

export const SIDECAR = /\.(uid|import)$/;

/** The file itself, or every file below a folder, with their res:// or user:// paths. */
export function filesUnder(path: string, abs: string): Array<{ path: string; abs: string }> {
  if (!statSync(abs).isDirectory()) return [{ path, abs }];
  return readdirSync(abs).flatMap((name) => filesUnder(`${path.replace(/\/$/, "")}/${name}`, join(abs, name)));
}

/** The empty folders at or below `abs`, with their res:// or user:// paths. */
export function emptyDirsUnder(path: string, abs: string): string[] {
  if (!statSync(abs).isDirectory()) return [];
  const names = readdirSync(abs);
  if (!names.length) return [path.replace(/\/$/, "")];
  return names.flatMap((name) => emptyDirsUnder(`${path.replace(/\/$/, "")}/${name}`, join(abs, name)));
}

/** Deletes a folder if it holds nothing but empty folders. */
export function removeEmptyDirs(abs: string): void {
  if (!existsSync(abs) || !statSync(abs).isDirectory()) return;
  for (const entry of readdirSync(abs)) removeEmptyDirs(join(abs, entry));
  if (!readdirSync(abs).length) rmSync(abs, { recursive: true });
}

export function fileHash(abs: string): string | undefined {
  return existsSync(abs) && statSync(abs).isFile() ? hash(readFileSync(abs)) : undefined;
}

/** Hash of a file, or of a folder's contents without .uid/.import files; "missing" when absent. */
export function treeHash(abs: string): string {
  if (!existsSync(abs)) return "missing";
  if (!statSync(abs).isDirectory()) return hash(readFileSync(abs));
  const names = readdirSync(abs)
    .filter((name) => !SIDECAR.test(name))
    .sort();
  return hash(names.map((name) => `${name}:${treeHash(join(abs, name))}`).join("\n"));
}

/** The first `max` items, and a "… N more" item when there are more. */
export function capped(items: string[], max: number): string[] {
  return items.length > max ? [...items.slice(0, max), `… ${items.length - max} more`] : items;
}

export function listed(paths: string[]): string {
  return paths.length > 5 ? `${paths.slice(0, 5).join(", ")} and ${paths.length - 5} more` : paths.join(", ");
}

export function backupName(label: string): string {
  return label.replace("://", "/");
}

export function copyRecursive(src: string, dst: string): void {
  mkdirSync(dirname(dst), { recursive: true });
  if (statSync(src).isDirectory()) {
    mkdirSync(dst, { recursive: true });
    for (const entry of readdirSync(src)) copyRecursive(join(src, entry), join(dst, entry));
  } else {
    copyFileSync(src, dst);
  }
}

export function hash(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}
