import { existsSync, readFileSync } from "node:fs";
import type { Ctx } from "../context.ts";
import { fail } from "../errors.ts";
import { codeMask, outline, scriptTemplate, stubBody, type Template } from "./gdscript.ts";
import { folderOf, groupRefs, joinRes, ProjectIndex, usesObject } from "./refs.ts";
import { walk } from "./scan.ts";

function scriptPath(ctx: Ctx, path: string): string {
  const res = ctx.project.normalize(path);
  if (!/\.(gd|cs|gdshader|gdshaderinc)$/.test(res)) fail(`${res} is not a script; pass a .gd file.`);
  return res;
}

/** Current text without refreshing the remembered hash, so external edits still block the write. */
function current(ctx: Ctx, res: string): string {
  const abs = ctx.project.abs(res);
  if (!existsSync(abs)) fail(`${res} does not exist; create it with godot_script {action: "create"}.`);
  return readFileSync(abs, "utf8");
}

export function read(ctx: Ctx, path: string, start?: number, end?: number): Record<string, unknown> {
  const res = scriptPath(ctx, path);
  if (!existsSync(ctx.project.abs(res))) fail(`${res} does not exist.`);
  const lines = ctx.files.read(res).split("\n");
  if (lines.at(-1) === "") lines.pop();
  const from = Math.max(1, start ?? 1);
  const to = Math.min(lines.length, end ?? lines.length);
  const width = String(to).length;
  const text = lines
    .slice(from - 1, to)
    .map((l, i) => `${String(from + i).padStart(width)}  ${l}`)
    .join("\n");
  return { path: res, lines: lines.length, text };
}

/** class_name → "res://path.gd" (with "< Base" when it extends something). */
export function classIndex(ctx: Ctx): Map<string, { path: string; extends: string | null }> {
  const out = new Map<string, { path: string; extends: string | null }>();
  for (const file of walk(ctx.project).filter((f) => f.endsWith(".gd"))) {
    const text = readFileSync(ctx.project.abs(file), "utf8");
    if (!/^(@\w+\s+)*class_name\s/m.test(text)) continue;
    const o = outline(text);
    if (o.class_name && !out.has(o.class_name)) out.set(o.class_name, { path: file, extends: o.extends });
  }
  return out;
}

export function classes(ctx: Ctx, pattern?: string, limit = 200): Record<string, unknown> {
  let re: RegExp | undefined;
  try {
    re = pattern ? new RegExp(pattern, "i") : undefined;
  } catch (error) {
    fail(`Invalid regex ${JSON.stringify(pattern)}: ${(error as Error).message}.`);
  }
  const all = [...classIndex(ctx)].filter(([name]) => !re || re.test(name)).sort(([a], [b]) => a.localeCompare(b));
  return {
    classes: Object.fromEntries(
      all.slice(0, limit).map(([name, c]) => [name, c.extends ? `${c.path} < ${c.extends}` : c.path]),
    ),
    total: all.length,
  };
}

export function scriptOutline(ctx: Ctx, path: string): Record<string, unknown> {
  const res = scriptPath(ctx, path);
  const o = outline(current(ctx, res));
  return {
    path: res,
    ...(o.class_name ? { class_name: o.class_name } : {}),
    extends: o.extends,
    ...(o.tool ? { tool: true } : {}),
    signals: o.signals,
    exports: o.exports,
    methods: o.methods,
  };
}

export async function create(
  ctx: Ctx,
  path: string,
  t: Template & { text?: string },
): Promise<Record<string, unknown>> {
  const res = scriptPath(ctx, path);
  if (existsSync(ctx.project.abs(res))) fail(`${res} already exists; use patch or write to change it.`);
  if (t.class_name) {
    if (!/^[A-Z]\w*$/.test(t.class_name)) fail(`class_name "${t.class_name}" should be PascalCase, like PlayerStats.`);
    const taken = classIndex(ctx).get(t.class_name);
    if (taken) fail(`class_name ${t.class_name} is already used by ${taken.path}; pick another name.`);
  }
  let text = t.text ?? scriptTemplate(t);
  // Full text without its own header still gets the extends/class_name/@tool that were asked for.
  if (t.text !== undefined && t.extends && !/^extends\s/m.test(text)) {
    const header = [
      t.tool ? "@tool" : "",
      t.class_name ? `class_name ${t.class_name}` : "",
      `extends ${t.extends}`,
    ].filter(Boolean);
    text = `${header.join("\n")}\n\n\n${text.replace(/^\n+/, "")}`;
  }
  await ctx.files.write(res, text);
  return { created: res, lines: text.split("\n").length - 1 };
}

