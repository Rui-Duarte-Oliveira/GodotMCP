import { randomBytes } from "node:crypto";
import { readBinaryHeader, type BinaryHeader } from "./binary.ts";
import { capped } from "./fs_helpers.ts";
import { sectionKeys } from "./cfg.ts";
import { codeMask, outline, shadowedLines } from "./gdscript.ts";
import { unquoteGodot } from "./literal.ts";
import type { Project } from "./paths.ts";
import { ext, REF_EXTS, TextCache, walk } from "./scan.ts";

/** One reference from a project text file to another file. */
export interface Ref {
  /** File that holds the reference. */
  from: string;
  /** 1-based line; 0 in a binary scene or resource. */
  line: number;
  /** Referenced res:// path (resolved through the uid when known), or the unknown uid:// text. */
  target: string;
  /** uid:// written in the reference, if any. */
  uid?: string;
  /** path="…" hint of an ext_resource line, if any. */
  hint?: string;
  /** True for ext_resource lines in scenes/resources. */
  ext?: boolean;
  /** A use by name: the class_name or autoload name, with the member used ("Sound.play"). */
  name?: string;
  /** The name is an autoload's (scripts using it still parse when the autoload's script does not). */
  autoload?: boolean;
  /** The path as written, when it is not `target` itself: relative to the file's folder, or in another case. */
  written?: string;
  /** A relative `written` path counts from res:// (load()), not from the file's folder. */
  fromRoot?: boolean;
}

export type UidSource = "sidecar" | "header" | "import" | "binary";

/** A binary scene or resource: read, never edited as text (the editor rewrites it on save). */
export function isBinary(path: string): boolean {
  return BINARY.test(path);
}

/** Godot's text form of a 63-bit resource id: base 34, digits a–y then 0–8. */
export function uidText(id: bigint): string {
  let out = "";
  do {
    const c = Number(id % 34n);
    out = (c < 25 ? String.fromCharCode(97 + c) : String.fromCharCode(48 + c - 25)) + out;
    id /= 34n;
  } while (id > 0n);
  return `uid://${out}`;
}

/** The number behind a uid:// text, the inverse of uidText. */
export function uidNumber(uid: string): bigint {
  let id = 0n;
  for (const c of uid.slice("uid://".length)) id = id * 34n + BigInt(c >= "a" ? c.charCodeAt(0) - 97 : Number(c) + 25);
  return id;
}

/** The uid an .import sidecar, or the first line of a text scene or resource, declares. */
export function declaredUid(file: string, text: string): string | undefined {
  if (file.endsWith(".import")) return /^uid="(uid:\/\/[^"]+)"/m.exec(text)?.[1];
  return /\buid="(uid:\/\/[^"]+)"/.exec(text.split("\n", 1)[0]!)?.[1];
}

export function newUid(taken?: { has(uid: string): boolean }): string {
  for (;;) {
    const id = randomBytes(8).readBigUInt64BE() & 0x7fffffffffffffffn;
    const text = uidText(id);
    if (!taken?.has(text)) return text;
  }
}

/** Strips "::SubResource" and translation-remap ":locale" suffixes from a referenced path. */
function cleanTarget(raw: string, exists: (p: string) => boolean): string {
  let path = raw.split("::")[0]!;
  if (path.startsWith("res://") && !exists(path)) {
    const colon = path.lastIndexOf(":");
    if (colon > path.lastIndexOf("/") && colon > 5) path = path.slice(0, colon);
  }
  return path;
}

