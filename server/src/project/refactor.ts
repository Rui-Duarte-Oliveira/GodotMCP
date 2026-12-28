import type { Ctx } from "../context.ts";
import { fail } from "../errors.ts";
import { sectionKeys } from "./cfg.ts";
import { codeMask, localType, outline, replaceIdentifier, shadowedLines } from "./gdscript.ts";
import { unquoteGodot } from "./literal.ts";
import { basePath, isBinary, movePaths, ProjectIndex } from "./refs.ts";
import { ext, REF_EXTS } from "./scan.ts";
import { extResources, nodePath, parseSections, removeAttr, resourceId, type Section, setAttr } from "./tscn.ts";

/** Collects new file texts for one refactor, then previews or writes them all at once. */
export class Plan {
  readonly index: ProjectIndex;
  readonly texts = new Map<string, string>();
  readonly warnings: string[] = [];

  constructor(index: ProjectIndex) {
    this.index = index;
  }

  get(file: string): string {
    return this.texts.get(file) ?? this.index.cache.get(file) ?? "";
  }

  set(file: string, text: string): void {
    if (text !== (this.index.cache.get(file) ?? "")) this.texts.set(file, text);
    else this.texts.delete(file);
  }

  /** Edits one line with `edit` (no line count changes). */
  line(file: string, n: number, edit: (line: string) => string): void {
    const lines = this.get(file).split("\n");
    lines[n] = edit(lines[n]!);
    this.set(file, lines.join("\n"));
  }

  edits(): string[] {
    const out: string[] = [];
    for (const [file, after] of this.texts) {
      const a = (this.index.cache.get(file) ?? "").split("\n");
      const b = after.split("\n");
      for (let i = 0; i < Math.max(a.length, b.length); i++) {
        if (a[i] !== b[i]) out.push(`${file}:${i + 1}: ${clip(a[i] ?? "")} → ${clip(b[i] ?? "")}`);
      }
    }
    return out;
  }

  async finish(ctx: Ctx, dryRun: boolean): Promise<Record<string, unknown>> {
    const edits = this.edits();
    const unknown = this.warnings.some((w) => w.includes("unknown type"))
      ? {
          unknown_receivers:
            "Left alone: if one holds this script, give it a type (var x: ClassName) and run this refactor on the declaring script again, or edit that line by hand.",
        }
      : {};
    const warnings = this.warnings.length ? { warnings: this.warnings.slice(0, 20), ...unknown } : {};
    if (!edits.length)
      return { changed: [], edits: 0, note: "Nothing references it; no file needs a change.", ...warnings };
    if (dryRun) {
      return {
        dry_run: true,
        files: this.texts.size,
        edits: edits.slice(0, 40),
        total: edits.length,
        ...warnings,
        hint: "Pass dry_run: false to apply.",
      };
    }
    // Checked against the text the edits were computed from, so an earlier read does not matter.
    await ctx.files.writeMany(
      [...this.texts].map(([path, content]) => ({ path, content, base: this.index.cache.get(path) ?? "" })),
    );
    return { changed: [...this.texts.keys()], edits: edits.length, ...warnings };
  }
}

function clip(line: string): string {
  const t = line.trim();
  return t.length > 100 ? `${t.slice(0, 100)}…` : t;
}

const scenes = (index: ProjectIndex) => index.files.filter((f) => /\.(tscn|tres)$/i.test(f));
export const scripts = (index: ProjectIndex) => index.files.filter((f) => ext(f) === "gd");

function extTarget(index: ProjectIndex, e: { path?: string; uid?: string } | undefined): string | undefined {
  if (!e) return undefined;
  return (e.uid && index.uidToPaths.get(e.uid)?.[0]) || e.path;
}

