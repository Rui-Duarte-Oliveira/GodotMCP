/**
 * Search over the bundled Godot manual (docs-data/manual/<4.x>/, reStructuredText from godot-docs,
 * CC BY 3.0). Pages are split into sections and ranked with BM25; titles weigh more than body text.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { payloadRoot } from "../assets.ts";
import { fail } from "../errors.ts";

/** A function, so that loading this module unpacks nothing. */
export function docsData(): string {
  return join(payloadRoot(), "docs-data");
}

interface Section {
  page: string;
  slug: string;
  pageTitle: string;
  title: string;
  text: string;
  terms: Map<string, number>;
  length: number;
}

interface Manual {
  version: string;
  sections: Section[];
  df: Map<string, number>;
  avgLength: number;
}

const manuals = new Map<string, Manual>();

export function manualVersions(): string[] {
  const dir = join(docsData(), "manual");
  return existsSync(dir) ? readdirSync(dir).sort() : [];
}

/** The bundled manual closest to an engine version ("4.7.2" → "4.7"; "4.4.1" → "4.6"). */
export function pickManual(engineVersion: string): string {
  const versions = manualVersions();
  if (!versions.length) fail(`The bundled manual is missing from ${docsData()}; reinstall godot-mcp.`);
  const minor = engineVersion.split(".").slice(0, 2).join(".");
  if (versions.includes(minor)) return minor;
  const n = Number(minor.split(".")[1]);
  return versions.reduce((best, v) =>
    Math.abs(Number(v.split(".")[1]) - n) < Math.abs(Number(best.split(".")[1]) - n) ? v : best,
  );
}

export function slug(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/** Lower-case words with a light suffix stem, so "exported" and "exports" match "export". */
function tokenize(text: string): string[] {
  const words = text.toLowerCase().match(/[a-z0-9_@]+/g) ?? [];
  return words.filter((w) => w.length > 1).map(stem);
}

function stem(word: string): string {
  if (word.length <= 4 || /[0-9_@]/.test(word)) return word;
  for (const suffix of ["ing", "ed", "es", "s"]) {
    if (word.endsWith(suffix) && word.length - suffix.length >= 4) return word.slice(0, -suffix.length);
  }
  return word;
}

/** RST to readable text: roles, links and directives reduced to their content. */
function cleanRst(text: string): string {
  return text
    .replace(/:(?:ref|doc|kbd|abbr|term|menuselection|guilabel|code|file|command):`([^`<]*?)\s*(?:<[^>]*>)?`/g, "$1")
    .replace(/:(?:class|meth|member|signal|enum|const|annotation|ref)[a-z_]*:`[~!]?([^`]+)`/g, "$1")
    .replace(/`([^`<]+?)\s*<[^>]+>`__?/g, "$1")
    .replace(/``([^`]+)``/g, "`$1`")
    .replace(/^\s*\.\. (?:image|figure|video|raw|toctree|container|only|meta|highlight|rst-class|tabs)::.*$/gm, "")
    .replace(/^\s*:[a-z_-]+:.*$/gm, "")
    .replace(
      /^\s*\.\. (note|warning|tip|seealso|important|danger|caution|attention)::\s*/gm,
      (_m, k: string) => `${k.toUpperCase()}: `,
    )
    .replace(/^\s*\.\. [a-z-]+::.*$/gm, "")
    .replace(/^\s*::\s*$/gm, "")
    .replace(/::$/gm, ":")
    .replace(/^\s*\.\. _[^:]+:\s*$/gm, "")
    .replace(/^\s*\.\. \|.*$/gm, "")
    .replace(/\|([a-z_]+)\|/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (name.endsWith(".rst")) out.push(full);
  }
  return out;
}