const OWN_ADDON = "res://addons/godot_mcp/";
const BINARY = /\.(scn|res)$/i;
const QUOTED = /["']\*?((?:res|uid):\/\/[^"'\n]*)["']/g;
const ATTR = (name: string) => new RegExp(`\\b${name}="([^"]*)"`);
/** `#include "file"` in a shader, relative to the shader's folder unless it starts with res://. */
const INCLUDE = /^\s*#include\s+"([^"]+)"/;
/** .gdextension sections whose values name files, relative to the .gdextension's folder. */
const EXTENSION_PATHS = new Set(["icons", "libraries", "dependencies"]);
/** preload("x") and extends "x" relative to the script's folder; load("x") relative to res://. */
const SCRIPT_PATH = /\b(preload|load|extends)\b\s*\(?\s*(["'])( *)\2/dg;
const RELATIVE_PATH = /^[^"':\r\n]+\.\w+$/;

/** The folder names of a res:// path. */
function segments(path: string): string[] {
  return path
    .replace(/^res:\/\//, "")
    .split("/")
    .filter(Boolean);
}

/** `rel` (a/b, ./a, ../a) seen from folder `dir` (res://x/y), as a res:// path. */
export function joinRes(dir: string, rel: string): string {
  const parts = segments(dir);
  for (const seg of rel.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg && seg !== ".") parts.push(seg);
  }
  return `res://${parts.join("/")}`;
}

export function folderOf(path: string): string {
  return path.slice(0, path.lastIndexOf("/") + 1);
}

/** A quoted extends path is relative to the declaring script unless it names a path or UID in full. */
export function basePath(index: ProjectIndex, from: string, quoted: string): string | undefined {
  const path = quoted.slice(1, -1);
  return path.includes("://") ? index.resolve(path) : joinRes(folderOf(from), path);
}

/** The relative path (a/b, ../a) from folder `dir` to res:// path `to`. */
export function relativeRes(dir: string, to: string): string {
  const from = segments(dir);
  const parts = segments(to);
  let same = 0;
  while (same < from.length && same < parts.length - 1 && from[same] === parts[same]) same++;
  return [...from.slice(same).map(() => ".."), ...parts.slice(same)].join("/");
}

/**
 * Index of one project: files, uids (from .uid sidecars, scene/resource headers and .import files)
 * and references between files. Built per operation; cheap enough for thousands of files.
 */
export class ProjectIndex {
  readonly project: Project;
  readonly cache: TextCache;
  /** Every file except .import/.uid sidecars. */
  readonly files: string[];
  readonly all: string[];
  readonly uidToPaths = new Map<string, string[]>();
  readonly pathToUid = new Map<string, string>();
  readonly uidSource = new Map<string, UidSource>();
  private fileSet: Set<string>;
  private refsCache = new Map<string, Ref[]>();

  constructor(project: Project) {
    this.project = project;
    this.cache = new TextCache(project);
    this.all = walk(project, "res://", true);
    this.files = this.all.filter((f) => !/\.(import|uid)$/.test(f));
    this.fileSet = new Set(this.all);
    for (const file of this.all) this.lower.set(file.toLowerCase(), file);
    for (const file of this.all) {
      if (file.endsWith(".uid")) {
        const owner = file.slice(0, -4);
        const uid = (this.cache.get(file) ?? "").trim();
        if (uid.startsWith("uid://")) this.addUid(uid, owner, "sidecar");
      } else if (file.endsWith(".import")) {
        const uid = declaredUid(file, this.cache.get(file) ?? "");
        if (uid) this.addUid(uid, file.slice(0, -7), "import");
      } else if (/\.(tscn|tres)$/.test(file)) {
        const uid = declaredUid(file, this.cache.get(file) ?? "");
        if (uid) this.addUid(uid, file, "header");
      } else if (BINARY.test(file)) {
        const header = readBinaryHeader(project.abs(file));
        if (!header) this.unread.push(file);
        else {
          this.binaries.set(file, header);
          if (header.uid !== undefined) this.addUid(uidText(header.uid), file, "binary");
        }
      }
    }
  }

  /** Headers of the binary scenes and resources. */
  private binaries = new Map<string, BinaryHeader>();
  /** Binary scenes and resources whose references could not be read. */
  readonly unread: string[] = [];
  /** Every file by its lowercase path. */
  private lower = new Map<string, string>();

  /** `path` as spelled on disk: on Windows and macOS Godot opens res://a.tres for res://A.tres. */
  private canonical(path: string): string {
    if (this.fileSet.has(path)) return path;
    const other = this.lower.get(path.toLowerCase());
    return other && this.cache.exists(path) ? other : path;
  }

  /** A reference by a path written in `file`: a relative one from the file's folder (or res://), spelled as on disk. */
  private pathRef(file: string, line: number, written: string, fromRoot = false, more: Partial<Ref> = {}): Ref {
    const target = this.canonical(
      written.includes("://") ? written : joinRes(fromRoot ? "res://" : folderOf(file), written),
    );
    return {
      from: file,
      line,
      target,
      ...more,
      ...(target !== written ? { written, ...(fromRoot ? { fromRoot } : {}) } : {}),
    };
  }

  private addUid(uid: string, path: string, source: UidSource): void {
    const list = this.uidToPaths.get(uid) ?? [];
    if (!list.includes(path)) list.push(path);
    this.uidToPaths.set(uid, list);
    if (!this.pathToUid.has(path)) {
      this.pathToUid.set(path, uid);
      this.uidSource.set(path, source);
    }
  }

  exists(path: string): boolean {
    return this.fileSet.has(path) || this.cache.exists(path);
  }

  /** res:// path for a res:// or uid:// reference (undefined for unknown uids). */
  resolve(ref: string): string | undefined {
    return ref.startsWith("uid://") ? this.uidToPaths.get(ref)?.[0] : ref;
  }

  /** References held by one file (empty for binary or non-reference files). */
  refsOf(file: string): Ref[] {
    const cached = this.refsCache.get(file);
    if (cached) return cached;
    const refs: Ref[] = [];
    const e = ext(file);
    // A binary file has no lines: its references are on line 0.
    for (const r of this.binaries.get(file)?.ext ?? []) {
      const uid = r.uid !== undefined ? uidText(r.uid) : undefined;
      refs.push(...this.extRefs(file, 0, r.path, uid));
    }
    const text = REF_EXTS.has(e) ? this.cache.get(file) : null;
    if (text) {
      const comment =
        e === "gd" || e === "cs" ? /^\s*(#|\/\/)/ : e === "gdshader" || e === "gdshaderinc" ? /^\s*\/\// : /^\s*;/;
      if (e === "gd") refs.push(...this.relativeScriptRefs(file, text));
      const lines = text.split("\n");
      let section = "";
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        refs.push(...this.relativeRefs(file, e, line, i + 1, section));
        if (e === "gdextension") section = /^\s*\[([^\]]+)\]/.exec(line)?.[1] ?? section;
        if (line.startsWith("[ext_resource")) {
          const uid = ATTR("uid").exec(line)?.[1] || undefined;
          const hint = ATTR("path").exec(line)?.[1];
          if (hint) refs.push(...this.extRefs(file, i + 1, hint, uid));
          else if (uid)
            refs.push({ from: file, line: i + 1, target: this.uidToPaths.get(uid)?.[0] ?? uid, uid, ext: true });
          continue;
        }
        if (!line.includes("://") || comment.test(line) || line.startsWith("[gd_")) continue;
        for (const m of line.matchAll(QUOTED)) {
          const raw = m[1]!;
          // Format strings ("res://%s", "res://{0}") are built at runtime.
          // Error messages and examples ("res://….tscn", "…\"") are not references either.
          if (raw.startsWith("res://.godot/") || /%[-\d.]*[sdfvx]|\{\w*\}|…|\\$/.test(raw)) continue;
          if (raw.startsWith("uid://")) {
            const uid = raw.split("::")[0]!;
            if (!/^uid:\/\/[a-y0-8]+$/.test(uid)) continue;
            const target = this.uidToPaths.get(uid)?.[0] ?? uid;
            if (target !== file) refs.push({ from: file, line: i + 1, target, uid });
          } else {
            const ref = this.pathRef(
              file,
              i + 1,
              cleanTarget(raw, (p) => this.exists(p)),
            );
            if (ref.target !== "res://" && ref.target !== file) refs.push(ref);
          }
        }
      }
    }
    this.refsCache.set(file, refs);
    return refs;
  }

  /**
   * References by a dependency path saved in a scene or resource (path="…", or a binary file's
   * table). The uid wins when known. A text resource's relative path counts from its folder.
   * For a binary resource Godot may save relative to the folder and load from res://, so check
   * both when there is no UID to resolve.
   */
  private extRefs(file: string, line: number, written: string, uid: string | undefined): Ref[] {
    const more: Partial<Ref> = { ...(uid ? { uid } : {}), ext: true };
    const byUid = uid ? this.uidToPaths.get(uid)?.[0] : undefined;
    const local = this.pathRef(file, line, written, false, more);
    const candidates = [local];
    if (!byUid && isBinary(file) && !written.includes("://")) {
      const root = this.pathRef(file, line, written, true, more);
      if (root.target !== local.target) candidates.push(root);
    }
    const found = candidates.filter((r) => this.fileSet.has(r.target));
    const refs = found.length ? found : [local];
    for (const r of refs) {
      r.hint = r.target;
      r.target = byUid ?? r.target;
    }
    return refs.filter((r) => r.target !== file);
  }

  /**
   * A script's preload("x") and extends "x" (from its folder) and load("x") (from res://) with a
   * relative path, also with the path on a line of its own; only those that exist count.
   */
  private relativeScriptRefs(file: string, text: string): Ref[] {
    const mask = codeMask(text);
    const refs: Ref[] = [];
    // The mask blanks comments and string contents without moving the quoted path.
    for (const m of mask.matchAll(SCRIPT_PATH)) {
      const [start, end] = m.indices![3]!;
      const written = text.slice(start, end);
      if (!RELATIVE_PATH.test(written)) continue;
      const ref = this.pathRef(file, text.slice(0, start).split("\n").length, written, m[1] === "load");
      if (this.fileSet.has(ref.target)) refs.push(ref);
    }
    return refs;
  }

  /**
   * References by relative paths in lines: a shader's `#include "x.gdshaderinc"` and the icons and
   * libraries of a .gdextension (only those that exist: a library is often built for some platforms only).
   */
  private relativeRefs(file: string, e: string, line: string, at: number, section: string): Ref[] {
    if (e === "gdshader" || e === "gdshaderinc") {
      const include = INCLUDE.exec(line)?.[1];
      return include && !include.includes("://") ? [this.pathRef(file, at, include)] : [];
    }
    if (e !== "gdextension" || !EXTENSION_PATHS.has(section) || /^\s*;/.test(line)) return [];
    return [...line.matchAll(/"([^"\n]+)"/g)]
      .map((m) => m[1]!)
      .filter((raw) => !raw.includes("://") && !/^([A-Za-z]:|\/)/.test(raw) && /\.\w+$/.test(raw))
      .map((raw) => this.pathRef(file, at, raw))
      .filter((r) => this.exists(r.target));
  }

  /** Every reference in the project (project.godot included). The godot_mcp addon itself is skipped. */
  allRefs(): Ref[] {
    return this.files.filter((f) => !f.startsWith(OWN_ADDON)).flatMap((f) => this.refsOf(f));
  }

  /**
   * References to `path` (a file, or with a trailing "/" every file in that folder): by path or
   * uid, and scripts that use a script's class_name or a file's autoload name.
   */
  usages(path: string): Ref[] {
    const folder = path.endsWith("/");
    return this.usagesOf(folder ? (p) => p.startsWith(path) : (p) => p === path);
  }

  /** References from files outside a set of files (`inside`) to files in it, by path, uid or name. */
  usagesOf(inside: (path: string) => boolean): Ref[] {
    return [...this.allRefs(), ...this.nameUses()].filter((r) => inside(r.target) && !inside(r.from));
  }

  /** Autoload name → the file it loads. */
  autoloads(): Map<string, string> {
    const entries = Object.entries(sectionKeys(this.cache.get("res://project.godot") ?? "", "autoload"));
    return new Map(entries.map(([name, value]) => [name, unquoteGodot(value).replace(/^\*/, "")]));
  }

  /** class_name → script, for every script in the project (the godot_mcp addon declares none). */
  classNames(): Map<string, string> {
    const out = new Map<string, string>();
    for (const file of this.files) {
      if (ext(file) !== "gd") continue;
      const text = this.cache.get(file) ?? "";
      if (!/^(@\w+\s+)*class_name\s/m.test(text)) continue;
      const cls = outline(text).class_name;
      if (cls && !out.has(cls)) out.set(cls, file);
    }
    return out;
  }

  private nameCache: Ref[] | undefined;

  /**
   * Every use of a script by its class_name or of a file by its autoload name, in code (not in
   * comments or strings). `extra` adds names of scripts that are gone (deleted this session).
   */
  nameUses(extra?: Map<string, string>): Ref[] {
    if (this.nameCache && !extra?.size) return this.nameCache;
    const targets = new Map<string, { path: string; autoload: boolean }>();
    for (const [name, path] of extra ?? []) targets.set(name, { path, autoload: false });
    for (const [name, path] of this.classNames()) targets.set(name, { path, autoload: false });
    for (const [name, path] of this.autoloads()) targets.set(name, { path, autoload: true });
    const refs: Ref[] = [];
    if (targets.size) {
      // Not a member (x.Name) or a node path ($Name, %Name); the member used after it is kept.
      const re = new RegExp(
        `(?<![\\w$%^.])(${[...targets.keys()].map(escapeRe).join("|")})(?!\\w)(?:\\s*\\.\\s*(\\w+))?`,
        "g",
      );
      for (const file of this.files) {
        if (ext(file) !== "gd" || file.startsWith(OWN_ADDON)) continue;
        const text = this.cache.get(file);
        if (!text) continue;
        const mask = codeMask(text);
        // Where the script declares the name itself (a local, a parameter, an inner class), it means that.
        const own = new Map<string, Array<[number, number]>>();
        const shadowed = (name: string, line: number) => {
          if (!own.has(name)) own.set(name, shadowedLines(mask, name));
          return own.get(name)!.some(([a, b]) => line >= a && line <= b);
        };
        mask.split("\n").forEach((line, i) => {
          for (const m of line.matchAll(re)) {
            const t = targets.get(m[1]!)!;
            if (t.path === file || shadowed(m[1]!, i)) continue;
            refs.push({
              from: file,
              line: i + 1,
              target: t.path,
              name: m[2] ? `${m[1]}.${m[2]}` : m[1]!,
              ...(t.autoload ? { autoload: true } : {}),
            });
          }
        });
      }
    }
    if (!extra?.size) this.nameCache = refs;
    return refs;
  }

  /** target → the references to it (by path, uid or name). */
  users(extra?: Map<string, string>): Map<string, Ref[]> {
    return Map.groupBy(
      [...this.allRefs(), ...this.nameUses(extra)].filter((r) => r.from !== r.target),
      (r) => r.target,
    );
  }

  /** The text of one line of a file (1-based). */
  lineOf(file: string, line: number): string {
    return (this.cache.get(file) ?? "").split("\n")[line - 1] ?? "";
  }

  /** True when a reference cannot be resolved to an existing file. */
  broken(ref: Ref): boolean {
    return ref.target.startsWith("uid://") || !this.exists(ref.target);
  }
}

export function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Replaces references to `from` (a file, or a folder prefix when `folder`) with `to`. */
export function movePaths(text: string, from: string, to: string, folder: boolean): string {
  if (folder) return text.replace(new RegExp(escapeRe(`${from}/`), "g"), `${to}/`);
  return text.replace(new RegExp(`${escapeRe(from)}(?![A-Za-z0-9_.\\-/])`, "g"), to);
}

export interface FileUses {
  /** How many references the file holds. */
  refs: number;
  /** Their lines (the first 20). */
  lines: number[];
  /** What they use, when it is not just the queried file by path: names ("Sound.play") or files of a folder. */
  uses?: string[];
}

/**
 * References grouped by the file that holds them, most references first. `self`: the queried file,
 * whose path is not worth repeating under uses.
 */
export function groupRefs(refs: Ref[], self?: string): Map<string, FileUses> {
  const groups = new Map<string, { lines: Set<number>; refs: number; uses: Set<string> }>();
  for (const r of refs) {
    const g = groups.get(r.from) ?? { lines: new Set<number>(), refs: 0, uses: new Set<string>() };
    g.refs++;
    g.lines.add(r.line);
    const used = r.name ?? (r.target === self ? undefined : r.target);
    if (used) g.uses.add(used);
    groups.set(r.from, g);
  }
  const sorted = [...groups].sort(([a, x], [b, y]) => y.refs - x.refs || a.localeCompare(b));
  return new Map(
    sorted.map(([file, g]) => [
      file,
      {
        refs: g.refs,
        lines: [...g.lines].sort((a, b) => a - b).slice(0, 20),
        ...(g.uses.size ? { uses: capped([...g.uses].sort(), 10) } : {}),
      },
    ]),
  );
}

/** The groups as a JSON object, capped at `cap` files. */
export function usesObject(groups: Map<string, FileUses>, cap = 100): Record<string, FileUses> {
  return Object.fromEntries([...groups].slice(0, cap));
}

/** One line per file for an error message: "res://a.gd:12, 40, 41 +17 (Sound, Sound.play)", at most 5 files. */
export function usesSentence(groups: Map<string, FileUses>): string {
  const parts = [...groups].slice(0, 5).map(([file, g]) => {
    const lines = g.lines.slice(0, 3).join(", ") + (g.refs > 3 ? ` +${g.refs - 3}` : "");
    const uses = g.uses ? ` (${g.uses.slice(0, 3).join(", ")}${g.uses.length > 3 ? ", …" : ""})` : "";
    return `${file}:${lines}${uses}`;
  });
  return parts.join("; ") + (groups.size > 5 ? `; and ${groups.size - 5} more files` : "");
}
