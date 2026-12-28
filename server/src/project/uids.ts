import { existsSync, statSync, utimesSync } from "node:fs";
import type { Ctx } from "../context.ts";
import { fail } from "../errors.ts";
import type { Project } from "./paths.ts";
import { listed } from "./fs_helpers.ts";
import { isBinary, newUid, ProjectIndex, type Ref } from "./refs.ts";
import { removeAttr, setAttr } from "./tscn.ts";

/** Files Godot (4.4+) gives a .uid sidecar because they cannot store a uid themselves. */
const SIDECAR_EXTS = /\.(gd|gdshader|gdshaderinc|gdextension)$/i;

/**
 * Godot caches each file's uid by the file's modification time, and its scans (and the next
 * editor start) keep the cached one, so a changed .uid sidecar is not read again and scene saves
 * write the old uid. Touching the owner of each sidecar in `paths` makes the next scan read it.
 */
export function touchSidecarOwners(project: Project, paths: string[]): string[] {
  const touched: string[] = [];
  for (const path of paths) {
    if (!path.endsWith(".uid") || !path.startsWith("res://")) continue;
    const owner = project.abs(path.slice(0, -4));
    if (!existsSync(owner) || !statSync(owner).isFile()) continue;
    // Godot compares whole seconds: the new time must be in a later second than the old one.
    const time = new Date(Math.max(Date.now(), statSync(owner).mtimeMs + 1000));
    utimesSync(owner, time, time);
    touched.push(owner);
  }
  return touched;
}

/** Before a rescan: touches the files whose sidecar holds another uid than the editor has cached. */
export async function touchStaleUidOwners(ctx: Ctx): Promise<void> {
  const stale = await ctx.editor.call<string[]>("files.stale_uids");
  ctx.files.seen(
    touchSidecarOwners(
      ctx.project,
      stale.map((path) => `${path}.uid`),
    ),
  );
}

export function resolve(ctx: Ctx, input: string): Record<string, unknown> {
  const index = new ProjectIndex(ctx.project);
  if (input.startsWith("uid://")) {
    const paths = index.uidToPaths.get(input);
    if (!paths) fail(`No file has ${input}; run godot_uid {action: "check"} to find broken references.`);
    return paths.length > 1 ? { uid: input, paths, duplicate: true } : { uid: input, path: paths[0] };
  }
  const path = ctx.project.normalize(input);
  if (!index.exists(path)) fail(`${path} does not exist.`);
  const uid = index.pathToUid.get(path);
  if (!uid) {
    return {
      path,
      uid: null,
      hint: SIDECAR_EXTS.test(path)
        ? 'Missing .uid sidecar; godot_uid {action: "repair"} creates it.'
        : "Not imported or saved with a uid yet.",
    };
  }
  return { path, uid, in: index.uidSource.get(path) };
}

interface Problems {
  /** uid:// references no file has. */
  broken: Ref[];
  /** ext_resource lines whose path hint disagrees with the file the uid points to. */
  stale: Ref[];
  missing: string[];
  orphans: string[];
  duplicates: Array<[string, string[]]>;
}

function findProblems(index: ProjectIndex): Problems {
  const refs = index.allRefs();
  return {
    broken: refs.filter((r) => r.uid && !index.uidToPaths.has(r.uid)),
    // A binary file loads by uid first and gets its path hint rewritten on its next save.
    stale: refs.filter(
      (r) =>
        r.ext &&
        r.uid &&
        r.hint &&
        !isBinary(r.from) &&
        index.uidToPaths.has(r.uid) &&
        !index.uidToPaths.get(r.uid)!.includes(r.hint),
    ),
    missing: index.files.filter((f) => SIDECAR_EXTS.test(f) && !index.pathToUid.has(f)),
    orphans: index.all.filter((f) => f.endsWith(".uid") && !index.exists(f.slice(0, -4))),
    duplicates: [...index.uidToPaths].filter(([, paths]) => paths.length > 1),
  };
}

const at = (r: Ref) => `${r.from}:${r.line}`;

/**
 * Problems per category, limited to `path` (a file or folder: problems in files there, or about
 * them) and paged with limit/offset; every non-empty category gives its total.
 */
