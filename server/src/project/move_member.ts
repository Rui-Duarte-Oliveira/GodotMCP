import type { Ctx } from "../context.ts";
import { fail } from "../errors.ts";
import { codeMask, outline, shadowedLines } from "./gdscript.ts";
import { checkIdentifier, family, Plan, scriptFile, scripts } from "./refactor.ts";
import { ProjectIndex } from "./refs.ts";

const depthOf = (code: string) => (code.match(/[([{]/g)?.length ?? 0) - (code.match(/[)\]}]/g)?.length ?? 0);

/** Last line (0-based) of a declaration starting at `line`, past open brackets. */
function lastLine(mask: string[], line: number): number {
  let depth = 0;
  for (let end = line; end < mask.length; end++) {
    depth += depthOf(mask[end]!);
    if (depth <= 0) return end;
  }
  return mask.length - 1;
}

/** The lines (0-based, inclusive) of a top-level `enum Name` or `const Name`, with its ## docs. */
function declaration(
  text: string,
  name: string,
): { kind: "enum" | "const"; line: number; start: number; end: number } | undefined {
  const lines = text.split("\n");
  const mask = codeMask(text).split("\n");
  const re = new RegExp(`^(enum|const)\\s+${name}\\b`);
  const line = mask.findIndex((l) => re.test(l));
  if (line < 0) return undefined;
  let start = line;
  while (start > 0 && /^##/.test(lines[start - 1]!)) start--;
  return { kind: re.exec(mask[line]!)![1] as "enum" | "const", line, start, end: lastLine(mask, line) };
}

/**
 * Where in a script (0-based line, offset) `name` is not the moved member: where the script
 * declares a name of its own (a local, a parameter, an inner class's member), and the value names
 * of other enums. `except`: the moved declaration's line.
 */
function ownNames(text: string, name: string, except?: number): (line: number, at: number) => boolean {
  const mask = codeMask(text);
  const lines = mask.split("\n");
  const ranges = shadowedLines(mask, name, except);
  const enums: Array<[number, number]> = [];
  lines.forEach((l, i) => {
    if (i !== except && /^\s*enum\b/.test(l)) enums.push([i, lastLine(lines, i)]);
  });
  const within = (list: Array<[number, number]>, line: number) => list.some(([a, b]) => line >= a && line <= b);
  // In `enum E { NAME = 1, B = NAME }` the first NAME is a value of E, the second a use.
  return (line, at) =>
    within(ranges, line) || (within(enums, line) && /[{,]$/.test(mask.slice(Math.max(0, at - 200), at).trimEnd()));
}

/**
 * A use as a type: `var x: T`, a parameter `p: T`, `for i: T in`, `-> T`, `as T`, or an element
 * type in Array[T] or Dictionary[K, T]. Anything else (`return T`, `T.keys()`) uses the enum as a value.
 */
function typePosition(before: string, after: string): boolean {
  if (/^\s*\./.test(after)) return false;
  return (
    /(?:->|\bas)\s*$/.test(before) ||
    /\b(?:Array|Dictionary)\s*\[\s*(?:[\w.]+\s*,\s*)?$/.test(before) ||
    /(?:^\s*(?:@[\w.]+(?:\([^)]*\))?\s+)*(?:static\s+)?(?:var|const|for)\s+\w+|\bfunc\b[^(]*\((?:[^()]*,)?\s*\w+)\s*:\s*$/.test(
      before,
    )
  );
}

/** Where a new enum/const goes: after the script's last top-level enum or const, else after its header. */
function insertAt(text: string): number {
  const mask = codeMask(text).split("\n");
  let at = 0;
  for (let i = 0; i < mask.length; i++) {
    if (/^(@export|@onready|var|static|func|class)\b/.test(mask[i]!)) break;
    if (/^(extends|class_name|@tool|signal|enum|const)\b/.test(mask[i]!)) {
      i = lastLine(mask, i);
      at = i + 1;
    }
  }
  return at;
}

/**
 * Replaces every match of `pattern` in code (not comments or strings) that `skip` leaves.
 * `to(type, line, at)`: the text for a match used as a type or as a value.
 */
function rewrite(
  text: string,
  pattern: RegExp,
  to: (type: boolean, line: number, at: number) => string,
  skip: (line: number, at: number) => boolean,
): string {
  const mask = codeMask(text);
  let out = text;
  for (const m of [...mask.matchAll(pattern)].reverse()) {
    const at = m.index!;
    const line = mask.slice(0, at).split("\n").length - 1;
    if (skip(line, at)) continue;
    const type = typePosition(mask.slice(mask.lastIndexOf("\n", at - 1) + 1, at), mask.slice(at + m[0].length));
    out = out.slice(0, at) + to(type, line, at) + out.slice(at + m[0].length);
  }
  return out;
}

/**
 * Moves a top-level enum or constant to another script (`to`) and points every use at its new
 * class. `retype` (enums): the type to write where the enum is used as a type (int). Without `to`,
 * only retypes.
 */
export async function moveMember(
  ctx: Ctx,
  a: { path: string; name: string; to?: string; retype?: string },
  dryRun: boolean,
): Promise<Record<string, unknown>> {
  const index = new ProjectIndex(ctx.project);
  const src = scriptFile(ctx, index, a.path);
  checkIdentifier(a.name);
  const plan = new Plan(index);
  const decl = declaration(plan.get(src), a.name);
  if (!decl) fail(`${src} declares no top-level enum or const ${a.name}; see godot_script {action: "outline"}.`);
  if (a.retype !== undefined && decl.kind !== "enum") fail(`${a.name} is a constant; retype only applies to enums.`);
  if (!a.to && a.retype === undefined)
    fail("Pass to (the script to move it to), retype (the type to write where the enum is a type), or both.");
  const srcClass = outline(plan.get(src)).class_name;
  const dst = a.to ? scriptFile(ctx, index, a.to) : undefined;
  if (dst === src) fail("path and to are the same script.");
  const dstClass = dst ? outline(plan.get(dst)).class_name : undefined;
  if (dst && !dstClass) fail(`${dst} has no class_name, so other scripts cannot name ${a.name} there; add one first.`);
  if (dst && outline(plan.get(dst)).lines[a.name] !== undefined) fail(`${dst} already declares ${a.name}.`);
  const retyped = (type: boolean) => type && a.retype !== undefined;
  // Elsewhere: the new owner's name, or the retyped type. In the new owner: its bare name.
  const outside = (type: boolean) => (retyped(type) ? a.retype! : `${dstClass ?? srcClass}.${a.name}`);
  const inOwner = (type: boolean) => (retyped(type) ? a.retype! : a.name);
  const bare = new RegExp(`(?<![\\w.$%^])${a.name}(?!\\w)`, "g");
  const qualified = srcClass ? new RegExp(`(?<![\\w.$%^])${srcClass}\\s*\\.\\s*${a.name}(?!\\w)`, "g") : undefined;
  const { members } = family(plan, src);
  // The declaration itself is left as it is (rewrites keep line numbers).
  const kept = (file: string) => (line: number) => file === src && line >= decl.start && line <= decl.end;
  for (const file of scripts(index)) {
    let text = plan.get(file);
    if (qualified) {
      // In the new owner a bare name is enough, unless the script declares that name itself there.
      const own = file === dst ? ownNames(text, a.name) : undefined;
      text = rewrite(
        text,
        qualified,
        (type, line, at) => (own && !own(line, at) ? inOwner(type) : outside(type)),
        kept(file),
      );
    }
    // In the declaring script and its subclasses the bare name reached it, where nothing closer has that name.
    if (members.has(file)) {
      const own = ownNames(text, a.name, file === src ? decl.line : undefined);
      text = rewrite(text, bare, dst ? outside : inOwner, (line, at) => kept(file)(line) || own(line, at));
    }
    plan.set(file, text);
  }
  if (dst) {
    const lines = plan.get(src).split("\n");
    const block = lines.slice(decl.start, decl.end + 1);
    const others = Object.keys(outline(index.cache.get(src) ?? "").lines).filter(
      (n) => n !== a.name && new RegExp(`(?<![\\w.])${n}(?!\\w)`).test(codeMask(block.join("\n"))),
    );
    if (others.length)
      plan.warnings.push(`the moved ${a.name} uses ${others.join(", ")} of ${src}; qualify them in ${dst}`);
    // The block goes with one of the blank lines around it, so the spacing stays as it was.
    const extra =
      decl.start > 0 && !lines[decl.start - 1]!.trim() && decl.end + 1 < lines.length && !lines[decl.end + 1]!.trim()
        ? 1
        : 0;
    lines.splice(decl.start, decl.end - decl.start + 1 + extra);
    plan.set(src, lines.join("\n"));
    const target = plan.get(dst).split("\n");
    const at = insertAt(plan.get(dst));
    const gapBefore = at > 0 && target[at - 1]!.trim() ? [""] : [];
    const gapAfter = at < target.length && target[at]!.trim() ? [""] : [];
    target.splice(at, 0, ...gapBefore, ...block, ...gapAfter);
    plan.set(dst, target.join("\n"));
  }
  if (!srcClass)
    plan.warnings.push(`${src} has no class_name; uses through a preload of it (X.${a.name}) were not changed`);
  return plan.finish(ctx, dryRun);
}
