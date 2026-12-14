/**
 * Godot class reference for one engine version, from `godot --dump-extension-api-with-docs`
 * (the official binaries' `--doctool` XML has empty descriptions; this dump carries them).
 * Generated once per version into <user cache>/godot-mcp/docs/<version>/ and parsed on first use.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { cacheHome, enginesDir, godotVersion, isGodotBinary } from "../config.ts";
import { fail } from "../errors.ts";
import { runToEnd } from "../procs.ts";

export type MemberKind = "method" | "property" | "signal" | "constant" | "constructor" | "operator";

export interface ApiMember {
  kind: MemberKind;
  name: string;
  /** Compact GDScript-like signature: `start(time_sec: float = -1) -> void`. */
  sig: string;
  desc: string;
  /** Enum a constant belongs to. */
  enumName?: string;
  /** Methods that are a property's setter/getter (hidden from class summaries). */
  accessor?: boolean;
}

export interface ApiClass {
  name: string;
  inherits?: string;
  brief: string;
  desc: string;
  members: ApiMember[];
}

export interface Api {
  version: string;
  classes: Map<string, ApiClass>;
  /** Lower-case class name → class name. */
  lower: Map<string, string>;
}

const loaded = new Map<string, Api>();

export function cacheRoot(): string {
  return join(cacheHome(), "godot-mcp", "docs");
}

/** The API of the binary's version, generating the dump on first use. */
export async function apiFor(bin: string): Promise<Api> {
  const version = godotVersion(bin);
  const file = join(cacheRoot(), version, "extension_api.json");
  if (!loaded.has(version) && !existsSync(file)) await generate(bin, file);
  return cachedApi(version);
}

/** The parsed dump of a version already in the cache folder. */
function cachedApi(version: string): Api {
  const hit = loaded.get(version);
  if (hit) return hit;
  const api = parseApi(version, JSON.parse(readFileSync(join(cacheRoot(), version, "extension_api.json"), "utf8")));
  loaded.set(version, api);
  return api;
}

/** The API of another engine line ("4.4" or "4.4.1"): a cached dump or a binary found locally. */
export async function apiForVersion(wanted: string, currentBin: string): Promise<Api> {
  if (godotVersion(currentBin).startsWith(prefixOf(wanted))) return apiFor(currentBin);
  const cachedVersion = cachedVersions()
    .filter((v) => v.startsWith(prefixOf(wanted)))
    .sort(compareVersions)
    .at(-1);
  if (cachedVersion) return cachedApi(cachedVersion);
  const bin = findEngine(wanted, currentBin);
  if (!bin) {
    fail(`No Godot ${wanted} binary found; put one in ${enginesDir()} (or next to ${basename(currentBin)}) and retry.`);
  }
  return apiFor(bin);
}

function prefixOf(version: string): string {
  return /^\d+\.\d+$/.test(version) ? `${version}.` : version;
}

function cachedVersions(): string[] {
  const root = cacheRoot();
  if (!existsSync(root)) return [];
  return readdirSync(root).filter((v) => existsSync(join(root, v, "extension_api.json")));
}

function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

/** Looks for a Godot binary of the wanted version in the engines dir and next to the current binary. */
export function findEngine(wanted: string, currentBin: string): string | undefined {
  const dirs = [enginesDir(), dirname(currentBin), dirname(dirname(currentBin))];
  const found: Array<{ bin: string; version: string }> = [];
  const short = wanted.split(".").slice(0, 2).join(".");
  for (const dir of dirs) {
    for (const bin of executables(dir, 0)) {
      if (!basename(bin).includes(short) || /mono/i.test(bin)) continue;
      try {
        const version = godotVersion(bin);
        if (version.startsWith(prefixOf(wanted))) found.push({ bin, version });
      } catch {
        // Not a runnable Godot binary.
      }
    }
  }
  return found.sort((a, b) => compareVersions(a.version, b.version)).at(-1)?.bin;
}

