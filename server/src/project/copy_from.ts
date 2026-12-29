/**
 * godot_files copy_from: copies files and folders in from another Godot project, with their
 * .import and .uid sidecars and their uids. The other project is only read. Every check (source
 * and destination containment, excluded names, existing files, uids) runs for the whole set
 * before anything is written; the writes go through ctx.files (change checks, session backups).
 */
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import type { Ctx } from "../context.ts";
import { fail } from "../errors.ts";
import { readBinaryHeader } from "./binary.ts";
import { capped } from "./fs_helpers.ts";
import { realpathOfExisting, within } from "./paths.ts";
import { ProjectIndex, uidText } from "./refs.ts";

/** Version control, the editor cache and secrets: never copied. */
const excludedDir = (name: string) => /^\.(git|godot)$/i.test(name);
const SECRET = /^(\.env|\.env\..*|.*\.(pem|key|p12|pfx|keystore|jks)|export_credentials\.cfg)$/i;
const SIDECARS = [".import", ".uid"];

const excluded = (name: string) => excludedDir(name) || SECRET.test(name);

interface Planned {
  /** res:// path in the other project. */
  from: string;
  abs: string;
  /** res:// path here. */
  to: string;
}

/** The uid a file declares: its .uid sidecar, its .import file, its text header or binary header. */
function uidOf(abs: string): string | undefined {
  const text = (p: string) => (existsSync(p) ? readFileSync(p, "utf8") : "");
  const sidecar = text(`${abs}.uid`).trim();
  if (sidecar.startsWith("uid://")) return sidecar;
  const imported = /^uid="(uid:\/\/[^"]+)"/m.exec(text(`${abs}.import`))?.[1];
  if (imported) return imported;
  if (/\.(tscn|tres)$/.test(abs)) return /\buid="(uid:\/\/[^"]+)"/.exec(text(abs).split("\n", 1)[0]!)?.[1];
  if (/\.(scn|res)$/.test(abs)) {
    const id = readBinaryHeader(abs)?.uid;
    return id === undefined ? undefined : uidText(id);
  }
  return undefined;
}

