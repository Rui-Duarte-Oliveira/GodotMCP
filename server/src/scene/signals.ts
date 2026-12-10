/**
 * Project-wide signal graph from text: signals declared in scripts, emitted (`x.emit(`,
 * `emit_signal("x")`), and connected (scene [connection] entries and `.connect(` in code).
 */
import { parseTscn, readProjectFiles } from "./tscn.ts";

interface Entry {
  declared: string[];
  emitted: string[];
  connected: string[];
}

export interface GraphArgs {
  name?: string;
  pattern?: string;
  only?: "unconnected" | "unemitted";
  limit?: number;
  offset?: number;
}

/** The code part of a GDScript line (comment stripped, strings kept). */
function code(line: string): string {
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "#") return line.slice(0, i);
  }
  return line;
}

export function signalGraph(root: string): Map<string, Entry> {
  const graph = new Map<string, Entry>();
  const entry = (name: string) => {
    let e = graph.get(name);
    if (!e) graph.set(name, (e = { declared: [], emitted: [], connected: [] }));
    return e;
  };
  for (const file of readProjectFiles(root, [".gd"])) {
    file.text.split("\n").forEach((raw, i) => {
      const line = code(raw);
      const at = `${file.path}:${i + 1}`;
      const declared = /^\s*signal\s+(\w+)/.exec(line);
      if (declared) entry(declared[1]!).declared.push(at);
      for (const m of line.matchAll(/\b(\w+)\.emit\(/g)) entry(m[1]!).emitted.push(at);
      for (const m of line.matchAll(/\bemit_signal\(\s*&?["'](\w+)["']/g)) entry(m[1]!).emitted.push(at);
      for (const m of line.matchAll(/(?:\b(\w+)\.|(?<![\w.]))connect\(\s*(?:&?["'](\w+)["'])?/g)) {
        const name = m[2] ?? m[1];
        if (name) entry(name).connected.push(at);
      }
    });
  }
  for (const file of readProjectFiles(root, [".tscn"])) {
    let connections;
    try {
      connections = parseTscn(file.text).connections;
    } catch {
      continue;
    }
    for (const c of connections) entry(c.signal).connected.push(`${file.path} ${c.from} -> ${c.to}:${c.method}`);
  }
  return graph;
}

export function graphQuery(root: string, args: GraphArgs) {
  const graph = signalGraph(root);
  if (args.name) {
    const e = graph.get(args.name);
    if (!e) return { name: args.name, declared: [], emitted: [], connected: [] };
    return { name: args.name, ...e };
  }
  const re = args.pattern
    ? new RegExp(
        `^${args.pattern
          .replace(/[.+^${}()|[\]\\]/g, "\\$&")
          .replace(/\*/g, ".*")
          .replace(/\?/g, ".")}$`,
        "i",
      )
    : undefined;
  let declared = 0;
  let unconnected = 0;
  const rows: Array<{ name: string; declared?: string[]; emits: number; connects: number }> = [];
  for (const [name, e] of [...graph.entries()].sort((x, y) => x[0].localeCompare(y[0]))) {
    if (e.declared.length) declared++;
    if (e.declared.length && !e.connected.length) unconnected++;
    if (re && !re.test(name)) continue;
    if (args.only === "unconnected" && !(e.declared.length && !e.connected.length)) continue;
    if (args.only === "unemitted" && !(e.declared.length && !e.emitted.length)) continue;
    rows.push({
      name,
      ...(e.declared.length ? { declared: [...new Set(e.declared.map((d) => d.replace(/:\d+$/, "")))] } : {}),
      emits: e.emitted.length,
      connects: e.connected.length,
    });
  }
  const offset = args.offset ?? 0;
  const limit = args.limit ?? 40;
  const page = rows.slice(offset, offset + limit);
  return {
    declared,
    unconnected,
    total: rows.length,
    signals: page,
    ...(offset + page.length < rows.length ? { next_offset: offset + page.length } : {}),
  };
}