/** Script attached to each node, and the scene each instance node instantiates. */
export function sceneMaps(index: ProjectIndex, sections: Section[]) {
  const ext = extResources(sections);
  const scriptOf = new Map<string, string>();
  const embedded = new Map<Section, string>();
  const instanceOf = new Map<string, string>();
  for (const s of sections) {
    if (s.tag !== "node" && s.tag !== "resource" && s.tag !== "sub_resource") continue;
    const script = extTarget(index, ext.get(resourceId(s.props.find((p) => p.key === "script")?.value) ?? ""));
    if (s.tag === "sub_resource") {
      if (script) embedded.set(s, script);
      continue;
    }
    const path = s.tag === "node" ? nodePath(s) : ".";
    if (script) scriptOf.set(path, script);
    const inst = extTarget(index, ext.get(resourceId(s.attrs.instance) ?? ""));
    if (inst) instanceOf.set(path, inst);
  }
  return { scriptOf, instanceOf, embedded };
}

function rootScript(index: ProjectIndex, scene: string): string | undefined {
  return sceneMaps(index, parseSections(index.cache.get(scene) ?? "")).scriptOf.get(".");
}

// Node paths -----------------------------------------------------------------------------------

/** Absolute (root-relative) old-space path reached from `base` through relative `rel`. */
function walkPath(base: string, rel: string): string[] {
  let cur = base === "." ? [] : base.split("/");
  for (const seg of rel.split("/")) {
    if (seg === "." || seg === "") continue;
    cur = seg === ".." ? cur.slice(0, -1) : [...cur, seg];
  }
  return cur;
}

/** Renames the segment of `rel` (seen from node `base`) that names the node at `oldAbs`. */
export function renameInRel(base: string, rel: string, oldAbs: string, newName: string): string {
  const colon = rel.indexOf(":");
  const path = colon < 0 ? rel : rel.slice(0, colon);
  const sub = colon < 0 ? "" : rel.slice(colon);
  if (path.startsWith("/") || path.startsWith("%")) return rel;
  const old = oldAbs.split("/");
  let cur = base === "." ? [] : base.split("/");
  const segs = path.split("/").map((seg) => {
    if (seg === "." || seg === "") return seg;
    if (seg === "..") {
      cur = cur.slice(0, -1);
      return seg;
    }
    cur = [...cur, seg];
    return cur.length === old.length && cur.every((s, i) => s === old[i]) ? newName : seg;
  });
  return segs.join("/") + sub;
}

