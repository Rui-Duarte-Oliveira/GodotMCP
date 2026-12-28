/** Light GDScript reading: top-level declarations, code spans outside strings/comments, templates. */

export interface Outline {
  extends: string | null;
  class_name: string | null;
  tool: boolean;
  signals: string[];
  exports: string[];
  methods: string[];
  /** Line numbers (1-based) of declarations by name, for refactors. */
  lines: Record<string, number>;
}

/** The line without its trailing comment; strings kept. */
function uncommented(line: string): string {
  const mask = codeMask(line);
  for (let k = line.indexOf("#"); k >= 0; k = line.indexOf("#", k + 1)) {
    if (!mask.slice(k).trim()) return line.slice(0, k).trimEnd();
  }
  return line;
}

/**
 * Joins a declaration that continues over several lines (open brackets). Comments are dropped
 * per line first: once joined, a `#` would hide the rest of the declaration.
 */
function joined(lines: string[], i: number): { text: string; end: number } {
  let text = uncommented(lines[i]!);
  let end = i;
  const depth = (s: string) => (s.match(/[([{]/g)?.length ?? 0) - (s.match(/[)\]}]/g)?.length ?? 0);
  while (depth(codeMask(text)) > 0 && end + 1 < lines.length) {
    end++;
    text += ` ${uncommented(lines[end]!).trim()}`;
  }
  return {
    text: text
      .replace(/\s+/g, " ")
      .replace(/\(\s+/g, "(")
      .replace(/,?\s+\)/g, ")")
      .trim(),
    end,
  };
}

/**
 * Text of `source` with string literal contents and comments replaced by spaces, keeping every
 * offset, so regexes over the result only match code. Handles """ and ''' strings across lines.
 */
export function codeMask(source: string): string {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const c = source[i]!;
    if (c === "#") {
      const nl = source.indexOf("\n", i);
      const end = nl < 0 ? source.length : nl;
      out += " ".repeat(end - i);
      i = end;
      continue;
    }
    if (c === '"' || c === "'") {
      const triple = source.startsWith(c.repeat(3), i);
      const quote = triple ? c.repeat(3) : c;
      let j = i + quote.length;
      while (j < source.length && !source.startsWith(quote, j)) {
        if (source[j] === "\\") j++;
        else if (!triple && source[j] === "\n") break;
        j++;
      }
      const end = Math.min(source.length, j + quote.length);
      out +=
        quote +
        source.slice(i + quote.length, Math.min(j, source.length)).replace(/[^\n]/g, " ") +
        (j < source.length ? quote : "");
      i = end;
      continue;
    }
    out += c;
    i++;
  }
  return out.slice(0, source.length);
}

/**
 * Line ranges (0-based, inclusive) of a script where `name` means something the script declares
 * itself: a member (the whole script), an inner class's member (that class), a parameter (its
 * function), or a local, loop or match variable (to the end of its block). `mask` is the script's
 * codeMask; `except` is a declaration line to leave out.
 */