export async function patch(
  ctx: Ctx,
  a: { path: string; search?: string; replace?: string; start?: number; end?: number; text?: string },
): Promise<Record<string, unknown>> {
  const res = scriptPath(ctx, a.path);
  const before = current(ctx, res);
  let after: string;
  let where: string;
  if (a.search !== undefined) {
    if (a.replace === undefined) fail("Pass replace together with search.");
    if (!a.search) fail("search must not be empty.");
    const hits: number[] = [];
    for (let i = before.indexOf(a.search); i >= 0; i = before.indexOf(a.search, i + 1)) hits.push(i);
    const lineOf = (i: number) => before.slice(0, i).split("\n").length;
    if (!hits.length)
      fail(
        `search text not found in ${res}; read the file again (godot_script read) and copy the exact text, tabs included.`,
      );
    if (hits.length > 1)
      fail(
        `search text matches ${hits.length} times in ${res} (lines ${[...new Set(hits.map(lineOf))].join(", ")}); include more surrounding lines to make it unique.`,
      );
    after = before.slice(0, hits[0]) + a.replace + before.slice(hits[0]! + a.search.length);
    const first = lineOf(hits[0]!);
    where = `lines ${first}-${first + a.replace.split("\n").length - 1}`;
  } else if (a.start !== undefined) {
    if (a.text === undefined) fail("Pass text together with start/end (empty text deletes the lines).");
    const lines = before.split("\n");
    const trailing = lines.at(-1) === "";
    if (trailing) lines.pop();
    const end = a.end ?? a.start;
    if (a.start < 1 || a.start > lines.length + 1 || end < a.start - 1 || end > lines.length) {
      fail(`Line range ${a.start}-${end} is outside ${res} (1-${lines.length}); end = start - 1 inserts before start.`);
    }
    const replacement = a.text === "" ? [] : a.text.replace(/\n$/, "").split("\n");
    lines.splice(a.start - 1, end - a.start + 1, ...replacement);
    after = lines.join("\n") + (trailing ? "\n" : "");
    where = replacement.length ? `lines ${a.start}-${a.start + replacement.length - 1}` : `deleted ${a.start}-${end}`;
  } else {
    fail("Pass search and replace, or start (and end) with text.");
  }
  if (after === before) fail("The patch changes nothing; check search/replace.");
  await ctx.files.write(res, after);
  return { path: res, changed: where, lines: after.split("\n").length - (after.endsWith("\n") ? 1 : 0) };
}

/** Where one function sits: its doc comments and annotations, signature and body (0-based lines). */
interface FunctionSpan {
  name: string;
  /** First line of its ## doc comments and annotations (its signature line when it has none). */
  start: number;
  signature: number;
  /** Last line of the signature (a long parameter list spans several). */
  head: number;
  /** Last line of the body. */
  end: number;
  indent: string;
}

const indentOf = (line: string) => /^\s*/.exec(line)![0];

