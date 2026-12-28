import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { type Ctx, warnOutdated } from "../context.ts";
import { fail } from "../errors.ts";
import { runToEnd } from "../procs.ts";
import { changedReach } from "../project/deps.ts";
import { globMatch, globRegex } from "../project/scan.ts";
import { NULL_CHECKER, storedNulls } from "./nulls.ts";
import { checking, languageServer, lspSource, scriptClasses, syncFiles } from "./connect.ts";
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

/** What a script check found, and what the editor reloaded from disk (or could not) before it. */
export interface ScriptCheck {
  problems: Problem[];
  reloaded: string[];
  /** Scripts with both unsaved editor changes and changes on disk. */
  conflicts: string[];
  /** Loaded scripts that only an editor restart brings in line with the disk. */
  outdated?: string[];
  failed?: string[];
  script_errors?: string[];
}

/** Parse and type-check scripts through the language server (honours the project's warning levels). */
export function checkScripts(ctx: Ctx, paths: string[]): Promise<ScriptCheck> {
  return checking(ctx, () => check(ctx, paths));
}

async function check(ctx: Ctx, paths: string[]): Promise<ScriptCheck> {
  const client = await languageServer(ctx);
  let fromEditor: Partial<ScriptCheck> = {};
  if (lspSource(ctx) === "editor") {
    // The editor checks against its loaded scripts and class list; bring both in line with the disk.
    fromEditor = await ctx.editor.call<typeof fromEditor>("files.refresh", { classes: scriptClasses(ctx) }, 30000);
    warnOutdated(fromEditor.outdated);
  }
  const skipped = new Map<string, string>();
  const result = await syncFiles(client, paths, true, skipped);
  const out: Problem[] = [...skipped].map(([abs, reason]) => ({
    file: ctx.project.res(abs),
    line: 1,
    message: `not checked: ${reason}`,
    // Missing diagnostics mean the check failed, even if the script was written.
    error: true,
  }));
  for (const [abs, diagnostics] of result) {
    for (const d of diagnostics) {
      out.push({
        file: ctx.project.res(abs),
        line: d.range.start.line + 1,
        column: d.range.start.character + 1,
        // Since Godot 4.8 the warning name travels separately from the message.
        message:
          d.severity === 2 && typeof d.code === "string" && d.code && !d.message.startsWith("(")
            ? `(${d.code}): ${d.message}`
            : d.message,
        error: (d.severity ?? 1) === 1,
      });
    }
  }
  return { ...fromEditor, problems: out, reloaded: fromEditor.reloaded ?? [], conflicts: fromEditor.conflicts ?? [] };
}

/** The warning for scripts whose unsaved copy in the script editor will overwrite the file. */
export function conflictWarning(paths: string[]): string {
  const one = paths.length === 1;
  return `${paths.join(", ")} ${one ? "has" : "have"} unsaved changes in the script editor; ${one ? "its copy" : "those copies"} will overwrite disk changes when saved. Ask the developer which to keep. To discard editor edits, use godot_editor script, then dialog with the reload button and discard: true.`;
}

/** `reloaded` and `conflicts` (with their warning) of a script check, when there are any. */
export function refreshFields(check: ScriptCheck): Record<string, unknown> {
  return {
    ...(check.failed?.length
      ? {
          ok: false,
          failed_scripts: check.failed,
          ...(check.script_errors?.length ? { script_errors: check.script_errors } : {}),
        }
      : {}),
    ...(check.reloaded.length ? { reloaded: check.reloaded } : {}),
    ...(check.conflicts.length
      ? { ok: false, conflicts: check.conflicts, warning: conflictWarning(check.conflicts) }
      : {}),
  };
}

/**
 * Drops warnings whose code (formatted as "(CODE): message") is in `ignore`.
 * Errors stay: a warning the project raised to an error has no code and is not ignorable here.
 */
export function ignoring(problems: Problem[], ignore: string[] = []): { problems: Problem[]; ignored: number } {
  if (!ignore.length) return { problems, ignored: 0 };
  const codes = new Set(ignore.map((c) => c.toUpperCase()));
  const kept = problems.filter((p) => p.error || !codes.has(/^\((\w+)\)/.exec(p.message)?.[1]?.toUpperCase() ?? ""));
  return { problems: kept, ignored: problems.length - kept.length };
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
      nulls: Object.fromEntries(resources.map((p) => [ctx.project.res(p), storedNulls(p)])),
    }),
  );
  writeFileSync(script, CHECKER + NULL_CHECKER);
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
    const section = /^@@MCP (.+)$/.exec(line);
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
    const pos = /^(res:\/\/[^:]+):(\d+) - (.+)$/.exec(message);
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
  const ofKind = (abs: string) => exts.some((e) => abs.toLowerCase().endsWith(e));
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

