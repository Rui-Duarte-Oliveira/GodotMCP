import { existsSync, readFileSync } from "node:fs";
import type { Ctx } from "../context.ts";
import { fail } from "../errors.ts";
import { getCfg, packedStrings, parsePackedStrings } from "../project/cfg.ts";
import { escapeRe } from "../project/refs.ts";
import { ext, walk } from "../project/scan.ts";
import { nodePath, parseSections } from "../project/tscn.ts";
import { reimportFiles, setProjectSettings } from "./import.ts";

/** One CSV record with the text span it occupies, so edits keep every other byte. */
export interface Row {
  start: number;
  end: number;
  fields: string[];
  raw: string[];
}

export interface Csv {
  text: string;
  delimiter: string;
  newline: string;
  rows: Row[];
}

const DELIMITERS = [",", ";", "\t"];

/** Parses CSV the way Godot's importer reads it (quotes doubled inside quoted fields). */
export function parseCsv(text: string, delimiter = ","): Csv {
  const rows: Row[] = [];
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  let i = 0;
  while (i < text.length) {
    const start = i;
    const fields: string[] = [];
    const raw: string[] = [];
    for (;;) {
      const fieldStart = i;
      let value = "";
      if (text[i] === '"') {
        i++;
        while (i < text.length) {
          if (text[i] === '"') {
            if (text[i + 1] === '"') {
              value += '"';
              i += 2;
              continue;
            }
            i++;
            break;
          }
          value += text[i++];
        }
      }
      // Text after a closing quote belongs to the field too.
      while (i < text.length && text[i] !== delimiter && text[i] !== "\n" && text[i] !== "\r") value += text[i++];
      fields.push(value);
      raw.push(text.slice(fieldStart, i));
      if (text[i] !== delimiter) break;
      i++;
    }
    const end = i;
    if (text[i] === "\r") i++;
    if (text[i] === "\n") i++;
    if (!(fields.length === 1 && fields[0] === "")) rows.push({ start, end, fields, raw });
  }
  return { text, delimiter, newline, rows };
}