export async function copyFrom(
  ctx: Ctx,
  a: { from: string; paths: string[]; to?: string; overwrite?: boolean; verbose?: boolean },
): Promise<Record<string, unknown>> {
  if (!isAbsolute(a.from)) fail(`from must be the absolute path of another Godot project, not ${a.from}.`);
  if (!existsSync(join(a.from, "project.godot"))) fail(`${a.from} has no project.godot; pass a Godot project folder.`);
  const root = realpathSync(a.from);
  if (root === ctx.project.root) fail("from is this project; copy a file here with godot_resource duplicate.");
  const outside = (path: string) =>
    fail(`${path} leads outside ${a.from}; copy only files inside that project.`) as never;
  if (a.to?.startsWith("user://")) fail("Copy into a project folder under res:// instead of user://.");
  const toBase = a.to ? ctx.project.normalize(a.to).replace(/\/$/, "") : undefined;

  const destinations = new Map<string, Planned>();
  const skipped: string[] = [];
  const add = (from: string, abs: string, to: string) => {
    to = ctx.project.normalize(to);
    const dest = realpathOfExisting(ctx.project.abs(to));
    if (to.slice(6).split("/").some(excludedDir) || relative(ctx.project.root, dest).split(sep).some(excludedDir))
      fail(`${to} leads into .godot or .git; choose another project folder.`);
    const key = process.platform === "linux" ? dest : dest.toLowerCase();
    const other = destinations.get(key);
    if (other && other.abs !== abs) fail(`${other.from} and ${from} both map to ${to}; copy them to separate folders.`);
    destinations.set(key, { from, abs, to });
  };
  /** Walks a file or folder of the other project; every real path must stay inside it. */
  const visit = (from: string, abs: string, to: string, seen: Set<string>) => {
    let real: string;
    try {
      real = realpathSync(abs);
    } catch {
      return outside(from);
    }
    if (!within(root, real)) outside(from);
    if (relative(root, real).split(sep).some(excluded))
      fail(`${from} leads to a file or folder excluded from copies (version control, editor cache or secrets).`);
    const stat = lstatSync(real);
    if (!stat.isDirectory()) {
      // By its own path: a linked file's sidecars sit next to the link.
      add(from, abs, to);
      for (const ext of SIDECARS)
        if (existsSync(abs + ext) && !lstatSync(abs + ext).isDirectory()) visit(from + ext, abs + ext, to + ext, seen);
      return;
    }
    if (seen.has(real)) return;
    seen.add(real);
    for (const name of readdirSync(abs).sort()) {
      if (excluded(name)) skipped.push(`${from}/${name}`);
      else visit(`${from}/${name}`, join(abs, name), `${to}/${name}`, seen);
    }
  };
  for (const path of a.paths) {
    if (!path.startsWith("res://")) fail(`${path} is not a res:// path of ${a.from}.`);
    const parts = path.slice(6).replace(/\/$/, "").split("/");
    if (!parts[0]) fail(`${path} names no file; pass files or folders inside ${a.from}.`);
    if (parts.some((p) => p === ".." || p === "." || p.includes("\\")) || /^([A-Za-z]:|\/)/.test(path.slice(6)))
      fail(`${path} must stay inside ${a.from}: no "..", no absolute paths.`);
    if (parts.some(excluded)) fail(`${path} is excluded from copies (version control, editor cache or secrets).`);
    const abs = join(root, ...parts);
    if (!existsSync(abs)) {
      if (lstatSync(abs, { throwIfNoEntry: false })) outside(path);
      fail(`${path} does not exist in ${a.from}.`);
    }
    const name = parts.at(-1) || "";
    visit(path.replace(/\/$/, ""), abs, toBase ? `${toBase}/${name}` : path.replace(/\/$/, ""), new Set());
  }
  const planned = [...destinations.values()];
  if (!planned.length) fail("Nothing to copy: the paths hold only excluded files.");

  const index = new ProjectIndex(ctx.project);
  const uids = new Map<string, string>();
  for (const p of planned) {
    const dest = ctx.project.abs(p.to);
    if (existsSync(dest) && !a.overwrite)
      fail(`${p.to} already exists here; pass overwrite: true to replace it (the old file is backed up).`);
    if (SIDECARS.some((ext) => p.from.endsWith(ext))) continue;
    const uid = uidOf(p.abs);
    if (!uid) continue;
    const other = index.uidToPaths.get(uid)?.find((path) => path !== p.to) ?? uids.get(uid);
    if (other) fail(`${p.from}'s uid is already used here by ${other}; copy it with godot_resource duplicate instead.`);
    uids.set(uid, p.to);
  }

  if (ctx.editor.running) await ctx.editor.connect();
  const connected = ctx.editor.connected;
  await ctx.files.writeMany(planned.map((p) => ({ path: p.to, content: readFileSync(p.abs) })));
  const copied = planned.filter((p) => !SIDECARS.some((ext) => p.from.endsWith(ext))).map((p) => p.to);
  const list = (paths: string[]) => (a.verbose ? paths : capped(paths, 50));
  const result = {
    copied: list(copied),
    ...(copied.length > 50 ? { copied_count: copied.length } : {}),
    ...(skipped.length ? { skipped: list(skipped) } : {}),
  };
  if (!connected) return { ...result, reload: "no_editor" };

  // The write is complete. A refused rescan must never tell the caller to repeat the copy.
  try {
    const scan = await ctx.editor.call<{
      imported?: string[] | number;
      failed_imports?: string[];
      failed_scripts?: string[];
      conflicts?: string[];
    }>("editor.rescan", { all_paths: true }, Infinity);
    // Importing can rewrite the copied sidecar for its new location and engine version.
    for (const { to } of planned) if (to.endsWith(".import")) ctx.files.remember(to);
    const targets = new Set(copied);
    const ours = (paths: string[] = []) => paths.filter((p) => targets.has(p));
    const failed = new Set(ours(scan.failed_imports));
    const scripts = ours(scan.failed_scripts);
    const conflicts = ours(scan.conflicts);
    // Godot emits resources_reimported for failed attempts too.
    const attempted = Array.isArray(scan.imported)
      ? ours(scan.imported)
      : copied.filter((f) => existsSync(ctx.project.abs(`${f}.import`)));
    const imported = [...new Set(attempted)].filter((p) => !failed.has(p));
    return {
      ...result,
      reload: failed.size || scripts.length || conflicts.length ? "partial" : "complete",
      ...(imported.length ? { imported: list(imported) } : {}),
      ...(failed.size ? { failed_imports: [...failed] } : {}),
      ...(scripts.length ? { failed_scripts: scripts } : {}),
      ...(conflicts.length ? { conflicts } : {}),
    };
  } catch (error) {
    const outdated = ctx.editor.connected ? await ctx.editor.call<string[]>("files.outdated").catch(() => []) : [];
    if (outdated.length) return { ...result, reload: "restart_required", outdated: list(outdated) };
    return { ...result, reload: "pending", reload_error: (error as Error).message };
  }
}