function executables(dir: string, depth: number): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory() && depth < 1) out.push(...executables(full, depth + 1));
    else if (st.isFile() && isGodotBinary(name, st.mode)) out.push(full);
  }
  return out;
}

async function generate(bin: string, file: string): Promise<void> {
  const dir = dirname(file);
  const tmp = `${dir}.tmp-${process.pid}`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  const result = await runToEnd(bin, ["--headless", "--dump-extension-api-with-docs"], { cwd: tmp, timeoutMs: 180000 });
  const out = join(tmp, "extension_api.json");
  if (!existsSync(out)) {
    rmSync(tmp, { recursive: true, force: true });
    const reason = result.timedOut ? "timed out" : `exited with code ${result.code}`;
    fail(`Generating the class reference with ${basename(bin)} ${reason}; check that the binary runs headless.`);
  }
  mkdirSync(dir, { recursive: true });
  renameSync(out, file);
  rmSync(tmp, { recursive: true, force: true });
}

/** Turns Godot doc BBCode into compact plain text (GDScript examples only). */
export function plain(text: string | undefined): string {
  if (!text) return "";
  return text
    .replace(/\[csharp\][\s\S]*?\[\/csharp\]/g, "")
    .replace(/\[\/?(codeblocks|gdscript|codeblock)[^\]]*\]/g, "")
    .replace(/\[code\]([\s\S]*?)\[\/code\]/g, "`$1`")
    .replace(/\[url=[^\]]*\]([\s\S]*?)\[\/url\]/g, "$1")
    .replace(/\[method ([^\]]+)\]/g, "$1()")
    .replace(/\[(?:member|signal|constant|enum|param|annotation|theme_item|operator|constructor) ([^\]]+)\]/g, "$1")
    .replace(/\[br\]/g, "\n")
    .replace(/\[\/?(b|i|u|s|kbd|center|lb|rb|color[^\]]*|font[^\]]*)\]/g, "")
    .replace(/\[([A-Z@][A-Za-z0-9_.]*)\]/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** First sentence of a description, at most ~140 characters. */
export function brief(text: string): string {
  const first = text.split("\n")[0] ?? "";
  const m = /^(.{10,}?[.!?])(\s|$)/.exec(first);
  const s = m ? m[1]! : first;
  return s.length > 140 ? `${s.slice(0, 137)}...` : s;
}

function typeName(raw: string | undefined): string {
  if (!raw) return "void";
  if (raw.startsWith("enum::") || raw.startsWith("bitfield::")) return raw.slice(raw.indexOf("::") + 2);
  if (raw.startsWith("typedarray::")) return `Array[${raw.slice(12)}]`;
  if (raw.startsWith("typeddictionary::")) return `Dictionary[${raw.slice(17).replace(";", ", ")}]`;
  return raw;
}

interface RawArg {
  name: string;
  type: string;
  default_value?: string;
}

function args(list: RawArg[] | undefined, vararg = false): string {
  const parts = (list ?? []).map(
    (a) => `${a.name}: ${typeName(a.type)}${a.default_value !== undefined ? ` = ${a.default_value}` : ""}`,
  );
  if (vararg) parts.push("...");
  return parts.join(", ");
}

function methodSig(m: RawItem, builtin: boolean): string {
  const ret = typeName(builtin ? m.return_type : m.return_value?.type);
  const quals = [m.is_static && "static", m.is_const && "const", m.is_virtual && "virtual"].filter(Boolean);
  return `${m.name}(${args(m.arguments, m.is_vararg)}) -> ${ret}${quals.length ? ` ${quals.join(" ")}` : ""}`;
}

/** A named entry of the dump (property, signal, constant, enum value, operator). */
interface RawItem {
  name: string;
  type?: string;
  value?: unknown;
  description?: string;
  arguments?: RawArg[];
  right_type?: string;
  return_type?: string;
  is_static?: boolean;
  is_const?: boolean;
  is_virtual?: boolean;
  is_vararg?: boolean;
  return_value?: { type?: string };
  setter?: string;
  getter?: string;
}

function constant(k: RawItem, enumName?: string): ApiMember {
  return {
    kind: "constant",
    name: k.name,
    sig: `${k.name} = ${k.value}`,
    desc: plain(k.description),
    ...(enumName ? { enumName } : {}),
  };
}

function property(p: RawItem): ApiMember {
  return { kind: "property", name: p.name, sig: `${p.name}: ${typeName(p.type)}`, desc: plain(p.description) };
}

interface RawEnum {
  name: string;
  values?: RawItem[];
}
interface RawClass {
  name: string;
  inherits?: string;
  brief_description?: string;
  description?: string;
  properties?: RawItem[];
  methods?: RawItem[];
  signals?: RawItem[];
  constants?: RawItem[];
  enums?: RawEnum[];
  constructors?: RawItem[];
  members?: RawItem[];
  operators?: RawItem[];
}
interface RawApi {
  classes?: RawClass[];
  builtin_classes?: RawClass[];
  utility_functions?: RawItem[];
  singletons?: RawItem[];
  global_enums?: RawEnum[];
  global_constants?: RawItem[];
}

function enumConstants(enums: RawEnum[] | undefined): ApiMember[] {
  return (enums ?? []).flatMap((e) => (e.values ?? []).map((v: RawItem) => constant(v, e.name)));
}

export function parseApi(version: string, raw: RawApi): Api {
  const classes = new Map<string, ApiClass>();
  const add = (c: ApiClass) => classes.set(c.name, c);
  const method = (m: RawItem, builtin: boolean): ApiMember => ({
    kind: "method",
    name: m.name,
    sig: methodSig(m, builtin),
    desc: plain(m.description),
  });

  for (const c of raw.classes ?? []) {
    const accessors = new Set(
      (c.properties ?? []).flatMap((p: { setter?: string; getter?: string }) => [p.setter, p.getter]),
    );
    const members: ApiMember[] = [
      ...(c.properties ?? []).map(property),
      ...(c.methods ?? []).map((m: RawItem) => ({
        ...method(m, false),
        ...(accessors.has(m.name) ? { accessor: true } : {}),
      })),
      ...(c.signals ?? []).map((s: RawItem): ApiMember => ({
        kind: "signal",
        name: s.name,
        sig: `${s.name}(${args(s.arguments)})`,
        desc: plain(s.description),
      })),
      ...(c.constants ?? []).map((k: RawItem) => constant(k)),
      ...enumConstants(c.enums),
    ];
    add({ name: c.name, inherits: c.inherits, brief: plain(c.brief_description), desc: plain(c.description), members });
  }

  for (const c of raw.builtin_classes ?? []) {
    const members: ApiMember[] = [
      ...(c.constructors ?? []).map((k: RawItem): ApiMember => ({
        kind: "constructor",
        name: c.name,
        sig: `${c.name}(${args(k.arguments)})`,
        desc: plain(k.description),
      })),
      ...(c.members ?? []).map(property),
      ...(c.methods ?? []).map((m: RawItem) => method(m, true)),
      ...(c.constants ?? []).map((k: RawItem) => constant(k)),
      ...enumConstants(c.enums),
      ...(c.operators ?? []).map((o: RawItem): ApiMember => ({
        kind: "operator",
        name: `${o.name}${o.right_type ? ` ${o.right_type}` : ""}`,
        sig: o.right_type
          ? `${c.name} ${o.name} ${o.right_type} -> ${o.return_type}`
          : `${o.name}${c.name} -> ${o.return_type}`,
        desc: plain(o.description),
      })),
    ];
    add({ name: c.name, brief: plain(c.brief_description), desc: plain(c.description), members });
  }

  // Utility functions, global enums and singletons, like the @GlobalScope page.
  const global: ApiMember[] = [
    ...(raw.utility_functions ?? []).map((f: RawItem) => method({ ...f, is_static: false }, true)),
    ...(raw.singletons ?? []).map((s: RawItem): ApiMember => ({
      kind: "property",
      name: s.name,
      sig: `${s.name}: ${s.type}`,
      desc: "",
    })),
    ...enumConstants(raw.global_enums),
    ...(raw.global_constants ?? []).map((k: RawItem) => constant(k)),
  ];
  add({
    name: "@GlobalScope",
    brief: "Global scope constants, enums, singletons and utility functions.",
    desc: "",
    members: global,
  });

  const lower = new Map<string, string>();
  for (const name of classes.keys()) lower.set(name.toLowerCase(), name);
  return { version, classes, lower };
}

function classNamed(api: Api, name: string): ApiClass | undefined {
  return api.classes.get(name) ?? api.classes.get(api.lower.get(name.toLowerCase()) ?? "");
}

/** Finds a class by name, ignoring case; fails with close matches. */
export function getClass(api: Api, name: string): ApiClass {
  const found = classNamed(api, name);
  if (found) return found;
  const close = [...api.classes.keys()].filter((c) => c.toLowerCase().includes(name.toLowerCase())).slice(0, 5);
  fail(
    `No class "${name}" in Godot ${api.version}${close.length ? `; did you mean ${close.join(", ")}?` : '; search with godot_docs {action: "search"}.'}`,
  );
}

/** Members named `member` in the class or its ancestors, with the class that defines them. */
export function findMember(api: Api, cls: ApiClass, member: string): Array<{ cls: string; m: ApiMember }> {
  const lower = member.toLowerCase();
  let current: ApiClass | undefined = cls;
  while (current) {
    const hits = current.members.filter((m) => m.name.toLowerCase() === lower);
    if (hits.length) return hits.map((m) => ({ cls: current!.name, m }));
    current = current.inherits ? api.classes.get(current.inherits) : undefined;
  }
  return [];
}

/** Splits "Timer.start" / "Timer" / "start" into class and member. */
export function splitName(api: Api, name: string): { cls?: ApiClass; member?: string } {
  const dot = name.lastIndexOf(".");
  if (dot > 0) return { cls: getClass(api, name.slice(0, dot)), member: name.slice(dot + 1) };
  const exact = classNamed(api, name);
  return exact ? { cls: exact } : { member: name };
}

export interface SearchHit {
  name: string;
  kind: string;
  brief: string;
}

/** Ranked search over class and member names, then descriptions. "Timer.st" searches one class. */
export function searchApi(api: Api, text: string, limit: number): SearchHit[] {
  const q = text.trim().toLowerCase();
  if (!q) return [];
  const dot = q.lastIndexOf(".");
  const qClass = dot > 0 ? q.slice(0, dot) : undefined;
  const qName = dot > 0 ? q.slice(dot + 1) : q;
  const tokens = qName.split(/[\s_]+/).filter(Boolean);
  const phrase = tokens.join("_");
  const words = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
  const nameScore = (name: string): number => {
    const n = name.toLowerCase();
    if (!qName) return 10;
    if (n === qName) return 100;
    if (n.startsWith(qName)) return 60;
    if (n.includes(qName)) return 40;
    if (n === phrase) return 35;
    const parts = words(name);
    return tokens.length && tokens.every((t) => parts.includes(t)) ? 20 : 0;
  };
  const descScore = (desc: string): number => {
    if (qClass || !tokens.length) return 0;
    const d = desc.toLowerCase();
    return tokens.every((t) => d.includes(t)) ? 3 : 0;
  };
  // "play animation" names AnimationPlayer.play, but "set text" must not boost TextMesh.offset.
  const classMemberScore = (classWords: string[], name: string): number => {
    if (!classWords.length) return 0;
    const member = name.toLowerCase().split("_").filter(Boolean);
    if (!member.length || !member.every((word) => tokens.includes(word))) return 0;
    const rest = tokens.filter((t) => !member.includes(t));
    return rest.length && rest.every((t) => classWords.some((word) => word.startsWith(t))) ? 30 : 0;
  };
  const scored: Array<SearchHit & { score: number }> = [];
  for (const cls of api.classes.values()) {
    if (qClass !== undefined && cls.name.toLowerCase() !== qClass) continue;
    if (qClass === undefined) {
      const cs = nameScore(cls.name) || descScore(cls.brief);
      if (cs) scored.push({ name: cls.name, kind: "class", brief: brief(cls.brief), score: cs + 5 });
    }
    const classWords = !qClass && tokens.length > 1 ? words(cls.name).split("_") : [];
    for (const m of cls.members) {
      if (m.accessor || m.kind === "operator" || m.kind === "constructor") continue;
      const s = Math.max(nameScore(m.name), classMemberScore(classWords, m.name)) || descScore(m.desc);
      if (s) scored.push({ name: `${cls.name}.${m.name}`, kind: m.kind, brief: brief(m.desc) || m.sig, score: s });
    }
  }
  return scored
    .sort((a, b) => b.score - a.score || a.name.length - b.name.length || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map(({ score: _s, ...hit }) => hit);
}

/** Compact class summary: own members only; accessors folded into properties. */
export function describeClass(api: Api, cls: ApiClass, verbose: boolean): Record<string, unknown> {
  const chain: string[] = [];
  for (let c = cls.inherits; c; c = api.classes.get(c)?.inherits) chain.push(c);
  const pick = (kind: MemberKind) => cls.members.filter((m) => m.kind === kind && !m.accessor);
  const enums: Record<string, string> = {};
  const constants: string[] = [];
  for (const m of pick("constant")) {
    if (m.enumName) enums[m.enumName] = enums[m.enumName] ? `${enums[m.enumName]}, ${m.sig}` : m.sig;
    else constants.push(m.sig);
  }
  const out: Record<string, unknown> = { name: cls.name, version: api.version };
  if (chain.length) out.inherits = chain.join(" < ");
  out.brief = cls.brief;
  if (verbose) out.description = cls.desc;
  const lists: Array<[string, MemberKind]> = [
    ["constructors", "constructor"],
    ["properties", "property"],
    ["methods", "method"],
    ["signals", "signal"],
  ];
  for (const [key, kind] of lists) {
    const items = pick(kind).map((m) => m.sig);
    if (items.length) out[key] = items;
  }
  if (Object.keys(enums).length) out.enums = enums;
  if (constants.length) out.constants = constants;
  return out;
}

export interface ClassDiff {
  added?: string[];
  removed?: string[];
  changed?: Array<{ from: string; to: string }>;
}

/** Members added, removed or with a changed signature between two API versions. */
export function diffApis(
  from: Api,
  to: Api,
  only?: string,
): { added: string[]; removed: string[]; changed: Array<[string, ClassDiff]> } {
  const names = only ? [only] : [...new Set([...from.classes.keys(), ...to.classes.keys()])].sort();
  const added: string[] = [];
  const removed: string[] = [];
  const changed: Array<[string, ClassDiff]> = [];
  for (const name of names) {
    const a = from.classes.get(name);
    const b = to.classes.get(name);
    if (!a && !b) fail(`No class "${name}" in Godot ${from.version} or ${to.version}.`);
    if (!a || !b) {
      (a ? removed : added).push(name);
      continue;
    }
    const key = (m: ApiMember) => `${m.kind}:${m.name}`;
    const ma = new Map(a.members.filter((m) => m.kind !== "operator").map((m) => [key(m), m]));
    const mb = new Map(b.members.filter((m) => m.kind !== "operator").map((m) => [key(m), m]));
    const diff: ClassDiff = {};
    for (const [k, m] of mb) {
      const old = ma.get(k);
      if (!old) (diff.added ??= []).push(m.sig);
      else if (old.sig !== m.sig && m.kind !== "constructor") (diff.changed ??= []).push({ from: old.sig, to: m.sig });
    }
    for (const [k, m] of ma) if (!mb.has(k)) (diff.removed ??= []).push(m.sig);
    if (diff.added || diff.removed || diff.changed) changed.push([name, diff]);
  }
  return { added, removed, changed };
}
