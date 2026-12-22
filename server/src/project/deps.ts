import { readFileSync, statSync } from "node:fs";
import type { Ctx } from "../context.ts";
import { fail } from "../errors.ts";
import { capped } from "./fs_helpers.ts";
import { outline } from "./gdscript.ts";
import { groupRefs, ProjectIndex, usesObject, type Ref } from "./refs.ts";
import { ext, globMatch, globRegex, matchesType, REF_EXTS, TYPES } from "./scan.ts";

function target(ctx: Ctx, index: ProjectIndex, path: string): string {
  const res = path.startsWith("uid://") ? index.resolve(path) : ctx.project.normalize(path);
  if (!res) fail(`No file has ${path}; run godot_uid {action: "check"}.`);
  if (!index.exists(res)) fail(`${res} does not exist.`);
  return res;
}

/**
 * The files a delete of `paths` (files or folders, res:// or uid://) would remove, sidecars aside,
 * and a test for "inside that set". Fails for a path that does not exist.
 */
export function deleteSet(
  ctx: Ctx,
  index: ProjectIndex,
  paths: string[],
): { roots: string[]; files: string[]; inside: (p: string) => boolean } {
  const roots: string[] = [];
  const folders: string[] = [];
  const single = new Set<string>();
  for (const path of paths) {
    const res = target(ctx, index, path).replace(/\/$/, "");
    if (res === "res:/" || res === "res://project.godot") fail(`${res} cannot be deleted.`);
    const dir = statSync(ctx.project.abs(res)).isDirectory();
    roots.push(dir ? `${res}/` : res);
    if (dir) folders.push(`${res}/`);
    else single.add(res);
  }
  const inside = (p: string) => single.has(p) || folders.some((f) => p.startsWith(f));
  return { roots, files: index.files.filter(inside), inside };
}

/** Dependencies of a scene/resource/script, recursively: file → files it references. */
export function graph(ctx: Ctx, path: string, depth = 10, limit = 150): Record<string, unknown> {
  const index = new ProjectIndex(ctx.project);
  const root = target(ctx, index, path);
  const deps: Record<string, string[]> = {};
  const missing = new Set<string>();
  const queue: Array<[string, number]> = [[root, 0]];
  let truncated = false;
  while (queue.length) {
    const [file, level] = queue.shift()!;
    if (file in deps) continue;
    if (Object.keys(deps).length >= limit) {
      truncated = true;
      break;
    }
    const targets = [...new Set(index.refsOf(file).map((r) => r.target))].filter((t) => t !== file);
    deps[file] = targets;
    for (const t of targets) {
      if (!index.exists(t)) missing.add(t);
      else if (level + 1 < depth) queue.push([t, level + 1]);
    }
  }
  // Leaves without dependencies only add noise.
  for (const [file, list] of Object.entries(deps)) if (!list.length && file !== root) delete deps[file];
  return {
    root,
    deps,
    files: new Set(Object.values(deps).flat()).size,
    ...(missing.size ? { missing: [...missing] } : {}),
    ...(truncated ? { truncated: `stopped after ${limit} files; pass depth to narrow` } : {}),
  };
}

/** Report example loops, not every permutation of a mutually dependent group. */
export function cycles(ctx: Ctx, path?: string, limit = 20) {
  const index = new ProjectIndex(ctx.project);
  const roots = path ? [target(ctx, index, path)] : index.files.filter((f) => !f.startsWith("res://addons/godot_mcp/"));
  const visited = new Set<string>();
  const active = new Map<string, number>();
  const cycles: string[][] = [];
  const stack: { file: string; next: Iterator<string> }[] = [];
  function enter(file: string) {
    visited.add(file);
    active.set(file, stack.length);
    const refs = new Set(index.refsOf(file).map((r) => r.target));
    stack.push({ file, next: refs.values() });
  }
  for (const root of roots) {
    if (visited.has(root)) continue;
    enter(root);
    while (stack.length) {
      const top = stack.at(-1)!;
      const edge = top.next.next();
      if (edge.done) {
        active.delete(top.file);
        stack.pop();
        continue;
      }
      const start = active.get(edge.value);
      if (start !== undefined) {
        if (cycles.length === limit) return { cycles, truncated: true };
        cycles.push([...stack.slice(start).map((f) => f.file), edge.value]);
      } else if (!visited.has(edge.value) && index.exists(edge.value)) enter(edge.value);
    }
  }
  return { cycles };
}