/** Renames node `oldAbs` inside one scene file; returns scripts to fix with their node bases. */
function renameNodeInScene(
  plan: Plan,
  file: string,
  oldAbs: string,
  newName: string,
  unique: string | undefined,
): Array<[string, string]> {
  const sections = parseSections(plan.get(file));
  const { scriptOf } = sceneMaps(plan.index, sections);
  const oldName = oldAbs.slice(oldAbs.lastIndexOf("/") + 1);
  const fixRel = (base: string, rel: string) => {
    let out = renameInRel(base, rel, oldAbs, newName);
    if (unique && (out === `%${unique}` || out.startsWith(`%${unique}/`) || out.startsWith(`%${unique}:`)))
      out = `%${newName}${out.slice(unique.length + 1)}`;
    return out;
  };
  const fixNodePaths = (base: string, start: number, end: number) => {
    for (let n = start; n <= end; n++) {
      plan.line(file, n, (l) =>
        l.replace(/NodePath\("((?:[^"\\]|\\.)*)"\)/g, (_m, rel: string) => `NodePath("${fixRel(base, rel)}")`),
      );
    }
  };
  // Animation tracks are relative to the AnimationPlayer's root_node (default: its parent).
  const animBase = new Map<string, string>();
  const subs = new Map(sections.filter((s) => s.tag === "sub_resource").map((s) => [s.attrs.id!, s]));
  for (const s of sections.filter((x) => x.tag === "node")) {
    const libs = s.props.find((p) => p.key === "libraries");
    if (!libs) continue;
    const rootRel = /NodePath\("([^"]*)"\)/.exec(s.props.find((p) => p.key === "root_node")?.value ?? "")?.[1] ?? "..";
    const base = walkPath(nodePath(s), rootRel).join("/") || ".";
    for (const lib of libs.value.matchAll(/SubResource\("([^"]+)"\)/g)) {
      for (const anim of (subs.get(lib[1]!)?.props.find((p) => p.key === "_data")?.value ?? "").matchAll(
        /SubResource\("([^"]+)"\)/g,
      )) {
        animBase.set(anim[1]!, base);
      }
    }
  }
  const prefixFix = (p: string) =>
    p === oldAbs
      ? oldAbs.slice(0, -oldName.length) + newName
      : p.startsWith(`${oldAbs}/`)
        ? oldAbs.slice(0, -oldName.length) + newName + p.slice(oldAbs.length)
        : p;
  for (const s of sections) {
    if (s.tag === "node") {
      const path = nodePath(s);
      if (path === oldAbs) plan.line(file, s.line, (l) => setAttr(l, "name", newName));
      if (s.attrs.parent && s.attrs.parent !== "." && prefixFix(s.attrs.parent) !== s.attrs.parent) {
        plan.line(file, s.line, (l) => setAttr(l, "parent", prefixFix(s.attrs.parent!)));
      }
      for (const p of s.props) if (p.value.includes("NodePath(")) fixNodePaths(path, p.line, p.end);
    } else if (s.tag === "connection") {
      for (const key of ["from", "to"]) {
        const v = s.attrs[key];
        if (v && fixRel(".", v) !== v) plan.line(file, s.line, (l) => setAttr(l, key, fixRel(".", v)));
      }
    } else if (s.tag === "editable" && s.attrs.path && prefixFix(s.attrs.path) !== s.attrs.path) {
      plan.line(file, s.line, (l) => setAttr(l, "path", prefixFix(s.attrs.path!)));
    } else if (s.tag === "sub_resource" && animBase.has(s.attrs.id!)) {
      for (const p of s.props)
        if (/^tracks\/\d+\/path$/.test(p.key)) fixNodePaths(animBase.get(s.attrs.id!)!, p.line, p.end);
    }
  }
  return [...scriptOf].filter(([, script]) => ext(script) === "gd").map(([base, script]) => [script, base]);
}

const NODE_REFS =
  /(\$"((?:[^"\\]|\\.)*)"|\$([\w/%]+)|(?<![\w)\]"'])(%\w[\w/]*)|\b(?:get_node|get_node_or_null|has_node)\(\s*"((?:[^"\\]|\\.)*)"|\^"((?:[^"\\]|\\.)*)"|NodePath\(\s*"((?:[^"\\]|\\.)*)")/g;

function renameNodeInScript(
  plan: Plan,
  script: string,
  base: string,
  oldAbs: string,
  newName: string,
  unique?: string,
): void {
  const text = plan.get(script);
  // A node reference starts in code; "$Target" inside a string or comment is just text.
  const mask = codeMask(text);
  const next = text.replace(NODE_REFS, (whole: string, ...groups: Array<string | number | undefined>) => {
    const at = groups.at(-2) as number;
    if (mask[at] !== text[at]) return whole;
    const rel = (groups[1] ?? groups[2] ?? groups[3] ?? groups[4] ?? groups[5] ?? groups[6]) as string | undefined;
    if (rel === undefined) return whole;
    let out = renameInRel(base, rel, oldAbs, newName);
    if (unique && (out === `%${unique}` || out.startsWith(`%${unique}/`)))
      out = `%${newName}${out.slice(unique.length + 1)}`;
    return out === rel ? whole : whole.replace(rel, out);
  });
  plan.set(script, next);
}

