import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { versionAtLeast } from "../config.ts";
import { callScope, type Ctx } from "../context.ts";
import { fail } from "../errors.ts";
import { capped, listed, removeEmptyDirs } from "./fs_helpers.ts";
import { deleteSet } from "./deps.ts";
import {
  escapeRe,
  folderOf,
  groupRefs,
  isBinary,
  joinRes,
  movePaths,
  ProjectIndex,
  relativeRes,
  usesObject,
  usesSentence,
} from "./refs.ts";
import { ext, globMatch, globRegex, isSidecar, matchesType, REF_EXTS, SEARCH_EXTS, walk } from "./scan.ts";

const MAX_LINES = 2000;

function isGlob(path: string): boolean {
  return /[*?]/.test(path);
}

/** Files under a folder or matching a glob, filtered by type. */
function select(ctx: Ctx, path: string | undefined, pattern: string | undefined, type: string | undefined): string[] {
  // A glob as path searches the whole project.
  const globPath = path !== undefined && isGlob(path);
  const glob = globPath ? path : pattern;
  const g = glob ? globRegex(glob) : undefined;
  return walk(ctx.project, globPath ? "res://" : (path ?? "res://")).filter(
    (f) => (!g || globMatch(f, g)) && matchesType(f, type),
  );
}

export function list(
  ctx: Ctx,
  a: { path?: string; pattern?: string; type?: string; limit?: number; offset?: number },
): Record<string, unknown> {
  if (a.path && !isGlob(a.path) && !existsSync(ctx.project.abs(a.path))) fail(`${a.path} does not exist.`);
  const files = select(ctx, a.path, a.pattern, a.type);
  const offset = a.offset ?? 0;
  const limit = a.limit ?? 200;
  return {
    files: files.slice(offset, offset + limit),
    total: files.length,
    ...(files.length > offset + limit ? { next_offset: offset + limit } : {}),
  };
}

/** Width and height from an image header (PNG, JPEG, WebP, BMP, SVG). */
export function imageSize(bytes: Buffer, extension: string): { width: number; height: number } | undefined {
  if (extension === "png" && bytes.length > 24)
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  if (extension === "bmp" && bytes.length > 26)
    return { width: bytes.readInt32LE(18), height: Math.abs(bytes.readInt32LE(22)) };
  if ((extension === "jpg" || extension === "jpeg") && bytes.length > 4) {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) return undefined;
      const marker = bytes[i + 1]!;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { width: bytes.readUInt16BE(i + 7), height: bytes.readUInt16BE(i + 5) };
      }
      i += 2 + bytes.readUInt16BE(i + 2);
    }
  }
  if (extension === "webp" && bytes.toString("ascii", 8, 12) === "WEBP") {
    const chunk = bytes.toString("ascii", 12, 16);
    if (chunk === "VP8X") return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) };
    if (chunk === "VP8L") {
      const b = bytes.readUInt32LE(21);
      return { width: 1 + (b & 0x3fff), height: 1 + ((b >> 14) & 0x3fff) };
    }
    if (chunk === "VP8 ") return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
  }
  if (extension === "svg") {
    const head = bytes.toString("utf8", 0, 4096);
    const tag = /<svg\b[^>]*>/i.exec(head)?.[0] ?? "";
    const w = /\bwidth="([\d.]+)/.exec(tag)?.[1];
    const h = /\bheight="([\d.]+)/.exec(tag)?.[1];
    if (w && h) return { width: Number(w), height: Number(h) };
    const vb = /viewBox="[\d.-]+[ ,]+[\d.-]+[ ,]+([\d.]+)[ ,]+([\d.]+)"/.exec(tag);
    if (vb) return { width: Number(vb[1]), height: Number(vb[2]) };
  }
  return undefined;
}

const IMAGE = new Set(["png", "jpg", "jpeg", "webp", "bmp", "svg", "tga", "exr", "hdr"]);

