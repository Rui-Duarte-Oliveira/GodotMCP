import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Ctx } from "../context.ts";
import { fail } from "../errors.ts";
import { renameConnections } from "../project/connections.ts";
import { codeMask } from "../project/gdscript.ts";
import { escapeRe, ProjectIndex } from "../project/refs.ts";
import { languageServer, syncFiles, syncProject } from "./connect.ts";
import { projectFiles } from "./walk.ts";

/** Where the agent points: a script and a 1-based line, plus a column or the text to point at. */
export interface Spot {
  path: string;
  /** Without it, `symbol`'s first occurrence. */
  line?: number;
  column?: number;
  symbol?: string;
}

interface Range {
  start: { line: number; character: number };
  end: { line: number; character: number };
}
interface Location {
  uri: string;
  range: Range;
}
interface DocSymbol {
  name: string;
  kind: number;
  detail?: string;
  range: Range;
  selectionRange?: Range;
  children?: DocSymbol[];
}

const KINDS: Record<number, string> = {
  5: "class",
  6: "method",
  7: "property",
  8: "field",
  10: "enum",
  12: "function",
  13: "variable",
  14: "constant",
  22: "enum_member",
  24: "signal",
};

/** Resolves a spot to an absolute path and a 0-based LSP position; the file is synced first. */
async function position(ctx: Ctx, spot: Spot) {
  const abs = ctx.project.abs(spot.path);
  let text: string;
  try {
    text = readFileSync(abs, "utf8");
  } catch {
    fail(`Script ${spot.path} does not exist.`);
  }
  const lines = text.split("\n");
  let character: number;
  if (spot.line === undefined) {
    // A symbol alone points at its first occurrence in code (usually its declaration).
    if (spot.symbol === undefined)
      fail("Give line (1-based) with column or symbol, or symbol alone for its first occurrence.");
    const mask = codeMask(text).split("\n");
    const first = mask.findIndex((l) => wordAt(l, spot.symbol!) >= 0);
    if (first < 0) fail(`"${spot.symbol}" does not occur in the code of ${spot.path}.`);
    spot.line = first + 1;
    character = wordAt(mask[first]!, spot.symbol);
  } else {
    const lineText = lines[spot.line - 1];
    if (lineText === undefined) fail(`${spot.path} has ${lines.length} lines; line ${spot.line} is out of range.`);
    if (spot.symbol !== undefined) {
      character = findWord(lineText, spot.symbol);
      if (character < 0)
        fail(`"${spot.symbol}" is not on line ${spot.line} of ${spot.path}: ${lineText.trim().slice(0, 80)}`);
    } else if (spot.column !== undefined) {
      character = spot.column - 1;
    } else {
      fail("Give column (1-based) or symbol (the text on that line to point at).");
    }
  }
  const client = await languageServer(ctx);
  await syncProject(ctx, client);
  return {
    client,
    params: { textDocument: { uri: pathToFileURL(abs).href }, position: { line: spot.line - 1, character } },
  };
}

/** Index of `word` as a whole identifier on the line, or -1. */
function wordAt(line: string, word: string): number {
  return new RegExp(`(?<![A-Za-z0-9_])${escapeRe(word)}(?![A-Za-z0-9_])`).exec(line)?.index ?? -1;
}

/** Index of `word` as a whole identifier on the line, else as plain text. */
function findWord(line: string, word: string): number {
  const at = wordAt(line, word);
  return at >= 0 ? at : line.indexOf(word);
}

function where(ctx: Ctx, loc: Location): { path: string; line: number; column: number } {
  let path: string;
  try {
    path = ctx.project.res(fileURLToPath(loc.uri));
  } catch {
    path = loc.uri;
  }
  return { path, line: loc.range.start.line + 1, column: loc.range.start.character + 1 };
}

function asLocations(result: unknown): Location[] {
  if (!result) return [];
  const list = (Array.isArray(result) ? result : [result]) as Array<
    Location & { targetUri?: string; targetSelectionRange?: Range; targetRange?: Range }
  >;
  return list
    .map((l) => (l.targetUri ? { uri: l.targetUri, range: l.targetSelectionRange ?? l.targetRange } : l))
    .filter((l): l is Location => Boolean(l?.uri && l.range));
}