export function check(ctx: Ctx, a: { path?: string; limit?: number; offset?: number } = {}): Record<string, unknown> {
  const index = new ProjectIndex(ctx.project);
  let inScope = (_p: string) => true;
  if (a.path) {
    const res = ctx.project.normalize(a.path).replace(/\/$/, "");
    if (!index.exists(res)) fail(`${res} does not exist.`);
    inScope = (p) => p === res || p.startsWith(`${res}/`) || p === `${res}.uid`;
  }
  const p = findProblems(index);
  const lists: Array<[string, unknown[]]> = [
    [
      "broken",
      p.broken
        .filter((r) => inScope(r.from))
        .map(
          (r) => `${at(r)} ${r.uid}${r.hint ? ` (path hint ${r.hint}${index.exists(r.hint) ? "" : ", missing"})` : ""}`,
        ),
    ],
    [
      "stale_path_hints",
      p.stale.filter((r) => inScope(r.from)).map((r) => `${at(r)} ${r.hint} → ${index.uidToPaths.get(r.uid!)![0]}`),
    ],
    ["missing_sidecars", p.missing.filter(inScope)],
    ["orphan_sidecars", p.orphans.filter(inScope)],
    ["duplicates", p.duplicates.filter(([, paths]) => paths.some(inScope))],
  ];
  const offset = a.offset ?? 0;
  const limit = a.limit ?? 30;
  const out: Record<string, unknown> = {
    ok: lists.every(([, items]) => !items.length),
    files: index.files.length,
    uids: index.uidToPaths.size,
  };
  let more = false;
  for (const [key, items] of lists) {
    if (!items.length) continue;
    const page = items.slice(offset, offset + limit);
    out[key] = key === "duplicates" ? Object.fromEntries(page as Array<[string, string[]]>) : page;
    out[`${key}_total`] = items.length;
    if (offset + limit < items.length) more = true;
  }
  if (more) out.next_offset = offset + limit;
  if (!out.ok) out.hint = 'godot_uid {action: "repair", dry_run: true} shows the fixes.';
  return out;
}