export function read(ctx: Ctx, path: string, start?: number, end?: number): Record<string, unknown> {
  const res = ctx.project.normalize(path);
  const abs = ctx.project.abs(res);
  if (!existsSync(abs))
    fail(
      `File ${res} does not exist; find it with godot_files {action: "list", pattern: "*${res.slice(res.lastIndexOf("/") + 1)}"}.`,
    );
  if (statSync(abs).isDirectory()) fail(`${res} is a folder; use godot_files {action: "list", path: "${res}"}.`);
  const e = ext(res);
  if (IMAGE.has(e)) {
    const bytes = readFileSync(abs);
    return { path: res, type: "image", bytes: bytes.length, ...imageSize(bytes, e) };
  }
  const bytes = ctx.files.readBytes(res);
  if (e === "ogv" || bytes.subarray(0, 8192).includes(0)) return { path: res, binary: true, bytes: bytes.length };
  const lines = bytes.toString("utf8").split("\n");
  if (lines.at(-1) === "") lines.pop();
  const from = Math.max(1, start ?? 1);
  let to = Math.min(lines.length, end ?? lines.length);
  const truncated = start === undefined && end === undefined && to > MAX_LINES;
  if (truncated) to = MAX_LINES;
  if (from > lines.length && lines.length)
    fail(`${res} has ${lines.length} lines; start must be at most ${lines.length}.`);
  const text = lines.slice(from - 1, to).join("\n");
  return {
    path: res,
    lines: lines.length,
    ...(from !== 1 || to !== lines.length ? { start: from, end: to } : {}),
    text,
    ...(truncated ? { truncated: `first ${MAX_LINES} lines; pass start/end for more` } : {}),
  };
}

export async function write(ctx: Ctx, path: string, text: string): Promise<Record<string, unknown>> {
  const res = ctx.project.normalize(path);
  if (res === "res://project.godot")
    fail("Change project.godot with godot_project set/input_add/autoload_add so the editor keeps it in sync.");
  const existed = existsSync(ctx.project.abs(res));
  await ctx.files.write(res, text);
  return {
    written: res,
    ...(existed ? {} : { created: true }),
    lines: text.split("\n").length - (text.endsWith("\n") ? 1 : 0),
  };
}

export function search(
  ctx: Ctx,
  a: { pattern: string; path?: string; type?: string; limit?: number; ignore_case?: boolean },
): Record<string, unknown> {
  let re: RegExp;
  try {
    re = new RegExp(a.pattern, a.ignore_case ? "im" : "m");
  } catch (error) {
    fail(`Invalid regex ${JSON.stringify(a.pattern)}: ${(error as Error).message}.`);
  }
  const limit = a.limit ?? 50;
  const matches: string[] = [];
  let total = 0;
  const files = select(ctx, a.path, undefined, a.type).filter(
    (f) => ext(f) !== "ogv" && (a.type || SEARCH_EXTS.has(ext(f)) || f.endsWith("project.godot")),
  );
  for (const file of files) {
    let text: string;
    try {
      const bytes = readFileSync(ctx.project.abs(file));
      if (bytes.subarray(0, 8192).includes(0)) continue;
      text = bytes.toString("utf8");
    } catch {
      continue;
    }
    if (!re.test(text)) continue;
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const m = re.exec(lines[i]!);
      if (!m) continue;
      total++;
      if (matches.length < limit) matches.push(`${file}:${i + 1}: ${excerpt(lines[i]!, m.index)}`);
    }
  }
  return {
    matches,
    total,
    ...(total > matches.length ? { truncated: `showing ${matches.length}; raise limit or narrow path/type` } : {}),
  };
}

function excerpt(line: string, at: number): string {
  const trimmed = line.trim();
  if (trimmed.length <= 160) return trimmed;
  const offset = line.length - line.trimStart().length;
  const from = Math.max(0, at - offset - 60);
  return `${from > 0 ? "…" : ""}${trimmed.slice(from, from + 160)}…`;
}

/**
 * Line edits for references a plain path rewrite misses: relative ones (a shader include, a
 * preload next to the script) whose file or target moves, and paths written in another case.
 * Fails for a binary file that loads a moved file by path only: it cannot be rewritten here.
 */