export async function symbols(ctx: Ctx, path: string): Promise<unknown> {
  const abs = ctx.project.abs(path);
  const client = await languageServer(ctx);
  await syncFiles(ctx, client, [abs]);
  const result = await client.request<DocSymbol[]>("textDocument/documentSymbol", {
    textDocument: { uri: pathToFileURL(abs).href },
  });
  // Godot wraps a script's members in one class symbol named after the file.
  const top = result?.length === 1 && result[0]!.kind === 5 ? (result[0]!.children ?? []) : (result ?? []);
  return { symbols: top.map(compactSymbol) };
}

function compactSymbol(s: DocSymbol): Record<string, unknown> {
  return {
    name: s.name,
    kind: KINDS[s.kind] ?? String(s.kind),
    line: (s.selectionRange ?? s.range).start.line + 1,
    ...(s.detail ? { detail: s.detail } : {}),
    ...(s.children?.length ? { children: s.children.map(compactSymbol) } : {}),
  };
}

export async function hover(ctx: Ctx, spot: Spot): Promise<unknown> {
  const { client, params } = await position(ctx, spot);
  const result = await client.request<{
    contents?: string | { value?: string } | Array<string | { value?: string }>;
  } | null>("textDocument/hover", params);
  const contents = result?.contents;
  const text =
    typeof contents === "string"
      ? contents
      : Array.isArray(contents)
        ? contents.map((c) => (typeof c === "string" ? c : (c.value ?? c))).join("\n")
        : contents?.value;
  if (!text) fail(`Nothing to describe at ${spot.path}:${spot.line}; point at an identifier.`);
  // Drop Godot's markdown link to the defining file; keep the readable text.
  return {
    text: String(text)
      .replace(/\[([^\]]+)\]\(file:[^)]*\)/g, "$1")
      .trim(),
  };
}

export async function definition(ctx: Ctx, spot: Spot): Promise<unknown> {
  const { client, params } = await position(ctx, spot);
  const locations = asLocations(await client.request("textDocument/definition", params));
  if (!locations.length)
    fail(`No definition found at ${spot.path}:${spot.line}; point at a name declared in GDScript.`);
  const found = locations.map((l) => where(ctx, l));
  return found.length === 1 ? found[0] : { definitions: found };
}

export async function references(ctx: Ctx, spot: Spot, limit = 100): Promise<unknown> {
  const { client, params } = await position(ctx, spot);
  const locations = asLocations(
    await client.request("textDocument/references", { ...params, context: { includeDeclaration: true } }),
  );
  const masks = new Map<string, string[]>();
  const refs = locations
    .filter(({ uri, range }) => {
      let lines = masks.get(uri);
      if (!lines) {
        const path = ctx.project.res(fileURLToPath(uri));
        lines = codeMask(readFileSync(ctx.project.abs(path), "utf8")).split("\n");
        masks.set(uri, lines);
      }
      return inCode(lines, range);
    })
    .map((l) => where(ctx, l));
  return { count: refs.length, refs: refs.slice(0, limit) };
}

/** Godot can include the identifier in comments and even inside diagnostic strings. */
function inCode(lines: string[], range: Range): boolean {
  const { line, character } = range.start;
  return /[^\s'"]/.test(lines[line]?.[character] ?? "");
}

/** What precedes the name in the declaration of a script's own method (an inner class's is indented). */
const METHOD = /^(?:@\w+(?:\([^)]*\))?\s+)*(?:static\s+)?func\s+$/;