export function quoteField(value: string, delimiter: string): string {
  return /["\r\n]/.test(value) || value.includes(delimiter) || value !== value.trim()
    ? `"${value.replace(/"/g, '""')}"`
    : value;
}

/** Locale columns (header cells after the key column; Godot skips columns starting with "_"). */
export function locales(csv: Csv): string[] {
  return (csv.rows[0]?.fields.slice(1) ?? []).filter((l) => l && !l.startsWith("_"));
}

export interface CsvFile {
  path: string;
  csv: Csv;
}

/** Translation CSVs of the project (importer csv_translation), or the given one. */
export function translationCsvs(ctx: Ctx, path?: string): CsvFile[] {
  const paths = path
    ? [ctx.project.normalize(path)]
    : walk(ctx.project).filter(
        (p) => ext(p) === "csv" && /importer="csv_translation"/.test(readIfExists(ctx, `${p}.import`)),
      );
  if (!paths.length) fail("The project has no translation CSV (a .csv imported as csv_translation); pass path.");
  return paths.map((p) => {
    const imp = readIfExists(ctx, `${p}.import`);
    const delimiter = DELIMITERS[Number(getCfg(imp, "params", "delimiter") ?? 0)] ?? ",";
    return { path: p, csv: parseCsv(ctx.files.read(p), delimiter) };
  });
}

function readIfExists(ctx: Ctx, path: string): string {
  const abs = ctx.project.abs(path);
  return existsSync(abs) ? readFileSync(abs, "utf8") : "";
}

/** The single CSV a write goes to. */
export function oneCsv(ctx: Ctx, path?: string): CsvFile {
  const all = translationCsvs(ctx, path);
  if (all.length > 1)
    fail(`The project has ${all.length} translation CSVs (${all.map((c) => c.path).join(", ")}); pass path.`);
  return all[0]!;
}

export function entries(file: CsvFile): Array<Record<string, string>> {
  const locs = file.csv.rows[0]?.fields ?? [];
  return file.csv.rows.slice(1).map((r) => {
    const e: Record<string, string> = { key: r.fields[0] ?? "" };
    for (let c = 1; c < locs.length; c++) if (locs[c] && !locs[c]!.startsWith("_")) e[locs[c]!] = r.fields[c] ?? "";
    return e;
  });
}

/** Rewrite just the affected records, keeping quoting and newlines elsewhere. */
export function setKeys(file: CsvFile, changes: { name: string; values: Record<string, string> }[]) {
  const { csv } = file;
  const header = csv.rows[0]?.fields ?? [];
  // Godot skips columns starting with "_", but their notes can be edited like a translation.
  const columns = header.slice(1);
  const pending = new Map<string, Record<string, string>>();
  for (const { name, values } of changes) {
    if (!name.trim() || /[\r\n]/.test(name)) fail("name must be a non-empty single-line key.");
    if (pending.has(name)) fail(`Duplicate key "${name}"; combine its translations in one entry.`);
    if (!Object.keys(values).length) fail(`Pass at least one translation for "${name}".`);
    for (const loc of Object.keys(values))
      if (!columns.includes(loc))
        fail(`${file.path} has no locale "${loc}"; locales: ${locales(csv).join(", ")} (add one with add_locale).`);
    pending.set(name, values);
  }
  let text = "";
  let at = 0;
  for (const row of csv.rows.slice(1)) {
    const key = row.fields[0]!;
    const values = pending.get(key);
    if (!values) continue;
    const cells = header.map((loc, c) =>
      c > 0 && Object.hasOwn(values, loc) ? quoteField(values[loc]!, csv.delimiter) : (row.raw[c] ?? ""),
    );
    text += csv.text.slice(at, row.start) + cells.join(csv.delimiter);
    at = row.end;
    pending.delete(key);
  }
  text += csv.text.slice(at);
  if (pending.size && text && !text.endsWith("\n")) text += csv.newline;
  for (const [key, values] of pending) {
    text +=
      header.map((loc, c) => quoteField(c === 0 ? key : (values[loc] ?? ""), csv.delimiter)).join(csv.delimiter) +
      csv.newline;
  }
  return { text, added: pending.size };
}

export function removeKey(file: CsvFile, key: string): string {
  const row = file.csv.rows.slice(1).find((r) => r.fields[0] === key);
  if (!row) fail(`Key "${key}" is not in ${file.path}.`);
  let end = row.end;
  if (file.csv.text[end] === "\r") end++;
  if (file.csv.text[end] === "\n") end++;
  return file.csv.text.slice(0, row.start) + file.csv.text.slice(end);
}

/**
 * Appends a locale column to every record, filled with the texts of locale `from` as placeholders
 * (Godot ignores a locale without any text).
 */
export function addColumn(file: CsvFile, locale: string, from: string): string {
  const { csv } = file;
  const header = csv.rows[0]?.fields ?? [];
  if (header.includes(locale)) fail(`${file.path} already has locale "${locale}".`);
  const source = header.indexOf(from);
  if (source < 1) fail(`${file.path} has no locale "${from}" to copy from; locales: ${locales(csv).join(", ")}.`);
  let out = "";
  let pos = 0;
  csv.rows.forEach((r, i) => {
    out +=
      csv.text.slice(pos, r.end) +
      csv.delimiter +
      (i === 0 ? quoteField(locale, csv.delimiter) : (r.raw[source] ?? ""));
    pos = r.end;
  });
  return out + csv.text.slice(pos);
}

/** Where a key is used: res://file:line. */
export interface Use {
  key: string;
  at: string;
}

const CODE_CALL = /\b(?:tr|tr_n|atr|atr_n|translate|translate_plural)\(\s*&?"((?:[^"\\]|\\.)+)"/g;
const SCENE_TEXT_PROPS = new Set(["text", "tooltip_text", "placeholder_text", "title"]);
/** Scene texts that look like translation keys (MENU_PLAY, ui.play.button). */
const KEY_LIKE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$|^[a-z][a-z0-9]*(?:\.[a-z0-9_]+)+$/;

