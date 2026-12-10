/** Cross-scene queries on .tscn text: find nodes everywhere, diff two scenes. */
import { parseTscn, readProjectFiles, unquote, type TscnNode, type TscnScene } from "./tscn.ts";

export interface FindArgs {
  type?: string;
  name?: string;
  group?: string;
  script?: string;
  property?: string;
  value?: unknown;
  path?: string;
  limit?: number;
  offset?: number;
}

/** class_name → script path, from `class_name X` lines of every script. */
export function globalClasses(scripts: Array<{ path: string; text: string }>): Map<string, string> {
  const out = new Map<string, string>();
  for (const s of scripts) {
    const m = /^class_name\s+(\w+)/m.exec(s.text);
    if (m) out.set(m[1]!, s.path);
  }
  return out;
}

function glob(pattern: string): RegExp {
  const body = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(pattern.includes("*") || pattern.includes("?") ? `^${body}$` : body, "i");
}

/** True if the stored text of a property equals the value the agent gave. */
export function sameValue(raw: string, wanted: unknown): boolean {
  const text = typeof wanted === "string" ? wanted : JSON.stringify(wanted);
  const squash = (s: string) => s.replace(/\s+/g, "");
  if (squash(raw) === squash(text) || unquote(raw) === text) return true;
  const a = Number(raw);
  const b = Number(text);
  if (raw !== "" && text !== "" && !Number.isNaN(a) && !Number.isNaN(b)) return a === b;
  const path = /^(?:pre)?load\("([^"]*)"\)$/.exec(squash(text))?.[1] ?? (text.startsWith("res://") ? text : undefined);
  return path !== undefined && squash(raw) === `preload("${path}")`;
}

export function findNodes(root: string, args: FindArgs) {
  const classes = args.type || args.script ? globalClasses(readProjectFiles(root, [".gd"])) : new Map<string, string>();
  const nameRe = args.name ? glob(args.name) : undefined;
  const matches: Array<{ scene: string; node: string; type?: string; instance?: string }> = [];
  for (const file of readProjectFiles(root, [".tscn"])) {
    let scene: TscnScene;
    try {
      scene = parseTscn(file.text);
    } catch {
      continue;
    }
    for (const n of scene.nodes) {
      if (!nodeMatches(n, args, classes, nameRe)) continue;
      matches.push({
        scene: file.path,
        node: n.path,
        ...(n.type ? { type: n.type } : {}),
        ...(n.instance ? { instance: n.instance } : {}),
      });
    }
  }
  const offset = args.offset ?? 0;
  const limit = args.limit ?? 50;
  const page = matches.slice(offset, offset + limit);
  return {
    total: matches.length,
    nodes: page,
    ...(offset + page.length < matches.length ? { next_offset: offset + page.length } : {}),
  };
}

function nodeMatches(n: TscnNode, a: FindArgs, classes: Map<string, string>, nameRe?: RegExp): boolean {
  if (a.type && n.type !== a.type && !(n.script && classes.get(a.type) === n.script)) return false;
  if (nameRe && !nameRe.test(n.name)) return false;
  if (a.group && !n.groups.includes(a.group)) return false;
  if (a.script) {
    if (!n.script) return false;
    if (!n.script.toLowerCase().includes(a.script.toLowerCase()) && classes.get(a.script) !== n.script) return false;
  }
  if (a.path && n.instance !== a.path) return false;
  if (a.property) {
    const raw = n.props.get(a.property);
    if (raw === undefined) return false;
    if (a.value !== undefined && !sameValue(raw, a.value)) return false;
  }
  return true;
}

/** Differences from scene `a` to scene `b`: nodes added/removed, property and connection changes. */
export function diffScenes(aText: string, bText: string) {
  const a = parseTscn(aText);
  const b = parseTscn(bText);
  const aNodes = new Map(a.nodes.map((n) => [n.path, n]));
  const bNodes = new Map(b.nodes.map((n) => [n.path, n]));
  const added = b.nodes.filter((n) => !aNodes.has(n.path)).map((n) => `${n.path} (${n.type ?? n.instance ?? "?"})`);
  const removed = a.nodes.filter((n) => !bNodes.has(n.path)).map((n) => n.path);
  const changed: Record<string, Record<string, [string | null, string | null]>> = {};
  for (const [path, before] of aNodes) {
    const after = bNodes.get(path);
    if (!after) continue;
    const delta: Record<string, [string | null, string | null]> = {};
    if (before.type !== after.type) delta.type = [before.type ?? null, after.type ?? null];
    if (before.instance !== after.instance) delta.instance = [before.instance ?? null, after.instance ?? null];
    const groupsA = before.groups.join(",");
    const groupsB = after.groups.join(",");
    if (groupsA !== groupsB) delta.groups = [groupsA || null, groupsB || null];
    for (const key of new Set([...before.props.keys(), ...after.props.keys()])) {
      const va = before.props.get(key) ?? null;
      const vb = after.props.get(key) ?? null;
      if (va !== vb) delta[key] = [va, vb];
    }
    if (Object.keys(delta).length) changed[path] = delta;
  }
  const conn = (s: TscnScene) =>
    new Set(
      s.connections.map((c) => `${c.from}:${c.signal} -> ${c.to}:${c.method}${c.flags ? ` flags=${c.flags}` : ""}`),
    );
  const ca = conn(a);
  const cb = conn(b);
  const out: Record<string, unknown> = {};
  if (added.length) out.added = added;
  if (removed.length) out.removed = removed;
  if (Object.keys(changed).length) out.changed = changed;
  const connected = [...cb].filter((c) => !ca.has(c));
  const disconnected = [...ca].filter((c) => !cb.has(c));
  if (connected.length) out.connected = connected;
  if (disconnected.length) out.disconnected = disconnected;
  if (!Object.keys(out).length) out.same = true;
  return out;
}