export async function rename(ctx: Ctx, spot: Spot, newName: string, apply: boolean): Promise<unknown> {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(newName)) fail(`"${newName}" is not a valid GDScript identifier.`);
  const { client, params } = await position(ctx, spot);
  const result = await client.request<{
    changes?: Record<string, Array<{ range: Range; newText: string }>>;
    documentChanges?: Array<{ textDocument: { uri: string }; edits: Array<{ range: Range; newText: string }> }>;
  } | null>("textDocument/rename", { ...params, newName });
  const changes: Record<string, Array<{ range: Range; newText: string }>> = { ...(result?.changes ?? {}) };
  for (const dc of result?.documentChanges ?? []) changes[dc.textDocument.uri] = dc.edits;
  const uris = Object.keys(changes);
  const edits: Record<string, Array<{ line: number; column: number }>> = {};
  const files: Array<{ path: string; content: string; base?: string }> = [];
  const declaring = new Set<string>();
  let old = "";
  for (const uri of uris) {
    const abs = fileURLToPath(uri);
    const res = ctx.project.res(abs);
    const text = apply ? ctx.files.readForEdit(res) : readFileSync(ctx.project.abs(res), "utf8");
    const lines = codeMask(text).split("\n");
    const list = changes[uri]!.filter((e) => inCode(lines, e.range));
    if (!list.length) continue;
    edits[res] = list.map((e) => ({ line: e.range.start.line + 1, column: e.range.start.character + 1 }));
    if (apply) files.push({ path: res, content: applyEdits(text, list) });
    const declaration = list.find((e) => METHOD.test(lines[e.range.start.line]!.slice(0, e.range.start.character)));
    if (declaration) {
      declaring.add(res);
      const { start, end } = declaration.range;
      old = lines[start.line]!.slice(start.character, end.character);
    }
  }
  if (!Object.keys(edits).length)
    fail(`Nothing to rename at ${spot.path}:${spot.line}; point at a name declared in GDScript.`);
  const scripts = Object.keys(edits);
  const scenes = declaring.size
    ? renameConnections(new ProjectIndex(ctx.project), declaring, old, newName)
    : { edits: [], warnings: [] };
  for (const { path, base, content, spots } of scenes.edits) {
    edits[path] = spots;
    files.push({ path, base, content });
  }
  const warnings = scenes.warnings.length ? { warnings: scenes.warnings.slice(0, 20) } : {};
  if (!apply) return { name: newName, edits, applied: false, ...warnings };
  await ctx.files.writeMany(files);
  await syncFiles(
    ctx,
    client,
    scripts.map((path) => ctx.project.abs(path)),
  );
  return { name: newName, changed: files.map((f) => f.path), count: Object.values(edits).flat().length, ...warnings };
}

/** Applies LSP text edits (0-based line/character ranges) to a text. Exported for unit tests. */
export function applyEdits(text: string, edits: Array<{ range: Range; newText: string }>): string {
  const lines = text.split("\n");
  const offsets: number[] = [];
  let at = 0;
  for (const line of lines) {
    offsets.push(at);
    at += line.length + 1;
  }
  const offset = (p: { line: number; character: number }) => (offsets[p.line] ?? text.length) + p.character;
  const sorted = [...edits].sort((a, b) => offset(b.range.start) - offset(a.range.start));
  let out = text;
  for (const e of sorted) out = out.slice(0, offset(e.range.start)) + e.newText + out.slice(offset(e.range.end));
  return out;
}

export async function completion(ctx: Ctx, spot: Spot, limit = 50): Promise<unknown> {
  const { client, params } = await position(ctx, spot);
  const result = await client.request<Array<{ label: string }> | { items?: Array<{ label: string }> } | null>(
    "textDocument/completion",
    { ...params, context: { triggerKind: 1 } },
  );
  const items: Array<{ label: string }> = Array.isArray(result) ? result : (result?.items ?? []);
  return { count: items.length, items: items.slice(0, limit).map((i) => i.label) };
}

/** Godot's server has no workspace/symbol; search every script's document symbols instead. */
export async function workspaceSymbols(ctx: Ctx, query: string, limit = 50): Promise<unknown> {
  const client = await languageServer(ctx);
  await syncProject(ctx, client);
  const needle = query.toLowerCase();
  const found: Array<Record<string, unknown>> = [];
  for (const abs of projectFiles(ctx.project.root, [".gd"])) {
    const result = await client.request<DocSymbol[]>("textDocument/documentSymbol", {
      textDocument: { uri: pathToFileURL(abs).href },
    });
    const visit = (list: DocSymbol[], container: string) => {
      for (const s of list) {
        const isFile = s.kind === 5 && s.name.endsWith(".gd");
        if (!isFile && s.name.toLowerCase().includes(needle)) {
          found.push({
            name: container ? `${container}.${s.name}` : s.name,
            kind: KINDS[s.kind] ?? String(s.kind),
            path: ctx.project.res(abs),
            line: (s.selectionRange ?? s.range).start.line + 1,
          });
        }
        if (s.children) visit(s.children, isFile ? "" : s.name);
      }
    };
    visit(result ?? [], "");
  }
  return { count: found.length, symbols: found.slice(0, limit) };
}
