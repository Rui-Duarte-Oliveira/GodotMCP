import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import type { Ctx } from "../context.ts";
import { fail } from "../errors.ts";
import { runToEnd } from "../procs.ts";
import { changedReach } from "../project/deps.ts";
import { globMatch, globRegex } from "../project/scan.ts";
import { languageServer, lspSource, scriptClasses, syncFiles } from "./connect.ts";
import { projectFiles } from "./walk.ts";

/** One problem: `res://file.gd:6:13 message`. */
export interface Problem {
  file: string;
  line: number;
  column?: number;
  message: string;
  error: boolean;
}

const RESOURCE_EXTS = [".tscn", ".tres", ".scn", ".res"];
const MAX_LISTED = 50;
/** Warnings are usually many and minor; a long list would crowd out the errors. */
const MAX_WARNINGS = 10;

export function format(p: Problem): string {
  return `${p.file}:${p.line}${p.column ? `:${p.column}` : ""} ${p.message}`;
}

/** Parse and type-check scripts through the language server (honours the project's warning levels). */
export async function checkScripts(ctx: Ctx, paths: string[]): Promise<Problem[]> {
  const client = await languageServer(ctx);
  if (lspSource(ctx) === "editor") {
    // The editor checks against its loaded scripts and class list; bring both in line with the disk.
    await ctx.editor.call("files.refresh", { classes: scriptClasses(ctx) }, 30000).catch(() => undefined);
  }
  const skipped: string[] = [];
  const result = await syncFiles(ctx, client, paths, true, skipped);
  const out: Problem[] = skipped.map((abs) => ({
    file: ctx.project.res(abs),
    line: 1,
    message: "not checked: the language server published no diagnostics for it; validate it alone with path to retry",
    error: false,
  }));
  for (const [abs, diagnostics] of result) {
    for (const d of diagnostics) {
      out.push({
        file: ctx.project.res(abs),
        line: d.range.start.line + 1,
        column: d.range.start.character + 1,
        message: d.message,
        error: (d.severity ?? 1) === 1,
      });
    }
  }
  return out;
}

/**
 * Loads resources/scenes and compiles shaders in one Godot process and maps the errors it prints
 * to the file being checked. Headless Godot still runs the shader compiler's front end, which
 * reports syntax and type errors with their lines.
 */
export async function checkLoad(ctx: Ctx, resources: string[], shaders: string[]): Promise<Problem[]> {
  if (!resources.length && !shaders.length) return [];
  const dir = ctx.project.mcpDir;
  mkdirSync(dir, { recursive: true });
  // Own names per call: checks run concurrently, and a shared list would check another call's files.
  const tag = randomBytes(4).toString("hex");
  const listFile = join(dir, `validate-list-${tag}.json`);
  const script = join(dir, `validate-${tag}.gd`);
  writeFileSync(
    listFile,
    JSON.stringify({
      resources: resources.map((p) => ctx.project.res(p)),
      shaders: shaders.map((p) => ctx.project.res(p)),
    }),
  );
  writeFileSync(script, CHECKER);
  const args = ["--headless", "--path", ctx.project.root, "-s", script, "--", listFile];
  const run = await runToEnd(ctx.godotBin(), args, {
    cwd: ctx.project.root,
    env: { ...process.env, GODOT_MCP_WORKER: "1" },
    timeoutMs: 300000,
  }).finally(() => {
    rmSync(listFile, { force: true });
    rmSync(script, { force: true });
  });
  const output = `${run.stdout}\n${run.stderr}`;
  if (run.timedOut) fail("Loading the project's resources took over 5 minutes; check fewer files with path.");
  if (!output.includes("@@MCP-END")) {
    const last =
      output
        .trim()
        .split("\n")
        .filter((l) => /error/i.test(l))
        .at(-1) ?? output.trim().split("\n").at(-1);
    fail(`The resource check did not finish (exit ${run.code}): ${String(last).slice(0, 200)}`);
  }
  return parseCheckerOutput(run.stderr);
}

