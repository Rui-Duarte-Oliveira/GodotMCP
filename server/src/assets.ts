/**
 * Where the server finds the files it ships besides its code: the addon, the Godot manual and (in
 * the single-file program) koffi's native module. From source that is the repository. The program
 * carries them as one embedded asset and unpacks it on first use into the per-user cache.
 */
import { existsSync, readdirSync, statSync, utimesSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { getRawAsset, isSea } from "node:sea";
import { cacheHome } from "./config.ts";
import { fail } from "./errors.ts";
import { COMPLETE, extractPayload, removeWhole } from "./payload.ts";
import { VERSION } from "./version.ts";

/** SHA-256 of the embedded payload, set by scripts/build-binary.mjs; only the program has it. */
declare const __PAYLOAD_HASH__: string;

/**
 * An unpacked copy whose folder time is older than this belongs to no running server: each server
 * touches its own copy whenever it reads from it.
 */
const UNUSED_MS = 24 * 60 * 60 * 1000;

let unpacked: string | undefined;

/** Folder holding addons/godot_mcp/ and docs-data/ (and koffi/ in the program). */
export function payloadRoot(): string {
  if (!isSea()) return resolve(import.meta.dirname, "..", "..");
  const apps = join(cacheHome(), "godot-mcp", "app");
  const target = join(apps, `${VERSION}-${__PAYLOAD_HASH__.slice(0, 8)}`);
  try {
    const now = new Date();
    utimesSync(target, now, now);
  } catch {
    // Not unpacked yet.
  }
  // Checked on every call: another server may have removed this copy after a day without use.
  if (unpacked && existsSync(join(unpacked, COMPLETE))) return unpacked;
  try {
    extractPayload(Buffer.from(getRawAsset("payload") as ArrayBuffer), target);
  } catch (error) {
    // Node's message ends with the failing temp path, which only repeats the folder named here.
    const reason = (error as Error).message.replace(/,\s*\w+\s+'.*$/s, "");
    fail(
      `Could not unpack godot-mcp's files into ${target} (${reason}); free disk space or ${process.platform === "darwin" ? "make that folder writable" : "point XDG_CACHE_HOME (LOCALAPPDATA on Windows) at a writable folder"}.`,
    );
  }
  removeUnused(apps, basename(target));
  unpacked = target;
  return target;
}

/** Removes other versions' copies, and leftovers of interrupted unpacks, that nothing has touched for a day. */
function removeUnused(apps: string, keep: string): void {
  for (const name of readdirSync(apps)) {
    if (name === keep) continue;
    try {
      // Recent: a running server reads from it, or another server is unpacking it right now.
      if (Date.now() - statSync(join(apps, name)).mtimeMs < UNUSED_MS) continue;
      removeWhole(join(apps, name));
    } catch {
      // In use after all (Windows refuses to move it), or another server removed it first.
    }
  }
}

/** koffi's native module, which the program's bundle loads here instead of from node_modules. */
export function loadKoffiNative(): unknown {
  try {
    const module = { exports: {} };
    process.dlopen(module, join(payloadRoot(), "koffi", "koffi.node"));
    return module.exports;
  } catch (error) {
    // koffi's index.js swallows an error thrown here and then reports only a missing module. It
    // reads `version` from what this returns outside its try, so the real reason reaches the agent.
    return new Proxy(
      {},
      {
        get: () => {
          throw error;
        },
      },
    );
  }
}