/** Engine-loaded files that nothing references by path. */
const IMPLICIT = /(^|\/)(default_bus_layout\.tres|default_env\.tres|icon\.svg|export_presets\.cfg|project\.godot)$/;
const ASSET_TYPES = ["scene", "resource", "image", "audio", "video", "font", "shader", "model", "script"];
const ART = new Set([...TYPES.image!, ...TYPES.audio!, ...TYPES.video!, ...TYPES.font!, ...TYPES.shader!]);
/** Files never read as text when looking for names outside Godot's formats. */
const BINARY = new Set([
  ...TYPES.image!,
  ...TYPES.audio!,
  ...TYPES.video!,
  ...TYPES.font!,
  ...TYPES.model!,
  "scn",
  "res",
  "import",
  "uid",
  "dll",
  "so",
  "dylib",
  "exe",
  "pck",
  "zip",
  "wasm",
  "lib",
  "a",
  "pdb",
  "bin",
]);

/** A test for res:// paths from a list of files, folders and globs. */
function pathFilter(ctx: Ctx, list: string[] | undefined): (p: string) => boolean {
  if (!list?.length) return () => false;
  const tests = list.map((entry): ((p: string) => boolean) => {
    if (/[*?]/.test(entry)) {
      const glob = globRegex(entry);
      return (p) => globMatch(p, glob);
    }
    const res = ctx.project.normalize(entry).replace(/\/$/, "");
    return (p) => p === res || p.startsWith(`${res}/`);
  });
  return (p) => tests.some((t) => t(p));
}

/** "art": images, audio, video, fonts, shaders and SpriteFrames; otherwise a godot_files type or an extension. */
function matchesKind(index: ProjectIndex, file: string, type: string): boolean {
  if (type.toLowerCase() !== "art") return matchesType(file, type);
  if (ART.has(ext(file))) return true;
  return ext(file) === "tres" && /^\[gd_resource\b[^\]]*\btype="SpriteFrames"/.test(index.cache.get(file) ?? "");
}

interface Liveness {
  /** Files that can be unused: assets and scripts outside addons (inside them when `scope` is). */
  deadable: (file: string) => boolean;
  /** References from these files do not count. */
  ignored?: (file: string) => boolean;
  /** Files treated as deleted: they keep nothing alive and are not alive themselves. */
  gone?: (file: string) => boolean;
  /** Files kept as starting points although nothing uses them. */
  roots?: Set<string>;
}

function deadableIn(scope: string | undefined): (file: string) => boolean {
  return (file) => {
    if (IMPLICIT.test(file) || !ASSET_TYPES.some((t) => matchesType(file, t))) return false;
    return !file.startsWith("res://addons/") || (scope !== undefined && file.startsWith(scope));
  };
}

/**
 * Files in use: everything that cannot be unused (project.godot, configs, data, addons) and what
 * they reach through references by path, uid or name, followed through any number of files.
 */
function liveFiles(index: ProjectIndex, l: Liveness): Set<string> {
  const forward = Map.groupBy(counted(index, l), (r) => r.from);
  const live = new Set(index.files.filter((f) => (!l.deadable(f) || l.roots?.has(f)) && !l.gone?.(f)));
  const queue = [...live];
  while (queue.length) {
    for (const { target: t } of forward.get(queue.pop()!) ?? []) {
      if (live.has(t) || l.gone?.(t)) continue;
      live.add(t);
      queue.push(t);
    }
  }
  return live;
}

/** Files nothing references directly (their own references and those of `ignored` files aside). */
function unreferenced(index: ProjectIndex, l: Liveness): Set<string> {
  const used = new Set(counted(index, l).map((r) => r.target));
  return new Set(index.files.filter((f) => l.deadable(f) && !used.has(f)));
}

/** References by path, uid or name between two files, except those from `ignored` files. */
function counted(index: ProjectIndex, l: Liveness): Ref[] {
  return [...index.allRefs(), ...index.nameUses()].filter((r) => r.from !== r.target && !l.ignored?.(r.from));
}

/** First line of a non-Godot text file (Lua, Python, a manifest) that names each of `files`. */
function namedOutside(index: ProjectIndex, files: string[]): Map<string, string> {
  const texts = index.files
    .filter((f) => !REF_EXTS.has(ext(f)) && !BINARY.has(ext(f)))
    .map((f) => [f, index.cache.get(f)] as const)
    .filter((entry): entry is readonly [string, string] => entry[1] !== null);
  const out = new Map<string, string>();
  for (const file of files) {
    const name = file.slice(file.lastIndexOf("/") + 1);
    for (const [other, text] of texts) {
      const at = text.indexOf(name);
      if (at < 0) continue;
      out.set(file, `${other}:${text.slice(0, at).split("\n").length}`);
      break;
    }
  }
  return out;
}

export interface UnusedArgs {
  type?: string;
  path?: string;
  exclude?: string[];
  ignore_referrers?: string[];
  transitive?: boolean;
  limit?: number;
  offset?: number;
}