/** Maps `@@MCP <res path>` sections of the checker's stderr to problems. Exported for unit tests. */
export function parseCheckerOutput(stderr: string): Problem[] {
  const out: Problem[] = [];
  const seen = new Set<string>();
  let current = "";
  let markedLine: number | undefined;
  const lines = stderr.split("\n");
  const add = (p: Problem) => {
    const key = format(p);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(p);
    }
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trimEnd();
    // Anything after the end marker is the checker's own shutdown (leaked resources at exit).
    if (line === "@@MCP-END") break;
    const section = /^@@MCP (\S+)$/.exec(line);
    if (section) {
      current = section[1]!;
      continue;
    }
    if (!current || line.startsWith("@@MCP")) continue;
    // Godot lists the shader source before the error and marks the bad line "E   4->".
    const marked = /^E\s+(\d+)->/.exec(line);
    if (marked) markedLine = Number(marked[1]);
    const shader = /^SHADER ERROR:\s*(.+)$/.exec(line);
    if (shader) {
      // 4.6+: "at: (null) (res://x.gdshader:4)"; 4.4: "at: (null) (:4)".
      const at = /\((res:\/\/[^:)]+)?:(\d+)\)/.exec(lines[i + 1] ?? "");
      add({ file: at?.[1] ?? current, line: Number(at?.[2] ?? markedLine ?? 1), message: shader[1]!, error: true });
      markedLine = undefined;
      continue;
    }
    const m = /^(ERROR|SCRIPT ERROR|WARNING|USER ERROR):\s*(.+)$/.exec(line);
    if (!m) continue;
    let message = m[2]!;
    if (/^Shader compilation failed\.?$/.test(message) && out.some((p) => p.file === current)) continue;
    const pos = /^(res:\/\/[^:\s]+):(\d+) - (.+)$/.exec(message);
    if (pos) {
      add({ file: pos[1]!, line: Number(pos[2]), message: pos[3]!, error: m[1] !== "WARNING" });
      continue;
    }
    const scriptAt = /at: GDScript::reload \((res:\/\/[^:]+):(\d+)\)/.exec(lines[i + 1] ?? "");
    if (scriptAt) {
      add({
        file: scriptAt[1]!,
        line: Number(scriptAt[2]),
        message: message.replace(/^Parse Error:\s*/, ""),
        error: true,
      });
      continue;
    }
    message = message.replace(/\.$/, "");
    add({ file: current, line: 1, message, error: m[1] !== "WARNING" });
  }
  return out;
}

export type Kind = "scripts" | "shaders" | "resources";

/** Which files to check: files, folders or globs (`path`), and/or the files this session wrote. */
export interface Scope {
  path?: string | string[];
  session?: boolean;
}

const EXTS: Record<Kind, string[]> = { scripts: [".gd"], shaders: [".gdshader"], resources: RESOURCE_EXTS };

/** Absolute paths of the files of one kind in `scope` (every project file of it without one). */
export function targets(ctx: Ctx, kind: Kind, scope: Scope = {}): string[] {
  const exts = EXTS[kind];
  const all = projectFiles(ctx.project.root, exts);
  if (scope.path === undefined && !scope.session) return all;
  const picked = new Set<string>();
  const ofKind = (abs: string) => exts.some((e) => abs.endsWith(e));
  if (scope.session) {
    for (const res of ctx.session.written) {
      const abs = res.startsWith("res://") ? ctx.project.abs(res) : "";
      if (abs && ofKind(abs) && existsSync(abs)) picked.add(abs);
    }
  }
  for (const entry of scope.path === undefined ? [] : [scope.path].flat()) {
    if (/[*?]/.test(entry)) {
      const glob = globRegex(entry);
      for (const abs of all) if (globMatch(ctx.project.res(abs), glob)) picked.add(abs);
      continue;
    }
    const abs = ctx.project.abs(entry);
    if (!existsSync(abs)) fail(`${entry} does not exist.`);
    if (statSync(abs).isDirectory()) {
      for (const file of all) if (file.startsWith(abs + sep)) picked.add(file);
    } else if (ofKind(abs)) {
      picked.add(abs);
    }
  }
  return [...picked].sort();
}

/** Fails when a scope selects nothing to check, instead of reporting an empty success. */
export function someFiles(files: string[], scope: Scope, what: string): string[] {
  if (files.length || (scope.path === undefined && !scope.session)) return files;
  const where = [
    scope.path === undefined ? "" : [scope.path].flat().join(", "),
    scope.session ? "the files this session wrote" : "",
  ]
    .filter(Boolean)
    .join(" or ");
  fail(`No ${what} in ${where}; check the path, or leave it out to check the whole project.`);
}

/** Last problems per file, for "what is new since the last check". */
function memory(ctx: Ctx): Map<string, string[]> {
  return (ctx.areas.validate ??= new Map());
}

export interface Page {
  /** Errors and warnings listed (default 50 errors and 10 warnings). */
  limit?: number;
  offset?: number;
}

/**
 * Compact report, one page of errors and warnings; also remembers the problems of every checked
 * file. Once the server has changed files, problems in files that nothing changed since it opened
 * the project reaches (its writes, edits on disk) are marked "(earlier)" and listed last: they were
 * there before it started. One the previous check of its file did not have is new either way.
 */
