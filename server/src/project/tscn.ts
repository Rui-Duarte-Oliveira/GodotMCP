import { balanced } from "./cfg.ts";

/** Godot text scene/resource (.tscn/.tres) sections with line positions, for in-place edits. */

export interface Prop {
  key: string;
  value: string;
  /** 0-based first and last line. */
  line: number;
  end: number;
}

export interface Section {
  tag: string;
  attrs: Record<string, string>;
  /** 0-based header line. */
  line: number;
  props: Prop[];
}

/** Parses `key=value key2="v"` header attributes; values keep their literal text (quotes removed for strings). */
export function parseAttrs(text: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  let i = 0;
  while (i < text.length) {
    const m = /^\s*([\w/]+)= */.exec(text.slice(i));
    if (!m) break;
    i += m[0].length;
    let j = i;
    let depth = 0;
    let inString = false;
    for (; j < text.length; j++) {
      const c = text[j];
      if (inString) {
        if (c === "\\") j++;
        else if (c === '"') inString = false;
        continue;
      }
      if (c === '"') inString = true;
      else if ("([{".includes(c!)) depth++;
      else if (")]}".includes(c!)) depth--;
      else if (c === " " && depth === 0) break;
    }
    const raw = text.slice(i, j);
    attrs[m[1]!] = /^"(.*)"$/s.test(raw) ? raw.slice(1, -1).replace(/\\(.)/g, "$1") : raw;
    i = j;
  }
  return attrs;
}

export function parseSections(text: string): Section[] {
  const lines = text.split("\n");
  const out: Section[] = [];
  let current: Section | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const header = /^\[(\w+)(.*)\]\s*$/.exec(line);
    if (header) {
      current = { tag: header[1]!, attrs: parseAttrs(header[2]!.trim()), line: i, props: [] };
      out.push(current);
      continue;
    }
    const kv = /^([^\s=;][^=]*?) = (.*)$/.exec(line);
    if (!kv || !current) continue;
    let value = kv[2]!;
    let end = i;
    while (!balanced(value) && end + 1 < lines.length) {
      end++;
      value += `\n${lines[end]}`;
    }
    current.props.push({ key: kv[1]!, value, line: i, end });
    i = end;
  }
  return out;
}

/** Node path of a [node] section relative to the scene root ("." for the root). */
export function nodePath(section: Section): string {
  const parent = section.attrs.parent;
  if (parent === undefined) return ".";
  return parent === "." ? section.attrs.name! : `${parent}/${section.attrs.name}`;
}

/** ext_resource id → {path, uid, type}. */
export function extResources(sections: Section[]): Map<string, { path?: string; uid?: string; type?: string }> {
  const map = new Map<string, { path?: string; uid?: string; type?: string }>();
  for (const s of sections) {
    if (s.tag === "ext_resource" && s.attrs.id)
      map.set(s.attrs.id, { path: s.attrs.path, uid: s.attrs.uid, type: s.attrs.type });
  }
  return map;
}

/** Id inside `ExtResource("id")` / `SubResource("id")`. */
export function resourceId(value: string | undefined, kind = "ExtResource"): string | undefined {
  return value ? new RegExp(`${kind}\\(\\s*"([^"]+)"\\s*\\)`).exec(value)?.[1] : undefined;
}

/** Sets a header attribute on the given line, keeping the rest of the line. */
export function setAttr(line: string, key: string, value: string): string {
  const quoted = `${key}="${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  const re = new RegExp(`\\b${key}="(?:[^"\\\\]|\\\\.)*"`);
  if (re.test(line)) return line.replace(re, () => quoted);
  return line.replace(/\]\s*$/, ` ${quoted}]`);
}

export function removeAttr(line: string, key: string): string {
  return line.replace(new RegExp(` ${key}="(?:[^"\\\\]|\\\\.)*"`), "");
}