export function shadowedLines(mask: string, name: string, except?: number): Array<[number, number]> {
  const lines = mask.split("\n");
  const indent = (i: number) => /^[ \t]*/.exec(lines[i]!)![0].length;
  // The last line of the block headed by line h, looking from line `from` on (past a signature's lines).
  const blockEnd = (h: number, from = h) => {
    let end = from;
    for (let j = from + 1; j < lines.length && (!lines[j]!.trim() || indent(j) > indent(h)); j++)
      if (lines[j]!.trim()) end = j;
    return end;
  };
  const member = new RegExp(
    `^\\s*(?:@[\\w.]+(?:\\([^)]*\\))?\\s+)*(?:static\\s+)?(?:const|var|enum|func|signal|class)\\s+${name}(?!\\w)`,
  );
  const local = new RegExp(`\\b(?:for|var)\\s+${name}(?!\\w)`);
  const param = new RegExp(`^\\s*${name}\\s*(?:$|[:=])`);
  const out: Array<[number, number]> = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (i === except) continue;
    // Parameters, also over several lines: the function's signature and body.
    const open = /\bfunc\b[^(]*\(/.exec(line);
    if (open) {
      const sig = signature(lines, i, open.index + open[0].length - 1);
      if (sig.params.split(",").some((p) => param.test(p))) {
        out.push([i, blockEnd(i, sig.end)]);
        continue;
      }
    }
    if (!line.includes(name)) continue;
    if (member.test(line)) {
      let h = i - 1;
      while (h >= 0 && (!lines[h]!.trim() || indent(h) >= indent(i))) h--;
      if (h < 0) out.push([0, lines.length - 1]);
      else if (/^\s*class\s/.test(lines[h]!)) out.push([h, blockEnd(h)]);
      else out.push([i, blockEnd(h)]);
    } else if (local.test(line)) {
      out.push([i, blockEnd(i)]);
    }
  }
  return out;
}

/** Find a typed local in the enclosing blocks, ignoring sibling blocks and other functions. */
export function localType(lines: string[], line: number, name: string): string | undefined {
  const declaration = new RegExp(`^\\s*var\\s+${name}\\s*:\\s*([\\w.]+)`);
  let indent = lines[line]!.search(/\S/);
  for (let i = line - 1; i >= 0; i--) {
    const text = lines[i]!;
    const depth = text.search(/\S/);
    if (depth < 0 || depth > indent) continue;
    if (depth === 0 || /^\s*(?:static\s+)?func\b/.test(text)) break;
    indent = depth;
    const match = declaration.exec(text);
    if (match) return match[1];
  }
  return undefined;
}

/** The parameter text of a signature whose "(" is at `open` on line `i`, and the line its ")" is on. */
function signature(lines: string[], i: number, open: number): { params: string; end: number } {
  let depth = 0;
  let text = "";
  for (let j = i; j < lines.length; j++) {
    const line = j === i ? lines[j]!.slice(open) : lines[j]!;
    for (let k = 0; k < line.length; k++) {
      if ("([{".includes(line[k]!)) depth++;
      else if (")]}".includes(line[k]!) && --depth === 0) return { params: (text + line.slice(0, k)).slice(1), end: j };
    }
    text += `${line}\n`;
  }
  return { params: text.slice(1), end: lines.length - 1 };
}

export function outline(source: string): Outline {
  const lines = source.split("\n");
  const o: Outline = { extends: null, class_name: null, tool: false, signals: [], exports: [], methods: [], lines: {} };
  let pendingExport = false;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    if (/^\s/.test(raw) || !raw.trim()) continue;
    const { text, end } = joined(lines, i);
    const line = text.replace(/\s+#.*$/, "");
    let m: RegExpExecArray | null;
    if (/^@tool\b/.test(line)) o.tool = true;
    if ((m = /^(?:@\w+\s+)*class_name\s+(\w+)(?:\s+extends\s+(.+?))?\s*$/.exec(line))) {
      o.class_name = m[1]!;
      o.lines[m[1]!] = i + 1;
      if (m[2]) o.extends = m[2].trim();
    } else if ((m = /^extends\s+(.+?)\s*$/.exec(line))) {
      o.extends = m[1]!;
    } else if ((m = /^signal\s+(\w+)\s*(\(.*\))?/.exec(line))) {
      o.signals.push(`${m[1]}${m[2] ?? ""}`);
      o.lines[m[1]!] = i + 1;
    } else if ((m = /^((?:@[\w.]+(?:\([^)]*\))?\s*)*)(?:static\s+)?var\s+(\w+)\s*(.*?)\s*(?::$|$)/.exec(line))) {
      const annotations = m[1] ?? "";
      if (pendingExport || /@export/.test(annotations)) {
        const tail = m[3]!.replace(/:\s*$/, "").replace(/\s*(set|get)\s*[:=].*$/, "");
        o.exports.push(`${m[2]}${tail ? (tail.startsWith(":") ? tail : ` ${tail}`) : ""}`.replace(/\s+/g, " "));
      }
      o.lines[m[2]!] ??= i + 1;
      pendingExport = false;
    } else if (/^@export\w*(\(.*\))?\s*$/.test(line)) {
      pendingExport = true;
      continue;
    } else if ((m = /^(static\s+)?func\s+(\w+)\s*(\(.*?\))\s*(->\s*[^:]+)?:/.exec(line))) {
      o.methods.push(`${m[1] ? "static " : ""}${m[2]}${m[3]}${m[4] ? ` ${m[4].trim()}` : ""}`);
      o.lines[m[2]!] ??= i + 1;
    } else if ((m = /^(?:const|enum)\s+(\w+)/.exec(line))) {
      o.lines[m[1]!] ??= i + 1;
    }
    if (!/^@export\w*(\(.*\))?\s*$/.test(line)) pendingExport = false;
    i = end;
  }
  return o;
}