/** Keys referenced by tr()-style calls in scripts and by key-like texts of auto-translated scene nodes. */
export function usedKeys(ctx: Ctx): Use[] {
  const out: Use[] = [];
  for (const file of walk(ctx.project)) {
    if (file.startsWith("res://addons/godot_mcp/")) continue;
    const e = ext(file);
    if (e === "gd" || e === "cs") {
      const lines = readFileSync(ctx.project.abs(file), "utf8").split("\n");
      lines.forEach((line, i) => {
        if (/^\s*#/.test(line)) return;
        for (const m of line.matchAll(CODE_CALL)) out.push({ key: m[1]!, at: `${file}:${i + 1}` });
      });
    } else if (e === "tscn") {
      for (const s of parseSections(readFileSync(ctx.project.abs(file), "utf8"))) {
        if (s.tag !== "node") continue;
        const off = s.props.some(
          (p) =>
            (p.key === "auto_translate_mode" && p.value.trim() === "2") ||
            (p.key === "auto_translate" && p.value.trim() === "false"),
        );
        if (off) continue;
        for (const p of s.props) {
          if (!SCENE_TEXT_PROPS.has(p.key)) continue;
          const m = /^"((?:[^"\\]|\\.)*)"$/.exec(p.value.trim());
          if (m && KEY_LIKE.test(m[1]!)) out.push({ key: m[1]!, at: `${file}:${nodePath(s)}` });
        }
      }
    }
  }
  return out;
}

/** Keys used but not defined in any translation CSV. */
export function missingKeys(ctx: Ctx, path?: string): Array<{ key: string; at: string[] }> {
  const defined = new Set(translationCsvs(ctx, path).flatMap((f) => f.csv.rows.slice(1).map((r) => r.fields[0])));
  const out = new Map<string, string[]>();
  for (const u of usedKeys(ctx)) {
    if (defined.has(u.key)) continue;
    out.set(u.key, [...(out.get(u.key) ?? []), u.at]);
  }
  return [...out].map(([key, at]) => ({ key, at }));
}

/** CSV keys that no script, scene or resource mentions. */
export function unusedKeys(ctx: Ctx, path?: string): Array<{ key: string; file: string }> {
  const texts = walk(ctx.project)
    .filter(
      (f) => ["gd", "cs", "tscn", "tres", "json", "cfg"].includes(ext(f)) && !f.startsWith("res://addons/godot_mcp/"),
    )
    .map((f) => readFileSync(ctx.project.abs(f), "utf8"))
    .join("\n");
  const out: Array<{ key: string; file: string }> = [];
  for (const f of translationCsvs(ctx, path)) {
    for (const r of f.csv.rows.slice(1)) {
      const key = r.fields[0] ?? "";
      if (!key) continue;
      const re = new RegExp(`(^|[^A-Za-z0-9_.])${escapeRe(key)}($|[^A-Za-z0-9_])`);
      if (!re.test(texts)) out.push({ key, file: f.path });
    }
  }
  return out;
}

/** The .translation file the importer writes for a CSV and locale. */
export function translationPath(csvPath: string, locale: string): string {
  return `${csvPath.replace(/\.csv$/i, "")}.${locale}.translation`;
}

/** Adds the locale column, reimports, and registers the new .translation in project settings. */
export async function addLocale(
  ctx: Ctx,
  path: string | undefined,
  locale: string,
  from?: string,
): Promise<Record<string, unknown>> {
  if (!/^[a-z]{2,3}(?:_[A-Za-z0-9]{2,8})*$/.test(locale))
    fail(`"${locale}" is not a locale code like es, es_MX or tl_PH.`);
  const file = oneCsv(ctx, path);
  const source = from ?? locales(file.csv)[0] ?? "";
  await ctx.files.write(file.path, addColumn(file, locale, source));
  const imported = await reimportFiles(ctx, [file.path]);
  const translation = translationPath(file.path, locale);
  if (!existsSync(ctx.project.abs(translation)))
    fail(`Reimporting ${file.path} did not create ${translation}; check the editor Output.`);
  const current = parsePackedStrings(
    getCfg(ctx.project.projectGodotText(), "internationalization", "locale/translations"),
  );
  if (!current.includes(translation)) {
    await setProjectSettings(
      ctx,
      { "internationalization/locale/translations": packedStrings([...current, translation]) },
      `add locale ${locale}`,
    );
  }
  return {
    changed: [`${file.path}:${locale}`, "res://project.godot:internationalization/locale/translations"],
    copied_from: source,
    translation,
    ...imported,
  };
}