function writtenEdits(
  index: ProjectIndex,
  inside: (p: string) => boolean,
  where: (p: string) => string,
): Map<string, Array<{ line: number; from: string; to: string }>> {
  const edits = new Map<string, Array<{ line: number; from: string; to: string }>>();
  const binary: string[] = [];
  for (const r of index.allRefs()) {
    const moves = inside(r.target);
    if (!moves && !inside(r.from)) continue;
    if (isBinary(r.from)) {
      // Godot loads a binary file's dependency by uid first; the path only matters without one.
      if (moves && !(r.uid && index.pathToUid.get(r.target) === r.uid)) binary.push(r.from);
      continue;
    }
    if (r.written === undefined) continue;
    const relative = !r.written.includes("://");
    if (!relative && !moves) continue;
    const base = r.fromRoot ? "res://" : folderOf(where(r.from));
    if (relative && joinRes(base, r.written) === where(r.target)) continue;
    const to = relative ? relativeRes(base, where(r.target)) : where(r.target);
    const list = edits.get(r.from) ?? [];
    list.push({ line: r.line, from: r.written, to });
    edits.set(r.from, list);
  }
  if (binary.length) {
    const files = [...new Set(binary)];
    fail(
      `${listed(files)} ${files.length === 1 ? "is a binary file that loads" : "are binary files that load"} a moved file by path only; open and save ${files.length === 1 ? "it" : "them"} in the editor first (that stores the uid), or move the file in the editor's FileSystem dock.`,
    );
  }
  return edits;
}

/** Text edits that point references at moved files, at their paths after the move. */
function referenceEdits(
  index: ProjectIndex,
  src: string,
  dst: string,
  folder: boolean,
  inside: (p: string) => boolean,
  where: (p: string) => string,
) {
  const lineEdits = writtenEdits(index, inside, where);
  const edits: Array<{ path: string; content: string; base: string }> = [];
  for (const file of index.all) {
    const e = ext(file);
    if (!REF_EXTS.has(e) && e !== "import") continue;
    const text = index.cache.get(file);
    const own = lineEdits.get(file);
    if (!text || (!own && !text.includes(src))) continue;
    const lines = text.split("\n");
    for (const edit of own ?? []) {
      // The quoted path, with a "*" (autoload) or "::" (sub-resource) around it.
      const quoted = new RegExp(`(["']\\*?)${escapeRe(edit.from)}(?=(?:::[^"']*)?["'])`);
      lines[edit.line - 1] = lines[edit.line - 1]!.replace(quoted, (_m, open: string) => `${open}${edit.to}`);
    }
    const next = movePaths(lines.join("\n"), src, dst, folder);
    if (next !== text) edits.push({ path: where(file), content: next, base: text });
  }
  return edits;
}

/**
 * Moves or renames a file or folder with its .uid/.import sidecars and rewrites every res:// path
 * that pointed at it, as one change (SafeFiles.moveMany). uid:// references keep working because
 * the uid moves with the file.
 */