/** Rewrites the stored uid of a file in its sidecar, scene/resource header or .import file. */
function setOwnUid(index: ProjectIndex, path: string, uid: string, texts: Map<string, string>): void {
  const source = index.uidSource.get(path);
  if (source === "sidecar" || !source) {
    texts.set(`${path}.uid`, `${uid}\n`);
  } else if (source === "header") {
    const text = texts.get(path) ?? index.cache.get(path) ?? "";
    const nl = text.indexOf("\n");
    texts.set(path, setAttr(text.slice(0, nl < 0 ? undefined : nl), "uid", uid) + (nl < 0 ? "" : text.slice(nl)));
  } else {
    const file = `${path}.import`;
    const text = texts.get(file) ?? index.cache.get(file) ?? "";
    texts.set(file, text.replace(/^uid="uid:\/\/[^"]*"/m, `uid="${uid}"`));
  }
}

/** Edits one ext_resource line of a text file (never a binary one, whose references have no line). */
function editLine(index: ProjectIndex, texts: Map<string, string>, ref: Ref, edit: (line: string) => string): void {
  if (isBinary(ref.from) || ref.line < 1) return;
  const lines = (texts.get(ref.from) ?? index.cache.get(ref.from) ?? "").split("\n");
  lines[ref.line - 1] = edit(lines[ref.line - 1]!);
  texts.set(ref.from, lines.join("\n"));
}

/**
 * Fixes what check finds: creates missing sidecars, points broken uid references at the file their
 * path hint names, refreshes stale path hints, gives duplicate uids a new id (references follow
 * their path hint), and deletes orphan sidecars.
 */
export async function repair(ctx: Ctx, dryRun = false): Promise<Record<string, unknown>> {
  const index = new ProjectIndex(ctx.project);
  const p = findProblems(index);
  const texts = new Map<string, string>();
  const fixed: string[] = [];
  const unfixable: string[] = [];
  const taken = { has: (u: string) => index.uidToPaths.has(u) || [...texts.values()].some((t) => t.includes(u)) };
  const uidOf = (path: string) => index.pathToUid.get(path) ?? texts.get(`${path}.uid`)?.trim();

  // A lost sidecar gets back the uid references still use (Godot's cache has it too), so nothing
  // else needs to change; only files nobody references by uid get a new one.
  const recovered = new Set<string>();
  for (const file of p.missing) {
    const used = [...new Set(p.broken.filter((r) => r.hint === file).map((r) => r.uid!))];
    const uid = used.length === 1 ? used[0]! : newUid(taken);
    if (used.length === 1) recovered.add(uid);
    texts.set(`${file}.uid`, `${uid}\n`);
    fixed.push(`sidecar ${file}.uid ${uid}${used.length === 1 ? " (from references)" : ""}`);
  }
  for (const [uid, paths] of p.duplicates) {
    const refs = index.allRefs().filter((r) => r.uid === uid);
    const votes = (path: string) => refs.filter((r) => r.hint === path).length;
    // A file keeps the uid when it cannot be rewritten as text (binary), or when a binary file
    // loads it by that uid: that reference could not follow a new one.
    const pinnedBy = (path: string) => refs.filter((r) => isBinary(r.from) && r.hint === path).map((r) => r.from);
    const pinned = (path: string) => isBinary(path) || pinnedBy(path).length > 0;
    const [keep, ...others] = [...paths].sort((a, b) => Number(pinned(b)) - Number(pinned(a)) || votes(b) - votes(a));
    for (const other of others) {
      if (pinned(other)) {
        const why = isBinary(other)
          ? "it is binary"
          : `binary ${listed(pinnedBy(other))} load${pinnedBy(other).length === 1 ? "s" : ""} it by this uid`;
        unfixable.push(`duplicate ${uid}: ${other} cannot get a new uid here (${why}); fix it in the editor`);
        continue;
      }
      const fresh = newUid(taken);
      setOwnUid(index, other, fresh, texts);
      for (const r of refs.filter((x) => x.ext && x.hint === other))
        editLine(index, texts, r, (l) => setAttr(l, "uid", fresh));
      fixed.push(`duplicate ${uid}: ${other} → ${fresh} (kept for ${keep})`);
    }
  }
  for (const r of p.broken) {
    if (recovered.has(r.uid!)) continue;
    const target = r.hint && index.exists(r.hint) ? r.hint : undefined;
    if (isBinary(r.from)) {
      unfixable.push(`${r.from} ${r.uid} (binary: open and save it in the editor)`);
      continue;
    }
    if (!r.ext || !target) {
      unfixable.push(`${at(r)} ${r.uid}${r.hint ? ` (path ${r.hint} missing)` : ""}`);
      continue;
    }
    const uid = uidOf(target);
    editLine(index, texts, r, (l) => (uid ? setAttr(l, "uid", uid) : removeAttr(l, "uid")));
    fixed.push(`${at(r)} → ${target}`);
  }
  for (const r of p.stale) {
    const target = index.uidToPaths.get(r.uid!)![0]!;
    editLine(index, texts, r, (l) => setAttr(l, "path", target));
    fixed.push(`${at(r)} path → ${target}`);
  }
  for (const orphan of p.orphans) fixed.push(`delete ${orphan}`);

  if (!dryRun) {
    // Owners of the sidecars written are touched on the way (Ctx.files afterWrite).
    if (texts.size)
      await ctx.files.writeMany(
        [...texts].map(([path, content]) => ({ path, content, base: index.cache.get(path) ?? undefined })),
      );
    for (const orphan of p.orphans) await ctx.files.delete(orphan);
  }
  return {
    ...(dryRun ? { dry_run: true } : {}),
    fixed: fixed.slice(0, 50),
    ...(fixed.length > 50 ? { fixed_total: fixed.length } : {}),
    ...(unfixable.length
      ? {
          unfixable: unfixable.slice(0, 30),
          hint: "These references name no existing file; fix them by hand or with godot_refactor replace.",
        }
      : {}),
    ...(!fixed.length && !unfixable.length ? { ok: true } : {}),
  };
}
