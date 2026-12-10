/**
 * Text-level reader for .tscn files: enough to find nodes, diff scenes and collect signal
 * connections across a project without loading anything in Godot.
 */
import { readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { projectFiles as walkFiles } from "../lsp/walk.ts";

export interface TscnNode {
  /** Path relative to the scene root; "." for the root. */
  path: string;
  name: string;
  type?: string;
  /** res:// path of the instanced scene. */
  instance?: string;
  groups: string[];
  /** Raw property text with ExtResource/SubResource references resolved. */
  props: Map<string, string>;
  /** res:// path of the attached script. */
  script?: string;
}

export interface TscnConnection {
  signal: string;
  from: string;
  to: string;
  method: string;
  flags?: string;
}

export interface TscnScene {
  /** uid="…" of the scene header, if any. */
  uid?: string;
  nodes: TscnNode[];
  connections: TscnConnection[];
}

interface Section {
  tag: string;
  attrs: Map<string, string>;
  body: Array<[string, string]>;
}

/** Index of the end of a value starting at `i`: brackets and strings balanced. */
function scanValue(s: string, i: number, stopAtSpace: boolean): number {
  let depth = 0;
  while (i < s.length) {
    const c = s[i]!;
    if (c === '"') {
      i++;
      while (i < s.length && s[i] !== '"') i += s[i] === "\\" ? 2 : 1;
      i++;
      continue;
    }
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      if (depth === 0) return i;
      depth--;
    } else if (depth === 0 && (c === "\n" || (stopAtSpace && (c === " " || c === "\t")))) return i;
    i++;
  }
  return i;
}

function sections(text: string): Section[] {
  const out: Section[] = [];
  let current: Section | undefined;
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === "\n" || c === " " || c === "\t" || c === "\r") {
      i++;
      continue;
    }
    if (c === ";") {
      i = text.indexOf("\n", i);
      if (i < 0) break;
      continue;
    }
    if (c === "[") {
      const tagEnd = text.slice(i + 1).search(/[\s\]]/) + i + 1;
      current = { tag: text.slice(i + 1, tagEnd), attrs: new Map(), body: [] };
      out.push(current);
      i = tagEnd;
      while (i < text.length && text[i] !== "]") {
        if (/\s/.test(text[i]!)) {
          i++;
          continue;
        }
        const eq = text.indexOf("=", i);
        if (eq < 0) {
          i = text.length;
          break;
        }
        // Godot writes some attributes with a space after "=" (`binds= [&"x"]`).
        let start = eq + 1;
        while (text[start] === " " || text[start] === "\t") start++;
        const end = scanValue(text, start, true);
        current.attrs.set(text.slice(i, eq).trim(), text.slice(start, end).trim());
        i = Math.max(end, i + 1);
      }
      i++;
      continue;
    }
    const eq = text.indexOf("=", i);
    const nl = text.indexOf("\n", i);
    if (eq < 0 || (nl >= 0 && nl < eq)) {
      i = nl < 0 ? text.length : nl + 1;
      continue;
    }
    const key = text.slice(i, eq).trim();
    const end = scanValue(text, eq + 1, false);
    current?.body.push([key, text.slice(eq + 1, end).trim()]);
    i = end;
  }
  return out;
}

/** Text of a quoted attribute or literal ("abc" → abc); other values unchanged. */
export function unquote(value: string): string {
  if (value.startsWith('"') && value.endsWith('"')) {
    try {
      return JSON.parse(value) as string;
    } catch {
      return value.slice(1, -1);
    }
  }
  return value;
}

export function parseTscn(text: string): TscnScene {
  const ext = new Map<string, string>();
  const sub = new Map<string, Section>();
  const scene: TscnScene = { nodes: [], connections: [] };
  const all = sections(text);
  for (const s of all) {
    if (s.tag === "gd_scene" && s.attrs.has("uid")) scene.uid = unquote(s.attrs.get("uid")!);
    if (s.tag === "ext_resource") ext.set(unquote(s.attrs.get("id") ?? ""), unquote(s.attrs.get("path") ?? ""));
    if (s.tag === "sub_resource") sub.set(unquote(s.attrs.get("id") ?? ""), s);
  }
  const resolve = (value: string, depth = 0): string =>
    value
      .replace(/ExtResource\(\s*"([^"]*)"\s*\)/g, (_m, id: string) => `preload("${ext.get(id) ?? id}")`)
      .replace(/SubResource\(\s*"([^"]*)"\s*\)/g, (_m, id: string) => {
        const res = sub.get(id);
        if (!res) return `SubResource("${id}")`;
        const type = unquote(res.attrs.get("type") ?? "Resource");
        if (depth > 2) return `${type}(…)`;
        return `${type}(${res.body.map(([k, v]) => `${k}=${resolve(v, depth + 1)}`).join(", ")})`;
      });
  for (const s of all) {
    if (s.tag === "node") {
      const name = unquote(s.attrs.get("name") ?? "");
      const parent = s.attrs.has("parent") ? unquote(s.attrs.get("parent")!) : undefined;
      const path = parent === undefined ? "." : parent === "." ? name : `${parent}/${name}`;
      const node: TscnNode = { path, name, groups: [], props: new Map() };
      if (s.attrs.has("type")) node.type = unquote(s.attrs.get("type")!);
      const instance = s.attrs.get("instance");
      if (instance) node.instance = /preload\("([^"]*)"\)/.exec(resolve(instance))?.[1];
      const groups = s.attrs.get("groups");
      if (groups) node.groups = [...groups.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]!);
      for (const [key, value] of s.body) {
        const resolved = resolve(value);
        node.props.set(key, resolved);
        if (key === "script") node.script = /preload\("([^"]*)"\)/.exec(resolved)?.[1];
      }
      scene.nodes.push(node);
    } else if (s.tag === "connection") {
      const get = (k: string) => unquote(s.attrs.get(k) ?? "");
      const c: TscnConnection = { signal: get("signal"), from: get("from"), to: get("to"), method: get("method") };
      if (s.attrs.has("flags")) c.flags = s.attrs.get("flags");
      scene.connections.push(c);
    }
  }
  return scene;
}

/** Project files with one of `exts`, as res:// paths, including files Godot skips on import. */
export function projectFiles(root: string, exts: string[]): string[] {
  return walkFiles(root, exts, { includeIgnored: true })
    .map((abs) => `res://${relative(root, abs).split(sep).join("/")}`)
    .sort();
}

/** res:// path → text for every file found, read straight from disk. */
export function readProjectFiles(root: string, exts: string[]): Array<{ path: string; text: string }> {
  return projectFiles(root, exts).map((path) => ({ path, text: readFileSync(join(root, path.slice(6)), "utf8") }));
}