export async function move(ctx: Ctx, from: string, to: string): Promise<Record<string, unknown>> {
  const src = ctx.project.normalize(from).replace(/\/$/, "");
  let dst = ctx.project.normalize(to).replace(/\/$/, "");
  const srcAbs = ctx.project.abs(src);
  if (!existsSync(srcAbs)) fail(`${src} does not exist.`);
  if (src === "res://project.godot" || src === "res:/") fail(`${src} cannot be moved.`);
  if (to.endsWith("/") || (existsSync(ctx.project.abs(dst)) && statSync(ctx.project.abs(dst)).isDirectory()))
    dst = `${dst}/${src.slice(src.lastIndexOf("/") + 1)}`;
  if (existsSync(ctx.project.abs(dst))) fail(`${dst} already exists; pick another name or delete it first.`);
  const folder = statSync(srcAbs).isDirectory();
  if (folder && dst.startsWith(`${src}/`)) fail(`Cannot move ${src} into itself.`);
  const index = new ProjectIndex(ctx.project);
  const inside = (p: string) =>
    folder ? p.startsWith(`${src}/`) : p === src || p === `${src}.uid` || p === `${src}.import`;
  const where = (p: string) => (inside(p) ? dst + p.slice(src.length) : p);
  const moving = folder ? everyFile(srcAbs).map((a) => ctx.project.res(a)) : index.all.filter(inside);
  if (!folder && !moving.includes(src)) moving.unshift(src);
  const edits = referenceEdits(index, src, dst, folder, inside, where);
  const { tabs, current } = await sceneTabs(ctx, (path) => moving.includes(path), "move", edits);
  const closed: string[] = [];
  let moved = false;
  try {
    for (const scene of tabs) {
      await ctx.editor.call("editor.close", { scene });
      closed.push(scene);
    }
    await ctx.files.moveMany(
      moving.map((file) => ({ from: file, to: where(file) })),
      edits,
    );
    moved = true;
  } finally {
    // files.changed starts a scan. Let Godot index new folders before it loads the tabs' dependencies.
    if (closed.length) await ctx.files.settle();
    if (closed.length && current && !closed.includes(current)) closed.push(current);
    for (const path of closed) {
      const scene = moved ? where(path) : path;
      // The disk operation is final. A failed reopen must not hide its result or skip other tabs.
      await ctx.editor.call("editor.open", { scene, reopened_from: path }).catch((error: Error) => {
        callScope.getStore()?.warnings.push(`Reopen ${scene} in the editor: ${error.message}`);
      });
    }
  }
  if (folder) removeEmptyDirs(srcAbs);
  const uid = index.pathToUid.get(src);
  return {
    moved: folder ? `${src}/ → ${dst}/ (${moving.length} files)` : `${src} → ${dst}`,
    updated: edits.map((e) => e.path).filter((p) => !p.endsWith(".import")),
    ...(uid ? { uid } : {}),
  };
}

/** Every file below a folder, hidden ones included (a folder move must take everything). */
function everyFile(abs: string): string[] {
  return readdirSync(abs, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? everyFile(`${abs}/${e.name}`) : [`${abs}/${e.name}`],
  );
}

/**
 * Deletes files and folders (with the .uid/.import of each file) as one change. References from
 * outside the set block it unless `force`; references between files of the set do not.
 */
export async function remove(ctx: Ctx, paths: string[], force = false): Promise<Record<string, unknown>> {
  const index = new ProjectIndex(ctx.project);
  const set = deleteSet(ctx, index, paths);
  // A path inside a folder that is deleted too goes with that folder.
  const roots = [...new Set(set.roots)].filter(
    (r) => !set.roots.some((o) => o !== r && o.endsWith("/") && r.startsWith(o)),
  );
  const users = index.usagesOf(set.inside);
  const groups = groupRefs(users, roots.length === 1 ? roots[0] : undefined);
  if (users.length && !force) {
    const what = roots.length === 1 ? `${roots[0]!.replace(/\/$/, "")} is` : `These ${roots.length} paths are`;
    fail(
      `${what} used by ${users.length} reference(s) in ${groups.size} file(s): ${usesSentence(groups)}; pass force: true to delete anyway, or see godot_deps impact.`,
    );
  }
  // What an unreadable binary file uses is unknown: it may use these.
  const unread = index.unread.filter((f) => !set.inside(f));
  if (unread.length && !force) {
    fail(
      `${listed(unread)} ${unread.length === 1 ? "is a binary file" : "are binary files"} whose references could not be read, so ${unread.length === 1 ? "it" : "they"} may use what this deletes; pass force: true to delete anyway.`,
    );
  }
  const targets: string[] = [];
  let files = 0;
  let sidecars = 0;
  for (const root of roots) {
    if (root.endsWith("/")) {
      const all = everyFile(ctx.project.abs(root));
      files += all.length;
      sidecars += all.filter((a) => isSidecar(a)).length;
      targets.push(root.slice(0, -1));
      continue;
    }
    // A sidecar passed along with its file is deleted once.
    for (const file of [root, `${root}.uid`, `${root}.import`]) {
      if (targets.includes(file) || (file !== root && !existsSync(ctx.project.abs(file)))) continue;
      targets.push(file);
      files++;
      if (isSidecar(file)) sidecars++;
    }
  }
  const { tabs: closed } = await sceneTabs(ctx, (p) => targets.some((t) => p === t || p.startsWith(`${t}/`)), "delete");
  for (const scene of closed) await ctx.editor.call("editor.close", { scene });
  await ctx.files.deleteMany(targets);
  const folders = roots.some((r) => r.endsWith("/"));
  return {
    deleted: targets.map((t) => (roots.includes(`${t}/`) ? `${t}/` : t)),
    ...(folders ? { files, sidecars } : {}),
    ...(closed.length ? { closed } : {}),
    ...(users.length ? { broken: usesObject(groups, 20) } : {}),
  };
}