export function unused(ctx: Ctx, a: UnusedArgs): Record<string, unknown> {
  const index = new ProjectIndex(ctx.project);
  const scope = a.path ? ctx.project.normalize(a.path).replace(/\/?$/, "/") : undefined;
  const l: Liveness = {
    deadable: deadableIn(scope),
    ignored: a.ignore_referrers?.length ? pathFilter(ctx, a.ignore_referrers) : undefined,
  };
  const excluded = pathFilter(ctx, a.exclude);
  let dead: (f: string) => boolean;
  if (a.transitive) {
    const live = liveFiles(index, l);
    dead = (f) => l.deadable(f) && !live.has(f);
  } else {
    const none = unreferenced(index, l);
    dead = (f) => none.has(f);
  }
  const found = index.files.filter(
    (f) =>
      dead(f) && (!scope || f.startsWith(scope)) && !excluded(f) && (a.type ? matchesKind(index, f, a.type) : true),
  );
  const named = namedOutside(index, found);
  const candidates = found.filter((f) => !named.has(f));
  const limit = a.limit ?? 100;
  const offset = a.offset ?? 0;
  const end = offset + limit;
  return {
    unused: candidates.slice(offset, end),
    total: candidates.length,
    ...(end < candidates.length ? { next_offset: end } : {}),
    ...(named.size
      ? {
          named_elsewhere: Object.fromEntries([...named].slice(offset, end)),
          named_elsewhere_total: named.size,
          ...(end < named.size ? { named_elsewhere_next_offset: end } : {}),
        }
      : {}),
    ...unread(index),
    note:
      'Paths built at runtime (load("res://level_%d.tscn" % n)) are not seen; check before deleting.' +
      (named.size
        ? " named_elsewhere: no Godot file uses them, but a non-Godot file (a build script, a manifest) names them."
        : "") +
      (index.unread.length
        ? " unread: binary files whose references could not be read; what they use may be listed."
        : ""),
  };
}

export function missing(ctx: Ctx, limit = 50): Record<string, unknown> {
  const index = new ProjectIndex(ctx.project);
  const broken = index.allRefs().filter((r) => index.broken(r));
  return {
    missing: broken.slice(0, limit).map((r) => `${r.from}:${r.line} → ${r.target}`),
    total: broken.length,
  };
}

const LOADED = /\.(tscn|tres|scn|res)$/;

/**
 * Whether file `user`, through reference `r`, fails to load or parse once `used` fails to:
 * a script that preloads, extends or names a script or scene that fails, or a scene/resource that
 * loads a scene/resource that fails. A scene whose script fails still loads (without the script).
 */
