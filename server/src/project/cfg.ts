/**
 * Minimal editing of Godot ConfigFile text (project.godot, export_presets.cfg, *.import) that keeps
 * every other line untouched. Values are GDScript literal text, exactly as Godot writes them.
 */

interface Entry {
  section: string;
  key: string;
  /** Line index of the key and of the last line of its (possibly multi-line) value. */
  start: number;
  end: number;
  value: string;
}

export function parseCfg(text: string): Entry[] {
  const lines = text.split("\n").map((line) => line.replace(/\r$/, ""));
  const entries: Entry[] = [];
  let section = "";
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const header = /^\[([^\]]+)\]\s*$/.exec(line);
    if (header) {
      section = header[1]!;
      continue;
    }
    const kv = /^([^=;#\s][^=]*?)=(.*)$/.exec(line);
    if (!kv) continue;
    let value = kv[2]!;
    let end = i;
    while (!balanced(value) && end + 1 < lines.length) {
      end++;
      value += `\n${lines[end]}`;
    }
    entries.push({ section, key: kv[1]!, start: i, end, value });
    i = end;
  }
  return entries;
}

/** True when brackets, parens and quotes in a value literal are closed. */
export function balanced(value: string): boolean {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
  }
  return depth <= 0 && !inString;
}

export function getCfg(text: string, section: string, key: string): string | undefined {
  return parseCfg(text).find((e) => e.section === section && e.key === key)?.value;
}

export function sectionKeys(text: string, section: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of parseCfg(text)) if (e.section === section) out[e.key] = e.value;
  return out;
}

/** Sets (or with `value === undefined`, removes) a key, creating the section if needed. */
export function setCfg(text: string, section: string, key: string, value: string | undefined): string {
  // A file checked out with CRLF line ends (Git on Windows) keeps them.
  if (text.includes("\r\n")) return setCfg(text.replaceAll("\r\n", "\n"), section, key, value).replaceAll("\n", "\r\n");
  const lines = text.split("\n");
  const entry = parseCfg(text).find((e) => e.section === section && e.key === key);
  if (entry) {
    const replacement = value === undefined ? [] : [`${key}=${value}`];
    lines.splice(entry.start, entry.end - entry.start + 1, ...replacement);
    return lines.join("\n");
  }
  if (value === undefined) return text;
  const headerIndex = lines.findIndex((l) => l.trim() === `[${section}]`);
  if (headerIndex === -1) {
    while (lines.length && lines.at(-1) === "") lines.pop();
    lines.push("", `[${section}]`, "", `${key}=${value}`, "");
    return lines.join("\n");
  }
  // Insert after the last key of the section.
  let insertAt = headerIndex + 1;
  for (const e of parseCfg(text)) if (e.section === section) insertAt = e.end + 1;
  if (insertAt === headerIndex + 1 && lines[insertAt] === "") insertAt++;
  lines.splice(insertAt, 0, `${key}=${value}`);
  return lines.join("\n");
}

/** Parses a `PackedStringArray("a", "b")` literal. */
export function parsePackedStrings(value: string | undefined): string[] {
  if (!value) return [];
  return [...value.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]!.replace(/\\(.)/g, "$1"));
}

export function packedStrings(items: string[]): string {
  return `PackedStringArray(${items.map((s) => JSON.stringify(s)).join(", ")})`;
}

/** Unquotes a `"text"` literal; returns other literals unchanged. */
export function unquote(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const m = /^"((?:[^"\\]|\\.)*)"$/.exec(value.trim());
  return m ? m[1]!.replace(/\\(.)/g, "$1") : value;
}