/** Check reference edits too, before closing any tab and losing its undo history. */
async function sceneTabs(
  ctx: Ctx,
  affected: (path: string) => boolean,
  action: "move" | "delete",
  rewrites: { path: string }[] = [],
) {
  const scenes = ctx.editor.running
    ? await ctx.editor.call<Array<{ path: string; dirty: boolean; current: boolean }>>("editor.open_scenes")
    : [];
  const current = scenes.find((s) => s.current)?.path;
  const canClose = versionAtLeast((ctx.editor.info?.godot_version ?? "").replace(/[^\d.].*$/, ""), "4.5.0");
  const touched = scenes.filter((s) => affected(s.path) || rewrites.some((edit) => edit.path === s.path));
  const dirty = touched.filter((s) => s.dirty).map((s) => s.path);
  if (dirty.length)
    fail(
      `${listed(dirty)} ${dirty.length === 1 ? "is" : "are"} open in the editor with unsaved changes; save or discard ${dirty.length === 1 ? "it" : "them"} (godot_editor close {discard: true}), then ${action}.`,
    );
  // Reloading a rewritten scene in place while its dependencies move can leave stale
  // instances or crash Godot 4.6. Reopen it from disk with the moved tabs when possible.
  const open = canClose ? touched : touched.filter((s) => affected(s.path));
  const one = open.length === 1;
  if (open.length && !canClose)
    fail(
      `${listed(open.map((s) => s.path))} ${one ? "is" : "are"} open in the editor; close ${one ? "its tab" : "their tabs"} first, then ${action}.`,
    );
  const tabs = open.sort((a, b) => Number(a.current) - Number(b.current)).map((s) => s.path);
  return { tabs, current };
}

/** Brings back files deleted by the server (with sidecars, or a folder's files) from the session backups. */
export async function restore(ctx: Ctx, paths: string[]): Promise<Record<string, unknown>> {
  const list = paths.map((p) => ctx.project.normalize(p).replace(/\/$/, ""));
  const { restored, kept } = await ctx.files.restore(list);
  return {
    restored: capped(restored, 50),
    ...(restored.length > 50 ? { total: restored.length } : {}),
    ...(kept.length ? { kept } : {}),
  };
}

export function usages(ctx: Ctx, paths: string[]): Record<string, unknown> {
  const index = new ProjectIndex(ctx.project);
  const targets = new Set(
    paths.map((path) => {
      const target = path.startsWith("uid://") ? index.resolve(path) : ctx.project.normalize(path).replace(/\/$/, "");
      return target || fail(`No file has ${path}; run godot_uid {action: "check"}.`);
    }),
  );
  const gone = [...targets].filter((target) => !index.exists(target));
  if (gone.length) fail(`${listed(gone)} ${gone.length === 1 ? "does" : "do"} not exist.`);
  // Several long lists would make the answer too large.
  const cap = targets.size === 1 ? 100 : 20;
  const found = [...targets].map((target) => {
    const folder = statSync(ctx.project.abs(target)).isDirectory();
    const refs = index.usages(folder ? `${target}/` : target);
    const groups = groupRefs(refs, folder ? undefined : target);
    return {
      path: folder ? `${target}/` : target,
      ...(folder ? {} : { uid: index.pathToUid.get(target) ?? null }),
      used_by: usesObject(groups, cap),
      ...(groups.size > cap ? { files: groups.size } : {}),
      total: refs.length,
    };
  });
  return found.length === 1 ? found[0]! : { usages: found };
}