export function report(ctx: Ctx, checked: string[], problems: Problem[], page: Page = {}): Record<string, unknown> {
  const before = new Map(memory(ctx));
  remember(ctx, checked, problems);
  const reach = changedReach(ctx);
  // A problem the last check of its file did not have is new, whatever the reach says.
  const fresh = (p: Problem) => before.has(p.file) && !before.get(p.file)!.includes(format(p));
  const earlier = (p: Problem) => reach !== undefined && !reach(p.file) && !fresh(p);
  const listed = (list: Problem[]) => [
    ...list.filter((p) => !earlier(p)).map(format),
    ...list.filter(earlier).map((p) => `${format(p)} (earlier)`),
  ];
  const errors = listed(problems.filter((p) => p.error));
  const warnings = listed(problems.filter((p) => !p.error));
  const old = problems.filter(earlier);
  // Paging (offset or limit) pages both lists alike; the default first page keeps warnings short.
  const paged = page.limit !== undefined || page.offset !== undefined;
  const offset = page.offset ?? 0;
  const limit = page.limit ?? MAX_LISTED;
  const shownErrors = errors.slice(offset, offset + limit);
  const shownWarnings = warnings.slice(offset, offset + (paged ? limit : MAX_WARNINGS));
  const more = offset + shownErrors.length < errors.length || offset + shownWarnings.length < warnings.length;
  return {
    checked: checked.length,
    ok: errors.length === 0,
    ...(shownErrors.length ? { errors: shownErrors } : {}),
    ...(shownWarnings.length ? { warnings: shownWarnings } : {}),
    ...(old.length
      ? { earlier: { errors: old.filter((p) => p.error).length, warnings: old.filter((p) => !p.error).length } }
      : {}),
    ...(more || offset ? { totals: { errors: errors.length, warnings: warnings.length } } : {}),
    ...(more
      ? paged
        ? { next_offset: offset + limit }
        : { more: "Page both lists with limit and offset, or narrow with path or session." }
      : {}),
  };
}

function remember(ctx: Ctx, checked: string[], problems: Problem[]): void {
  const m = memory(ctx);
  for (const abs of checked) m.set(ctx.project.res(abs), []);
  for (const p of problems) {
    const list = m.get(p.file) ?? [];
    list.push(format(p));
    m.set(p.file, list);
  }
}

/** Only problems that are new since the previous check of the same file, plus how many were fixed. */
export function changes(ctx: Ctx, checked: string[], problems: Problem[]): Record<string, unknown> {
  const before = new Map(memory(ctx));
  remember(ctx, checked, problems);
  if (!before.size) {
    // Nothing to compare with yet. Problems in files changes since the server started reach may be new.
    const errors = problems.filter((p) => p.error).length;
    const reach = changedReach(ctx);
    const reached = reach ? problems.filter((p) => reach(p.file)).map(format) : [];
    return {
      baseline: true,
      checked: checked.length,
      errors,
      warnings: problems.length - errors,
      ...(reached.length ? { may_be_new: reached.slice(0, MAX_LISTED) } : {}),
      note: reach
        ? "First check of this server: may_be_new lists problems in files that changes since it started reach; the next call lists what is new since now."
        : "First check of this server: the next call lists what is new since now.",
    };
  }
  const now = memory(ctx);
  const added: string[] = [];
  let fixed = 0;
  for (const [file, list] of now) {
    const old = new Set(before.get(file) ?? []);
    for (const p of list) if (!old.has(p)) added.push(p);
    const current = new Set(list);
    for (const p of old) if (!current.has(p)) fixed++;
  }
  const errors = problems.filter((p) => p.error).length;
  return {
    checked: checked.length,
    errors,
    warnings: problems.length - errors,
    ...(added.length ? { new: added.slice(0, MAX_LISTED) } : {}),
    fixed,
  };
}

/** Headless checker: loads each resource and compiles each shader, printing a marker before each. */
const CHECKER = `extends SceneTree
# Written by Godot MCP (godot_validate). Fully typed so strict warning settings accept it.


func _initialize() -> void:
	_run.call_deferred()


func _run() -> void:
	var args: PackedStringArray = OS.get_cmdline_user_args()
	var data: Variant = JSON.parse_string(FileAccess.get_file_as_string(args[0]))
	var lists: Dictionary = data if data is Dictionary else {}
	var resources: Array = lists.get("resources", [])
	var shaders: Array = lists.get("shaders", [])
	for item: Variant in resources:
		var path: String = str(item)
		printerr("@@MCP ", path)
		var res: Resource = ResourceLoader.load(path)
		if res == null:
			printerr("ERROR: Failed to load ", path, ".")
	for item: Variant in shaders:
		var path: String = str(item)
		printerr("@@MCP ", path)
		var shader: Shader = ResourceLoader.load(path) as Shader
		if shader == null:
			printerr("ERROR: Failed to load ", path, ".")
			continue
		var material: ShaderMaterial = ShaderMaterial.new()
		material.shader = shader
		RenderingServer.force_sync()
	printerr("@@MCP-END")
	quit()
`;