function failsWith(index: ProjectIndex, user: string, used: string, r: Ref): boolean {
  if (user.endsWith(".gd")) {
    if (r.autoload) return false;
    if (r.name) return used.endsWith(".gd");
    return (
      /\bpreload\s*\(|^\s*extends\b/.test(index.lineOf(user, r.line)) && (used.endsWith(".gd") || LOADED.test(used))
    );
  }
  return LOADED.test(user) && LOADED.test(used);
}

/**
 * What a delete of `paths` would do: references to them (direct), files that then fail to load or
 * parse (breaks), files that depend on a broken one but still load (further), and files only the
 * deleted ones kept in use (orphans).
 */
export function impact(ctx: Ctx, paths: string[], limit = 100): Record<string, unknown> {
  const index = new ProjectIndex(ctx.project);
  const set = deleteSet(ctx, index, paths);
  const direct = index.usagesOf(set.inside);
  const users = index.users();
  const breaks = new Set<string>();
  const further = new Set<string>();
  const queue: string[] = [];
  const mark = (file: string, fails: boolean) => {
    if (set.inside(file) || breaks.has(file) || (further.has(file) && !fails)) return;
    if (fails) {
      further.delete(file);
      breaks.add(file);
    } else {
      further.add(file);
    }
    queue.push(file);
  };
  // A script still parses when an autoload it names, or a file it load()s at run time, is gone.
  const directFails = (r: Ref) => {
    if (!r.from.endsWith(".gd")) return LOADED.test(r.from);
    return r.name ? !r.autoload : /\bpreload\s*\(|^\s*extends\b/.test(index.lineOf(r.from, r.line));
  };
  for (const r of direct) mark(r.from, directFails(r));
  while (queue.length) {
    const used = queue.shift()!;
    for (const r of users.get(used) ?? []) mark(r.from, breaks.has(used) && failsWith(index, r.from, used, r));
  }
  const directFiles = new Set(direct.map((r) => r.from));
  const cut = (files: Set<string>) => [...files].filter((f) => !directFiles.has(f)).sort();
  const breaking = cut(breaks);
  const depending = cut(further);
  // Orphans: files that lose every chain of uses from the project, or from a file nothing uses
  // (deleting an unused scene orphans the script only it used).
  const deadable = deadableIn(undefined);
  const roots = unreferenced(index, { deadable });
  const lost = (l: Liveness) => {
    const after = liveFiles(index, { ...l, gone: set.inside });
    return [...liveFiles(index, l)].filter((f) => !after.has(f));
  };
  const orphans = [...new Set([...lost({ deadable }), ...lost({ deadable, roots })])]
    .filter((f) => !set.inside(f) && deadable(f))
    .sort();
  const listed = (files: string[]) => capped(files, limit);
  return {
    path: set.roots.length === 1 ? set.roots[0] : set.roots,
    ...(set.roots.some((r) => r.endsWith("/")) ? { files: set.files.length } : {}),
    direct: usesObject(groupRefs(direct, set.roots.length === 1 ? set.roots[0] : undefined), limit),
    ...(breaking.length ? { breaks: listed(breaking) } : {}),
    ...(depending.length ? { further: listed(depending) } : {}),
    ...(orphans.length ? { orphans: listed(orphans) } : {}),
    ...unread(index),
    safe_to_delete: direct.length === 0 && !index.unread.length,
  };
}

/** Binary scenes and resources whose references could not be read (compressed with FastLZ, damaged). */
function unread(index: ProjectIndex): { unread?: string[] } {
  return index.unread.length ? { unread: index.unread.slice(0, 20) } : {};
}

/**
 * Files whose problems may be new: what the server's sessions wrote or deleted, files changed on
 * disk since the server opened the project (by anyone), files whose missing reference was deleted
 * since, and every file that uses one of those by path, uid or name, followed through any number
 * of files. Undefined while the server has changed nothing. Problems elsewhere were there before.
 */
export function changedReach(ctx: Ctx): ((file: string) => boolean) | undefined {
  const written = [...ctx.session.written, ...ctx.session.past.flatMap((s) => s.files)].filter((p) =>
    p.startsWith("res://"),
  );
  if (!written.length) return undefined;
  const index = new ProjectIndex(ctx.project);
  const since = (res: string) => {
    try {
      const s = statSync(ctx.project.abs(res));
      return Math.max(s.mtimeMs, s.ctimeMs) >= ctx.openedAt;
    } catch {
      return false;
    }
  };
  const changed = new Set([...written, ...index.files.filter(since)]);
  // A file deleted outside the server: its folder (or the nearest one left) changed since.
  for (const r of index.allRefs()) {
    if (!index.broken(r) || r.target.startsWith("uid://")) continue;
    let dir = r.target.slice(0, r.target.lastIndexOf("/"));
    while (dir.length > "res://".length && !index.exists(dir)) dir = dir.slice(0, dir.lastIndexOf("/"));
    if (since(dir.length > "res://".length ? dir : "res://")) changed.add(r.target);
  }
  // Deleted folders stand for every file they held.
  const files = new Set(index.files);
  const folders = written.filter((p) => !files.has(p)).map((p) => `${p}/`);
  const inside = (p: string) => changed.has(p) || folders.some((f) => p.startsWith(f));
  // A class_name a script had before (its session backup) or when deleted is still used in the
  // files that now break.
  const gone = new Map<string, string>();
  const formerly = (file: string, abs: string) => {
    const cls = outline(readFileSync(abs, "utf8")).class_name;
    if (cls && (!index.exists(file) || outline(index.cache.get(file) ?? "").class_name !== cls)) gone.set(cls, file);
  };
  for (const path of written) {
    if (path.endsWith(".gd")) for (const abs of ctx.files.originals(path)) formerly(path, abs);
    if (!index.exists(path))
      for (const f of ctx.files.deletedFiles(path).filter((f) => f.path.endsWith(".gd"))) formerly(f.path, f.abs);
  }
  const users = index.users(gone);
  const reached = new Set<string>();
  const queue: string[] = [];
  const add = (file: string) => {
    if (reached.has(file) || inside(file)) return;
    reached.add(file);
    queue.push(file);
  };
  for (const [target, refs] of users) if (inside(target)) refs.forEach((r) => add(r.from));
  while (queue.length) for (const r of users.get(queue.shift()!) ?? []) add(r.from);
  return (file) => inside(file) || reached.has(file);
}

/** res:// files a list of paths names, for actions that take `path` or `paths`. */
export function pathList(a: { path?: string; paths?: string[] }): string[] {
  const list = [...(a.path ? [a.path] : []), ...(a.paths ?? [])];
  if (!list.length) fail("Pass path, or paths with several files or folders.");
  return list;
}