export interface Template {
  extends?: string;
  class_name?: string;
  tool?: boolean;
  doc?: string;
  signals?: string[];
  exports?: string[];
  methods?: string[];
  ready?: boolean;
}

/** A new script in the official style-guide order, statically typed, tab-indented. */
export function scriptTemplate(t: Template): string {
  const parts: string[] = [];
  const head: string[] = [];
  if (t.tool) head.push("@tool");
  if (t.class_name) head.push(`class_name ${t.class_name}`);
  head.push(`extends ${t.extends ?? "Node"}`);
  if (t.doc) head.push(...t.doc.split("\n").map((l) => `## ${l}`));
  parts.push(head.join("\n"));
  if (t.signals?.length) parts.push(t.signals.map((s) => `signal ${s.replace(/^signal\s+/, "")}`).join("\n"));
  if (t.exports?.length)
    parts.push(t.exports.map((e) => (/^@export/.test(e) ? e : `@export var ${e.replace(/^var\s+/, "")}`)).join("\n"));
  const funcs: string[] = [];
  if (t.ready !== false && !(t.methods ?? []).some((m) => /^_ready\b/.test(m)))
    funcs.push("func _ready() -> void:\n\tpass");
  for (const m of t.methods ?? []) {
    const sig = m.replace(/^func\s+/, "").replace(/:\s*$/, "");
    const withParens = sig.includes("(") ? sig : `${sig}()`;
    const full = /->/.test(withParens) ? withParens : `${withParens} -> void`;
    funcs.push(`func ${full}:\n\t${stubBody(full.split("->").pop()!.trim())}`);
  }
  let text = parts.join("\n\n");
  if (funcs.length) text += `\n\n\n${funcs.join("\n\n\n")}`;
  return `${text}\n`;
}

const BUILTIN_TYPES =
  /^(Vector[234]i?|Rect2i?|Transform[23]D|Plane|Quaternion|AABB|Basis|Projection|Color|StringName|NodePath|RID|Callable|Signal|Packed\w+Array)$/;

/** A body that parses for a stub returning `type` (a typed function cannot just `pass`). */
export function stubBody(type: string): string {
  if (type === "void") return "pass";
  if (type === "int") return "return 0";
  if (type === "float") return "return 0.0";
  if (type === "bool") return "return false";
  if (type === "String") return 'return ""';
  if (/^Array\b/.test(type)) return "return []";
  if (/^Dictionary\b/.test(type)) return "return {}";
  if (BUILTIN_TYPES.test(type)) return `return ${type}()`;
  return "return null";
}

/** Replaces whole-word `name` in code (not in strings or comments). */
export function replaceIdentifier(source: string, name: string, to: string): { text: string; lines: number[] } {
  // $Player / %Player are node paths, not identifiers.
  const hits = [...codeMask(source).matchAll(new RegExp(`(?<![\\w$%^])${name}(?![\\w])`, "g"))].map((m) => m.index);
  if (!hits.length) return { text: source, lines: [] };
  let text = source;
  for (const at of hits.reverse()) text = text.slice(0, at) + to + text.slice(at + name.length);
  const lines = [...new Set(hits.map((at) => source.slice(0, at).split("\n").length))].sort((a, b) => a - b);
  return { text, lines };
}