/** The functions named `name` in a script, top level first. */
export function findFunctions(source: string, name: string): FunctionSpan[] {
  const lines = source.split("\n");
  const mask = codeMask(source).split("\n");
  const out: FunctionSpan[] = [];
  const sig = new RegExp(`^(\\s*)(?:static\\s+)?func\\s+${name}\\s*\\(`);
  for (let i = 0; i < lines.length; i++) {
    const m = sig.exec(mask[i]!);
    if (!m) continue;
    const indent = m[1]!;
    let head = i;
    let depth = 0;
    for (; head < lines.length; head++) {
      depth += (mask[head]!.match(/[([{]/g)?.length ?? 0) - (mask[head]!.match(/[)\]}]/g)?.length ?? 0);
      if (depth <= 0 && /:/.test(mask[head]!.slice(head === i ? mask[head]!.indexOf("(") : 0))) break;
    }
    let end = head;
    // A one-line function (func f() -> void: pass) has its body on the signature line.
    if (/:\s*$/.test(mask[head]!.trimEnd())) {
      for (let j = head + 1; j < lines.length; j++) {
        const code = mask[j]!;
        if (!code.trim()) continue;
        if (indentOf(lines[j]!).length <= indent.length) break;
        end = j;
      }
    }
    let start = i;
    // Doc comments and annotations on lines of their own (not `@export var` above it).
    while (start > 0 && /^\s*(##|@\w+(\(.*\))?\s*$)/.test(lines[start - 1]!) && indentOf(lines[start - 1]!) === indent)
      start--;
    out.push({ name, start, signature: i, head, end, indent });
  }
  return out.sort((a, b) => a.indent.length - b.indent.length);
}

/** @GlobalScope enums, which a return type names like a class. */
const GLOBAL_ENUMS = new Set([
  "Side",
  "Corner",
  "Orientation",
  "ClockDirection",
  "HorizontalAlignment",
  "VerticalAlignment",
  "InlineAlignment",
  "EulerOrder",
  "Key",
  "KeyModifierMask",
  "KeyLocation",
  "MouseButton",
  "MouseButtonMask",
  "JoyButton",
  "JoyAxis",
  "MIDIMessage",
  "Error",
  "PropertyHint",
  "PropertyUsageFlags",
  "MethodFlags",
]);

/**
 * A body that parses for a function returning `type` in script `res`. An enum (of the script, a
 * class it extends, a project script, an engine class or @GlobalScope) cannot be null: it gets
 * `0 as Type`; a class gets null.
 */
function autoStub(index: ProjectIndex, res: string, source: string, type: string): string {
  const body = stubBody(type);
  if (body !== "return null") return body;
  if (type === "Error") return "return OK";
  if (GLOBAL_ENUMS.has(type) || type === "Variant.Type" || type === "Variant.Operator") return `return 0 as ${type}`;
  const parts = type.split(".");
  const classes = index.classNames();
  const declares = (text: string, kind: string, name = parts.at(-1)!) =>
    new RegExp(`^\\s*${kind}\\s+${name}\\b`, "m").test(codeMask(text));
  // A script a file names by path (relative to its folder) or uid.
  const fileOf = (from: string, written: string) =>
    written.includes("://") ? index.resolve(written) : joinRes(folderOf(from), written);
  // The script and the scripts it extends.
  const texts = [source];
  for (let ext = outline(source).extends, at = res; ext && texts.length < 10;) {
    const file = /^["']/.test(ext) ? fileOf(at, ext.slice(1, -1)) : classes.get(ext);
    const text = file ? index.cache.get(file) : null;
    if (!file || !text) break;
    texts.push(text);
    at = file;
    ext = outline(text).extends;
  }
  if (parts.length === 1) return texts.some((t) => declares(t, "enum")) ? `return 0 as ${type}` : body;
  // X.Y: X is a project class, an autoload, or a script preloaded into a constant (const X = preload("…")).
  const alias = new RegExp(`^const\\s+${parts[0]}\\b[^=\\n]*=\\s*preload\\(\\s*["']([^"']+)["']`, "m").exec(
    source,
  )?.[1];
  const owner = classes.get(parts[0]!) ?? index.autoloads().get(parts[0]!) ?? (alias ? fileOf(res, alias) : undefined);
  if (owner) return declares(index.cache.get(owner) ?? "", "enum") ? `return 0 as ${type}` : body;
  if (texts.some((t) => declares(t, "class", parts[0]!)))
    return texts.some((t) => declares(t, "enum")) ? `return 0 as ${type}` : body;
  // Otherwise X is an engine class, whose only named types are enums (Node.ProcessMode).
  return `return 0 as ${type}`;
}

/** The whitespace one level of the script's indentation adds: its first indented line's. */
function indentUnit(source: string): string {
  return /^([ \t]+)\S/m.exec(codeMask(source))?.[1] ?? "\t";
}

/**
 * Comments out or removes functions by name, with their ## docs and annotations. With `stub`, the
 * signature stays with that body ("auto": one that parses for its return type), so callers still parse.
 */
export async function editFunctions(
  ctx: Ctx,
  a: { path: string; functions: string[]; stub?: string },
  mode: "comment_out" | "remove",
): Promise<Record<string, unknown>> {
  const res = scriptPath(ctx, a.path);
  if (!res.endsWith(".gd")) fail(`${res} is not a GDScript file.`);
  const before = current(ctx, res);
  const spans: FunctionSpan[] = [];
  const missing: string[] = [];
  for (const name of new Set(a.functions)) {
    if (!/^\w+$/.test(name)) fail(`"${name}" is not a function name.`);
    const found = findFunctions(before, name);
    if (!found.length) missing.push(name);
    else if (found.length > 1 && found[1]!.indent.length === found[0]!.indent.length)
      fail(`${res} declares ${name} ${found.length} times; edit it with patch.`);
    else spans.push(found[0]!);
  }
  if (missing.length) fail(`${res} has no function ${missing.join(", ")}; see godot_script {action: "outline"}.`);
  const lines = before.split("\n");
  const changed: Record<string, string> = {};
  let index: ProjectIndex | undefined;
  // Bottom up, so earlier spans keep their line numbers.
  for (const s of spans.sort((x, y) => y.start - x.start)) {
    const body = lines.slice(s.head + 1, s.end + 1);
    const signature = lines.slice(s.start, s.head + 1);
    let stub: string[] = [];
    if (a.stub !== undefined) {
      const code = signature
        .slice(s.signature - s.start)
        .map((l) => codeMask(l))
        .join(" ");
      const type = /\)\s*->\s*([^:]+?)\s*:/.exec(code)?.[1] ?? "void";
      const text = a.stub === "auto" ? autoStub((index ??= new ProjectIndex(ctx.project)), res, before, type) : a.stub;
      // A one-line function keeps its signature up to the colon.
      if (s.head === s.end && !/:\s*$/.test(codeMask(lines[s.head]!).trimEnd())) {
        const cut = codeMask(lines[s.head]!).lastIndexOf(":");
        signature[signature.length - 1] = lines[s.head]!.slice(0, cut + 1);
      }
      // The body's own indentation, or one more level of the script's (tabs or spaces).
      const first = body.find((l) => l.trim());
      const inner = first ? /^[ \t]*/.exec(first)![0] : s.indent + indentUnit(before);
      stub = text.split("\n").map((l) => `${inner}${l}`);
    }
    const comment = (l: string) => (l.trim() ? `# ${l}` : l);
    let replacement: string[];
    if (a.stub !== undefined)
      replacement = [...signature, ...stub, ...(mode === "comment_out" ? body.map(comment) : [])];
    else replacement = mode === "comment_out" ? lines.slice(s.start, s.end + 1).map(comment) : [];
    let from = s.start;
    let to = s.end;
    if (!replacement.length) {
      // Drop the blank lines that separated it from what follows, or (at the end) from what precedes.
      while (to + 1 < lines.length && !lines[to + 1]!.trim()) to++;
      if (to + 1 >= lines.length) while (from > 0 && !lines[from - 1]!.trim()) from--;
    }
    lines.splice(from, to - from + 1, ...replacement);
    changed[s.name] = `lines ${s.start + 1}-${s.end + 1}`;
  }
  let after = lines.join("\n");
  if (before.endsWith("\n") && !after.endsWith("\n")) after += "\n";
  await ctx.files.write(res, after);
  return {
    path: res,
    [mode === "remove" ? "removed" : "commented_out"]: changed,
    lines: after.split("\n").length - (after.endsWith("\n") ? 1 : 0),
  };
}

/**
 * Code (not comments or strings) that uses class_names, grouped by file: `names`, or every class a
 * script under folder `path` declares (or declared, for a folder the server deleted). Uses inside
 * that folder do not count.
 */
export function classUses(ctx: Ctx, a: { names?: string[]; path?: string; limit?: number }): Record<string, unknown> {
  const index = new ProjectIndex(ctx.project);
  const declared = index.classNames();
  const names = new Set(a.names ?? []);
  let inside = (_p: string) => false;
  if (a.path) {
    const res = ctx.project.normalize(a.path).replace(/\/$/, "");
    inside = (p) => p === res || p.startsWith(`${res}/`);
    const found = [...declared].filter(([, p]) => inside(p)).map(([n]) => n);
    for (const f of existsSync(ctx.project.abs(res))
      ? []
      : ctx.files.deletedFiles(res).filter((d) => d.path.endsWith(".gd"))) {
      const cls = outline(readFileSync(f.abs, "utf8")).class_name;
      if (cls) found.push(cls);
    }
    if (!found.length) fail(`No script under ${res} declares a class_name; pass names instead.`);
    found.forEach((n) => names.add(n));
  }
  if (!names.size) fail("Pass names (class_names), or path: a folder whose declared classes to look for.");
  const gone = new Map([...names].filter((n) => !declared.has(n)).map((n) => [n, `(${n})`]));
  const refs = index.nameUses(gone).filter((r) => names.has(r.name!.split(".")[0]!) && !inside(r.from));
  const used = new Set(refs.map((r) => r.name!.split(".")[0]!));
  const groups = groupRefs(refs);
  return {
    classes: names.size,
    used_by: usesObject(groups, a.limit ?? 100),
    total: refs.length,
    ...([...names].some((n) => !used.has(n)) ? { unused: [...names].filter((n) => !used.has(n)).sort() } : {}),
  };
}