const UNDERLINE = /^([=\-~^"'`#*+.])\1{2,}\s*$/;

function parsePage(page: string, source: string): Section[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const sections: Array<{ title: string; body: string[] }> = [];
  let pageTitle = "";
  let current: { title: string; body: string[] } | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const next = lines[i + 1];
    // Overlined titles (=== / Title / ===) and underlined ones (Title / ===).
    const over =
      UNDERLINE.test(line) && Boolean(next?.trim()) && lines[i + 2] !== undefined && UNDERLINE.test(lines[i + 2]!);
    const under =
      line.trim() !== "" &&
      !line.startsWith(" ") &&
      next !== undefined &&
      UNDERLINE.test(next) &&
      next.trim().length >= line.trim().length;
    if (over || under) {
      current = { title: (over ? next! : line).trim(), body: [] };
      sections.push(current);
      if (!pageTitle) pageTitle = current.title;
      i += over ? 2 : 1;
      continue;
    }
    if (current) current.body.push(line);
  }
  return sections
    .map((s) => {
      const text = cleanRst(s.body.join("\n"));
      const terms = new Map<string, number>();
      const tokens = [
        ...tokenize(s.title),
        ...tokenize(s.title),
        ...tokenize(s.title),
        ...tokenize(pageTitle),
        ...tokenize(text),
      ];
      for (const t of tokens) terms.set(t, (terms.get(t) ?? 0) + 1);
      return { page, slug: slug(s.title), pageTitle, title: s.title, text, terms, length: tokens.length };
    })
    .filter((s) => s.text.length > 0 || s.title === pageTitle);
}

function load(version: string): Manual {
  const cached = manuals.get(version);
  if (cached) return cached;
  const root = join(docsData(), "manual", version);
  if (!existsSync(root)) fail(`No bundled manual for ${version}; available: ${manualVersions().join(", ")}.`);
  const sections: Section[] = [];
  for (const file of walk(root)) {
    const page = relative(root, file)
      .split(sep)
      .join("/")
      .replace(/\.rst$/, "");
    sections.push(...parsePage(page, readFileSync(file, "utf8")));
  }
  const df = new Map<string, number>();
  let total = 0;
  for (const s of sections) {
    total += s.length;
    for (const t of s.terms.keys()) df.set(t, (df.get(t) ?? 0) + 1);
  }
  const manual = { version, sections, df, avgLength: total / Math.max(1, sections.length) };
  manuals.set(version, manual);
  return manual;
}

export interface ManualHit {
  path: string;
  title: string;
  snippet: string;
}

export function searchManual(version: string, query: string, limit: number): ManualHit[] {
  const manual = load(version);
  const tokens = [...new Set(tokenize(query))];
  if (!tokens.length) fail("Give a few words to search the manual for in `text`.");
  const n = manual.sections.length;
  const k1 = 1.2;
  const b = 0.75;
  const phrase = query.toLowerCase().trim();
  const scored: Array<{ s: Section; score: number }> = [];
  for (const s of manual.sections) {
    let score = 0;
    let matched = 0;
    for (const t of tokens) {
      const tf = s.terms.get(t);
      if (!tf) continue;
      matched++;
      const idf = Math.log(1 + (n - (manual.df.get(t) ?? 0) + 0.5) / ((manual.df.get(t) ?? 0) + 0.5));
      score += (idf * tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * s.length) / manual.avgLength));
    }
    if (!matched) continue;
    score *= matched / tokens.length;
    if (tokens.length > 1 && `${s.title}\n${s.text}`.toLowerCase().includes(phrase)) score *= 1.5;
    scored.push({ s, score });
  }
  return scored
    .sort((a, b2) => b2.score - a.score)
    .slice(0, limit)
    .map(({ s }) => ({
      path: s.title === s.pageTitle ? s.page : `${s.page}#${s.slug}`,
      title: s.title === s.pageTitle ? s.title : `${s.pageTitle} › ${s.title}`,
      snippet: snippet(s.text, tokens),
    }));
}

function snippet(text: string, tokens: string[]): string {
  const flat = text.replace(/\s+/g, " ");
  const lower = flat.toLowerCase();
  let at = -1;
  for (const t of tokens) {
    at = lower.indexOf(t);
    if (at >= 0) break;
  }
  const start = Math.max(0, at - 60);
  const out = flat.slice(start, start + 200);
  return `${start > 0 ? "..." : ""}${out}${start + 200 < flat.length ? "..." : ""}`;
}

/** Text of a page section ("tutorials/x/y#section") or a whole page, paginated by characters. */
export function readManual(version: string, path: string, offset: number, size: number): Record<string, unknown> {
  const manual = load(version);
  const [page, anchor] = path.replace(/\.rst$/, "").split("#");
  const sections = manual.sections.filter((s) => s.page === page);
  if (!sections.length)
    fail(`No manual page "${page}" for ${version}; find pages with godot_docs {action: "manual", text: "..."}.`);
  const chosen = anchor ? sections.filter((s) => s.slug === anchor) : sections;
  if (!chosen.length) {
    fail(
      `Page ${page} has no section "${anchor}"; sections: ${sections
        .map((s) => s.slug)
        .slice(0, 15)
        .join(", ")}.`,
    );
  }
  const text = chosen
    .map((s) => (s.title === s.pageTitle && !anchor ? `# ${s.title}\n${s.text}` : `## ${s.title}\n${s.text}`))
    .join("\n\n");
  const part = text.slice(offset, offset + size);
  return {
    path,
    version,
    text: part,
    ...(offset + size < text.length ? { next_offset: offset + size, total: text.length } : {}),
  };
}