export async function renameNode(
  ctx: Ctx,
  scene: string,
  node: string,
  to: string,
  dryRun: boolean,
): Promise<Record<string, unknown>> {
  const index = new ProjectIndex(ctx.project);
  const file = ctx.project.normalize(scene);
  if (!file.endsWith(".tscn")) fail(`${file} is not a text scene (.tscn).`);
  if (!index.exists(file)) fail(`${file} does not exist.`);
  if (!/^[^./:@"%]+$/.test(to)) fail(`"${to}" is not a valid node name; avoid . / : @ " and %.`);
  const sections = parseSections(index.cache.get(file) ?? "");
  const nodes = sections.filter((s) => s.tag === "node");
  const rel = node.replace(/^\.\//, "") || ".";
  const target = nodes.find((s) => nodePath(s) === rel || (rel === s.attrs.name && s.attrs.parent === undefined));
  if (!target) {
    const want = rel.slice(rel.lastIndexOf("/") + 1).toLowerCase();
    const near = nodes
      .map(nodePath)
      .filter((p) => distance(p.slice(p.lastIndexOf("/") + 1).toLowerCase(), want) <= 2)
      .slice(0, 3);
    fail(
      `Node "${node}" not found in ${file}${near.length ? `; did you mean ${near.map((p) => `"${p}"`).join(", ")}` : ""}.`,
    );
  }
  const plan = new Plan(index);
  const oldAbs = nodePath(target);
  if (oldAbs === ".") {
    plan.line(file, target.line, (l) => setAttr(l, "name", to));
    return plan.finish(ctx, dryRun);
  }
  const parent = target.attrs.parent!;
  if (nodes.some((s) => s.attrs.parent === parent && s.attrs.name === to))
    fail(`${parent === "." ? "The root" : parent} already has a child named "${to}".`);
  const unique = target.props.some((p) => p.key === "unique_name_in_owner" && p.value === "true")
    ? target.attrs.name
    : undefined;
  const fixScripts = (pairs: Array<[string, string]>, abs: string) => {
    for (const [script, base] of pairs) renameNodeInScript(plan, script, base, abs, to, unique);
  };
  fixScripts(renameNodeInScene(plan, file, oldAbs, to, unique), oldAbs);
  for (const other of scenes(index).filter((f) => f !== file && f.endsWith(".tscn"))) {
    const { instanceOf } = sceneMaps(index, parseSections(index.cache.get(other) ?? ""));
    for (const [instPath, inst] of instanceOf) {
      if (inst !== file) continue;
      const abs = instPath === "." ? oldAbs : `${instPath}/${oldAbs}`;
      fixScripts(renameNodeInScene(plan, other, abs, to, undefined), abs);
    }
  }
  return plan.finish(ctx, dryRun);
}

// Scripts: families, mentions --------------------------------------------------------------------

/** The script plus every script that extends it (by path or class_name), transitively. */
export function family(plan: Plan, script: string): { members: Set<string>; names: string[] } {
  const members = new Set([script]);
  const names: string[] = [];
  const info = new Map(scripts(plan.index).map((f) => [f, outline(plan.index.cache.get(f) ?? "")]));
  let grew = true;
  while (grew) {
    grew = false;
    for (const m of [...members]) {
      const cls = info.get(m)?.class_name;
      if (cls && !names.includes(cls)) names.push(cls);
    }
    for (const [file, o] of info) {
      if (members.has(file) || !o.extends) continue;
      const base = /^["']/.test(o.extends) ? basePath(plan.index, file, o.extends) : o.extends;
      if (!base) continue;
      if (members.has(base) || names.includes(base)) {
        members.add(file);
        grew = true;
      }
    }
  }
  return { members, names };
}

/** Names other scripts use to reach this script: class_names and autoload names. */
function handles(plan: Plan, script: string, classNames: string[]): string[] {
  const out = [...classNames];
  for (const [name, value] of Object.entries(
    sectionKeys(plan.index.cache.get("res://project.godot") ?? "", "autoload"),
  )) {
    if (unquoteGodot(value).replace(/^\*/, "") === script) out.push(name);
  }
  return out;
}

function mentions(text: string, script: string, names: string[]): boolean {
  return text.includes(script) || names.some((n) => new RegExp(`\\b${n}\\b`).test(codeMask(text)));
}

/**
 * Renames member `name` in one script. `.name` changes only where the receiver is known to be the
 * renamed script: `self` in its own family, a variable or parameter typed with one of its names, a
 * preload of it, the class or autoload name itself, or an `as` cast. Any other receiver may be an
 * unrelated class with a member of the same name, so it is left alone and reported. Bare `name`
 * changes only inside the family (`own`). `after` limits matches (signals: `.connect` follows).
 */
function renameMember(
  plan: Plan,
  file: string,
  script: string,
  name: string,
  to: string,
  handles: string[],
  own: boolean,
  after = "",
  propertyCalls?: RegExp,
): void {
  const text = plan.get(file);
  const mask = codeMask(text);
  const lines = mask.split("\n");
  const declaration = file === script ? outline(text).lines[name] : undefined;
  const shadowed = own ? shadowedLines(mask, name, declaration && declaration - 1) : [];
  const lineAt = (at: number) => mask.slice(0, at).split("\n").length - 1;
  const hidden = (line: number, self = false) =>
    shadowed.some(([a, b]) => a <= line && line <= b && (!self || /^\s*class\s/.test(lines[a]!)));
  const known = new Set(handles);
  if (own) known.add("self");
  for (const m of text.matchAll(/\bconst\s+(\w+)\s*:?=\s*(?:pre)?load\(\s*"([^"]*)"\s*\)/g))
    if (m[2] === script) known.add(m[1]!);
  const types = new Map<string, Set<string>>();
  for (const m of mask.matchAll(/\b(\w+)\s*(?::\s*(\w+)\b(?!\s*\()|:?=\s*(\w+)\.new\()/g)) {
    const set = types.get(m[1]!) ?? new Set<string>();
    set.add((m[2] ?? m[3])!);
    types.set(m[1]!, set);
  }
  const isKnown = (receiver: string, line: number) => {
    if (receiver === "self") return own && !hidden(line, true);
    const local = localType(lines, line, receiver);
    if (local) return known.has(local);
    return known.has(receiver) || [...(types.get(receiver) ?? ["?"])].every((t) => known.has(t));
  };
  const hits: number[] = [];
  const skipped: number[] = [];
  for (const m of mask.matchAll(new RegExp(`(?<![\\w$%^])${name}(?!\\w)${after}`, "g"))) {
    const before = mask.slice(0, m.index).trimEnd();
    if (!before.endsWith(".")) {
      if (own && !hidden(lineAt(m.index))) hits.push(m.index);
      continue;
    }
    const receiver = /(?:\(\s*\w+\s+as\s+(\w+)\s*\)|(?<![\w.$%/^])(\w+))$/.exec(before.slice(0, -1).trimEnd());
    const r = receiver?.[1] ?? receiver?.[2];
    (r !== undefined && isKnown(r, lineAt(m.index)) ? hits : skipped).push(m.index);
  }
  if (propertyCalls) {
    for (const m of text.matchAll(propertyCalls))
      if (!hidden(lineAt(m.index), true)) hits.push(m.index + m[1]!.length + 1);
    hits.sort((a, b) => a - b);
  }
  let next = text;
  for (const at of hits.reverse()) next = next.slice(0, at) + to + next.slice(at + name.length);
  plan.set(file, next);
  for (const at of skipped)
    plan.warnings.push(
      `${file}:${text.slice(0, at).split("\n").length} uses .${name} on an object of unknown type; not changed`,
    );
}

/** Scene nodes (and .tres resources) whose script is in `members`, including instances whose root is. */
function scriptedSections(
  plan: Plan,
  members: Set<string>,
): Array<{ file: string; section: Section; instance: boolean }> {
  const out: Array<{ file: string; section: Section; instance: boolean }> = [];
  for (const file of scenes(plan.index)) {
    const sections = parseSections(plan.get(file));
    const { scriptOf, instanceOf, embedded } = sceneMaps(plan.index, sections);
    for (const [section, script] of embedded) if (members.has(script)) out.push({ file, section, instance: false });
    for (const s of sections) {
      if (s.tag !== "node" && s.tag !== "resource") continue;
      const path = s.tag === "node" ? nodePath(s) : ".";
      const script = scriptOf.get(path);
      if (script && members.has(script)) out.push({ file, section: s, instance: false });
      else if (instanceOf.has(path)) {
        const root = rootScript(plan.index, instanceOf.get(path)!);
        if (root && members.has(root)) out.push({ file, section: s, instance: true });
      }
    }
  }
  return out;
}

export function scriptFile(ctx: Ctx, index: ProjectIndex, path: string): string {
  const res = ctx.project.normalize(path);
  if (ext(res) !== "gd") fail(`${res} is not a GDScript file.`);
  if (!index.exists(res)) fail(`${res} does not exist.`);
  return res;
}

export function checkIdentifier(name: string): void {
  if (!/^[A-Za-z_]\w*$/.test(name)) fail(`"${name}" is not a valid identifier.`);
}

// Signals ----------------------------------------------------------------------------------------

export async function renameSignal(
  ctx: Ctx,
  path: string,
  name: string,
  to: string,
  dryRun: boolean,
): Promise<Record<string, unknown>> {
  const index = new ProjectIndex(ctx.project);
  const script = scriptFile(ctx, index, path);
  checkIdentifier(to);
  const plan = new Plan(index);
  if (!outline(plan.get(script)).signals.some((s) => s === name || s.startsWith(`${name}(`))) {
    fail(`${script} declares no signal "${name}"; see godot_script {action: "outline"}.`);
  }
  const { members, names } = family(plan, script);
  const reach = handles(plan, script, names);
  const stringCalls = new RegExp(
    `(\\b(?:emit_signal|connect|disconnect|is_connected|has_signal|has_user_signal)\\(\\s*)(["'&]+)${name}(["'])`,
    "g",
  );
  const after = "(?=\\s*\\.\\s*(?:connect|disconnect|emit|is_connected|get_connections|has_connections)\\b)";
  const qualified = `\\.(?=${name}\\.(?:connect|disconnect|emit|is_connected|get_connections|has_connections)\\b)`;
  for (const file of scripts(index)) {
    const text = plan.get(file);
    if (!text.includes(name)) continue;
    if (members.has(file)) {
      renameMember(plan, file, script, name, to, reach, true);
      plan.set(file, plan.get(file).replace(stringCalls, `$1$2${to}$3`));
    } else if (mentions(text, script, reach)) {
      renameMember(plan, file, script, name, to, reach, false, after);
      plan.set(file, plan.get(file).replace(stringCalls, `$1$2${to}$3`));
    } else if (new RegExp(qualified + name).test(codeMask(text))) {
      plan.warnings.push(`${file} uses .${name} on an object of unknown type; not changed`);
    }
  }
  for (const { file, section } of scriptedSections(plan, members)) {
    if (section.tag !== "node") continue;
    const sections = parseSections(plan.get(file));
    const nodePathOf = nodePath(section);
    for (const c of sections.filter(
      (s) => s.tag === "connection" && s.attrs.signal === name && s.attrs.from === nodePathOf,
    )) {
      plan.line(file, c.line, (l) => setAttr(l, "signal", to));
    }
  }
  return plan.finish(ctx, dryRun);
}

// class_name -------------------------------------------------------------------------------------

export async function renameClass(
  ctx: Ctx,
  name: string,
  to: string,
  dryRun: boolean,
): Promise<Record<string, unknown>> {
  const index = new ProjectIndex(ctx.project);
  checkIdentifier(to);
  const plan = new Plan(index);
  const declared = scripts(index).map((f) => [f, outline(index.cache.get(f) ?? "").class_name] as const);
  if (!declared.some(([, c]) => c === name))
    fail(`No script declares class_name ${name}; see godot_script {action: "classes"}.`);
  const clash = declared.find(([, c]) => c === to);
  if (clash) fail(`class_name ${to} is already used by ${clash[0]}.`);
  for (const file of scripts(index)) {
    const text = plan.get(file);
    if (text.includes(name)) plan.set(file, replaceIdentifier(text, name, to).text);
  }
  for (const file of scenes(index)) {
    const text = plan.get(file);
    const nl = text.indexOf("\n");
    const head = text.slice(0, nl < 0 ? undefined : nl);
    if (head.includes(`script_class="${name}"`))
      plan.set(file, setAttr(head, "script_class", to) + (nl < 0 ? "" : text.slice(nl)));
  }
  return plan.finish(ctx, dryRun);
}

// Properties -------------------------------------------------------------------------------------

export async function renameProperty(
  ctx: Ctx,
  path: string,
  name: string,
  to: string,
  dryRun: boolean,
): Promise<Record<string, unknown>> {
  const index = new ProjectIndex(ctx.project);
  const script = scriptFile(ctx, index, path);
  checkIdentifier(to);
  const plan = new Plan(index);
  if (
    !/^(@[\w.]+(\([^)]*\))?\s*)*var\s/m.test(plan.get(script)) ||
    outline(plan.get(script)).lines[name] === undefined
  ) {
    fail(`${script} declares no property "${name}"; see godot_script {action: "outline"}.`);
  }
  const { members, names } = family(plan, script);
  const reach = handles(plan, script, names);
  const strings = new RegExp(
    `(\\b(?:set|get|set_deferred|get_indexed|set_indexed|tween_property)\\((?:[^()"]*,\\s*)?)"${name}"`,
    "g",
  );
  for (const file of scripts(index)) {
    const text = plan.get(file);
    if (!text.includes(name)) continue;
    if (members.has(file)) {
      renameMember(plan, file, script, name, to, reach, true, "", strings);
    } else if (mentions(text, script, reach)) {
      renameMember(plan, file, script, name, to, reach, false);
    } else if (new RegExp(`\\.${name}\\b`).test(codeMask(text))) {
      plan.warnings.push(`${file} uses .${name} on an object of unknown type; not changed`);
    }
  }
  for (const { file, section } of scriptedSections(plan, members)) {
    for (const p of section.props.filter((x) => x.key === name))
      plan.line(file, p.line, (l) => l.replace(`${name} = `, `${to} = `));
    // Node-typed exports are listed in the header too; Godot resolves only those to nodes on load.
    plan.line(file, section.line, (l) =>
      l.replace(
        /\bnode_paths=PackedStringArray\(([^)]*)\)/,
        (_m, list: string) => `node_paths=PackedStringArray(${list.replaceAll(`"${name}"`, `"${to}"`)})`,
      ),
    );
  }
  return plan.finish(ctx, dryRun);
}

// Resources --------------------------------------------------------------------------------------

/** Points every reference to resource `path` at `to` instead (ext_resources, res:// strings, uids). */
export async function replaceResource(
  ctx: Ctx,
  path: string,
  to: string,
  dryRun: boolean,
): Promise<Record<string, unknown>> {
  const index = new ProjectIndex(ctx.project);
  const old = path.startsWith("uid://")
    ? (index.resolve(path) ?? fail(`No file has ${path}.`))
    : ctx.project.normalize(path);
  const next = ctx.project.normalize(to);
  if (!index.exists(next)) fail(`${next} does not exist; create or import it first.`);
  if (old === next) fail("path and to are the same file.");
  const oldUid = index.pathToUid.get(old);
  const nextUid = index.pathToUid.get(next);
  const plan = new Plan(index);
  if (ext(old) !== ext(next))
    plan.warnings.push(`${old} and ${next} have different file types; check the result loads`);
  for (const file of index.files) {
    if (file === old) continue;
    if (isBinary(file) && index.refsOf(file).some((r) => r.target === old))
      plan.warnings.push(`${file} is binary and still uses ${old}; change it in the editor`);
    if (!REF_EXTS.has(ext(file))) continue;
    const refs = index.refsOf(file).filter((r) => r.target === old);
    if (!refs.length) continue;
    for (const r of refs.filter((x) => x.ext)) {
      plan.line(file, r.line - 1, (l) => {
        const withPath = setAttr(l, "path", next);
        return nextUid ? setAttr(withPath, "uid", nextUid) : removeAttr(withPath, "uid");
      });
    }
    let text = movePaths(plan.get(file), old, next, false);
    if (oldUid) text = text.replaceAll(`"${oldUid}"`, `"${nextUid ?? next}"`);
    plan.set(file, text);
  }
  return plan.finish(ctx, dryRun);
}

/** Edit distance, for "did you mean" hints. */
function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++)
      row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length]!;
}