/**
 * Headless checker: loads each resource and compiles each shader, printing a marker before each.
 * Scenes are also checked for properties their nodes' scripts no longer declare, and for connections
 * to methods that do not exist. It ends with NULL_CHECKER.
 */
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
	var nulls: Dictionary = lists.get("nulls", {})
	for item: Variant in resources:
		var path: String = str(item)
		printerr("@@MCP ", path)
		var res: Resource = ResourceLoader.load(path)
		if res == null:
			printerr("ERROR: Failed to load ", path, ".")
			continue
		_check_nulls(path, res, nulls.get(path, []))
		if res is PackedScene:
			_check_stale(res as PackedScene)
			_check_connections((res as PackedScene).get_state())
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


## Warns about properties a scene stores on a scripted node that neither the script nor its class
## declares (an @export removed or renamed since): Godot drops them on load without a word.
func _check_stale(scene: PackedScene) -> void:
	var state: SceneState = scene.get_state()
	for i: int in state.get_node_count():
		var script: Script = null
		for j: int in state.get_node_property_count(i):
			if state.get_node_property_name(i, j) == &"script":
				script = state.get_node_property_value(i, j) as Script
		if script == null:
			continue
		var declared: Dictionary = {}
		for info: Dictionary in script.get_script_property_list():
			declared[info.name] = true
		var base: StringName = state.get_node_type(i)
		if base == &"":
			base = script.get_instance_base_type()
		for info: Dictionary in ClassDB.class_get_property_list(base):
			declared[info.name] = true
		var owner_name: String = script.get_global_name()
		if owner_name.is_empty():
			owner_name = script.resource_path
		for j: int in state.get_node_property_count(i):
			var prop: String = state.get_node_property_name(i, j)
			if state.get_node_property_value(i, j) == null:
				_warn_null(str("node ", state.get_node_path(i), " "), script, prop)
			if prop == "script" or prop.contains("/") or declared.has(prop):
				continue
			printerr(
				"WARNING: node ", state.get_node_path(i), " sets ", prop, ", which ", owner_name,
				" no longer declares; reset it with godot_node reset."
			)


## A connection to a method that is gone (renamed or removed since) loads without a word, and the
## signal then does nothing but log an error.
func _check_connections(state: SceneState) -> void:
	for i: int in state.get_connection_count():
		var method: StringName = state.get_connection_method(i)
		var target: String = str(state.get_connection_target(i)).trim_prefix("./")
		if _lacks_method(state, target, method):
			printerr(
				"ERROR: signal ", state.get_connection_signal(i), " of ", state.get_connection_source(i),
				" is connected to ", target, ".", method,
				"(), which does not exist; fix it with godot_signal disconnect and connect."
			)


## True when the node at path (in this scene or one it instances) surely has no such method.
func _lacks_method(state: SceneState, path: String, method: StringName) -> bool:
	var inner: PackedScene = null
	var inner_path: String = ""
	var longest: int = -1
	for i: int in state.get_node_count():
		var at: String = str(state.get_node_path(i)).trim_prefix("./")
		if at == path:
			for j: int in state.get_node_property_count(i):
				if state.get_node_property_name(i, j) == &"script":
					var value: Variant = state.get_node_property_value(i, j)
					return value is GDScript and _script_lacks(value as GDScript, method)
			if state.get_node_type(i) != &"":
				return not ClassDB.class_has_method(state.get_node_type(i), method)
		var depth: int = 0 if at == "." else at.length()
		if (at == path or at == "." or path.begins_with(at + "/")) and depth > longest:
			var instance: PackedScene = state.get_node_instance(i)
			if instance != null:
				longest = depth
				inner = instance
				inner_path = "." if at == path else path.trim_prefix(at + "/")
	return inner != null and _lacks_method(inner.get_state(), inner_path, method)


## A script that does not compile lists no methods; its own error says enough.
func _script_lacks(script: GDScript, method: StringName) -> bool:
	if not script.can_instantiate():
		return false
	for info: Dictionary in script.get_script_method_list():
		if info.name == method:
			return false
	return not ClassDB.class_has_method(script.get_instance_base_type(), method)
`;
