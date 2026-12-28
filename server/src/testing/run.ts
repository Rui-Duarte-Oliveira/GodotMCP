/**
 * Runs tests (once, or `repeat` times) in a headless Godot process and turns the framework's report
 * into `{tests, passed, failed, skipped, failures: [{test, message, at, output}]}`.
 * GUT and GdUnit4 write JUnit XML; the built-in runner prints markers that are paired with the errors
 * Godot logs in between. Their consoles add printed output, GdUnit's diffs and orphans.
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { log, type Ctx } from "../context.ts";
import { IMPORT_LIMIT_MS } from "../editor/launch.ts";
import { fail, ToolError } from "../errors.ts";
import { stripAnsi as strip } from "../godot-text.ts";
import { runToEnd, type RunResult } from "../procs.ts";
import { DAY } from "../project/storage.ts";
import { brokenGdunitFiles, brokenGutFiles, hiddenErrors, parseLoadErrors } from "./broken.ts";
import {
  BUILTIN_RUNNER,
  discover,
  GDUNIT_CLI,
  GUT_CLI,
  gutConfig,
  isUnder,
  testDirs,
  withoutCovered,
  type Framework,
} from "./discover.ts";
import {
  aggregateRuns,
  cleanMessage,
  clip,
  clipOutput,
  exitWarning,
  parseGdunitConsole,
  parseGutOutput,
  type RunOutcome,
  type TestResult,
} from "./report.ts";

export type { TestResult } from "./report.ts";

export interface RunArgs {
  /** Existing res:// scripts and folders. */
  paths?: string[];
  name?: string;
  timeout?: number;
  verbose?: boolean;
  repeat?: number;
}

/** One run of the selection, with what the result reports about it. */
interface Run extends RunOutcome {
  notes: string[];
  orphans?: number;
  warning?: string;
}

/** Only runner failures belong in a repeat report. Invalid selections still fail immediately. */
class RunCrash extends ToolError {}
class RunTimeout extends ToolError {}

function decode(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function attr(tag: string, name: string): string | undefined {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(tag);
  return m ? decode(m[1]!) : undefined;
}

function body(xml: string): string {
  const cdata = /<!\[CDATA\[([\s\S]*?)\]\]>/.exec(xml);
  return (cdata ? cdata[1]! : decode(xml.replace(/<[^>]+>/g, ""))).trim();
}

/** Parses GUT or GdUnit4 JUnit XML. `fileOf` maps a testsuite element to its res:// script. */
export function parseJunit(xml: string, fileOf: (suiteTag: string) => string): TestResult[] {
  const results: TestResult[] = [];
  for (const suite of xml.matchAll(/<testsuite\b([^>]*)>([\s\S]*?)<\/testsuite>/g)) {
    const file = fileOf(suite[1]!);
    for (const tc of suite[2]!.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
      const name = attr(tc[1]!, "name") ?? "?";
      const inner = tc[2] ?? "";
      const ms = Math.round(Number(attr(tc[1]!, "time") ?? 0) * 1000);
      const failure = /<(failure|error)\b([^>]*)>([\s\S]*?)<\/\1>|<(failure|error)\b([^>]*)\/>/.exec(inner);
      const skipped = /<skipped\b/.test(inner) || attr(tc[1]!, "status") === "pending";
      const result: TestResult = {
        test: `${file}::${name}`,
        status: failure ? "failed" : skipped ? "skipped" : "passed",
        ms,
      };
      if (failure) {
        const detail = attr(failure[2] ?? failure[5] ?? "", "message") ?? "";
        const message = body(failure[3] ?? "") || detail || "failed";
        result.message = cleanMessage(message);
        const gdunitAt = /\bin (res:\/\/.+?:\d+)/.exec(message) ?? /(res:\/\/.+?\.gd:\d+)/.exec(detail);
        const gutLine = /at line (\d+)/.exec(message);
        if (gdunitAt) result.at = gdunitAt[1];
        else if (gutLine) result.at = `${file}:${gutLine[1]}`;
      }
      results.push(result);
    }
  }
  return results;
}

const MARK = "MCP_TEST ";

/**
 * Pairs MCP_TEST markers with Godot error lines logged while each test ran. A script that does not
 * load is a failed result of its own, with the errors logged while loading it.
 */
export function parseBuiltinLog(log: string): { results: TestResult[]; open?: string; done: boolean } {
  const results: TestResult[] = [];
  type Running = { id: string; errors: Array<{ message: string; at?: string }>; printed?: string[] };
  let current: Running | undefined;
  let loading: Running | undefined;
  let done = false;
  const lines = strip(log).split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trimEnd();
    if (line.startsWith(MARK)) {
      // "<KIND> <id>" or "END <id> <ms>"; ids hold res:// paths, which may contain spaces.
      const [, kind, id = ""] = /^(\S+) ?(.*)$/.exec(line.slice(MARK.length))!;
      if (kind === "BEGIN") {
        current = { id, errors: [], printed: [] };
        loading = undefined;
      } else if (kind === "END" && current) {
        const first = current.errors[0];
        results.push({
          test: current.id,
          status: first ? "failed" : "passed",
          ms: Number(/ (\d+)$/.exec(id)?.[1] ?? 0),
          ...(first
            ? { message: clip(current.errors.map((e) => e.message).join("; ")), ...(first.at ? { at: first.at } : {}) }
            : {}),
          ...(first && current.printed?.length ? { output: current.printed } : {}),
        });
        current = undefined;
      } else if (kind === "LOAD") loading = { id, errors: [] };
      else if (kind === "LOADFAIL") {
        const errors = loading?.id === id ? loading.errors : [];
        const at = errors.find((e) => e.at)?.at;
        const why = errors.map((e) => e.message).join("; ");
        results.push({
          test: id,
          status: "failed",
          message: clip(`failed to load${why ? `: ${why}` : ""}`),
          ...(at ? { at } : {}),
        });
        loading = undefined;
      } else if (kind === "DONE") done = true;
      continue;
    }
    const error = /^(?:SCRIPT ERROR|ERROR|USER ERROR|USER SCRIPT ERROR): (.*)$/.exec(line);
    const into = current ?? loading;
    if (error && into) {
      // The first res:// location outside the runner and its helpers is the test's own line.
      let at: string | undefined;
      for (let j = i + 1; j < lines.length && /^\s+(at:|GDScript backtrace|\[\d+\])/.test(lines[j]!); j++) {
        const loc = /\((res:\/\/[^)]+:\d+)\)/.exec(lines[j]!);
        if (loc && !at && !loc[1]!.includes("addons/godot_mcp/testing/")) at = loc[1];
      }
      into.errors.push({ message: error[1]!, ...(at ? { at } : {}) });
    } else if (current && line && !/^(\s|WARNING:|USER WARNING:|SCRIPT WARNING:|ERROR:)/.test(line)) {
      // What the test printed (engine messages and their backtrace lines aside).
      current.printed!.push(line);
    }
  }
  return { results, ...(current ? { open: current.id } : {}), done };
}

/** Frameworks need the global class cache, which only an editor scan writes. */
async function ensureImported(ctx: Ctx): Promise<void> {
  const dir = join(ctx.project.root, ".godot");
  if (existsSync(join(dir, "global_script_class_cache.cfg")) || existsSync(join(dir, "uid_cache.bin"))) return;
  await runToEnd(ctx.godotBin(), ["--headless", "--path", ctx.project.root, "--import"], {
    timeoutMs: IMPORT_LIMIT_MS,
  });
}

// GdUnit clears user://tmp after every suite. Report directories alone cannot isolate it.
function testEnv(dir: string): NodeJS.ProcessEnv {
  const home = join(dir, "home");
  mkdirSync(home, { recursive: true });
  const paths =
    process.platform === "win32"
      ? { APPDATA: home, LOCALAPPDATA: home }
      : process.platform === "darwin"
        ? { HOME: home }
        : { XDG_DATA_HOME: home, XDG_CACHE_HOME: home, XDG_CONFIG_HOME: home };
  return { ...process.env, ...paths };
}

function tail(result: RunResult, n = 6): string {
  return strip(result.stdout + result.stderr)
    .split("\n")
    .filter((l) => l.trim() && !/^Godot Engine v/.test(l))
    .slice(-n)
    .join(" | ");
}

/** What a runner without results left: its last lines, after a script that did not load if no test had started. */
function leftBehind(result: RunResult, framework: Framework): string {
  const error = lastStarted(result.stdout, framework) ? undefined : parseLoadErrors(result.stderr)[0]?.result;
  return error ? `${error.test} ${error.message}${error.at ? ` (${error.at})` : ""} | ${tail(result)}` : tail(result);
}

function lastStarted(output: string, framework: Framework): string | undefined {
  const text = strip(output);
  if (framework === "gdunit") {
    const m = [...text.matchAll(/^[ \t]*(res:\/\/.+?\.gd) > (.+?) STARTED/gm)].at(-1);
    return m ? `${m[1]}::${m[2]}` : undefined;
  }
  const scripts = [...text.matchAll(/^(res:\/\/.+\.gd)\s*$/gim)].at(-1);
  const test = [...text.slice(scripts?.index).matchAll(/^\* (test_\w+)/gm)].at(-1);
  return scripts && test ? `${scripts[1]}::${test[1]}` : undefined;
}

async function runProcess(
  ctx: Ctx,
  args: string[],
  timeoutS: number,
  framework: Framework,
  dir: string,
): Promise<RunResult> {
  const result = await runToEnd(ctx.godotBin(), ["--headless", "--path", ctx.project.root, ...args], {
    cwd: ctx.project.root,
    env: testEnv(dir),
    timeoutMs: timeoutS * 1000,
  });
  if (result.timedOut) {
    const last = lastStarted(result.stdout, framework);
    throw new RunTimeout(
      `Tests timed out after ${timeoutS} s${last ? ` in ${last}` : ""}; fix that test or raise \`timeout\`.`,
    );
  }
  return result;
}

/** Adds what each failed test printed (`output`) to its result. */
function withOutput(results: TestResult[], output: Map<string, string[]>): TestResult[] {
  return results.map((r) => {
    const lines = r.status === "failed" ? clipOutput(output.get(r.test) ?? []) : undefined;
    return lines ? { ...r, output: lines } : r;
  });
}

async function runGut(ctx: Ctx, args: RunArgs, timeoutS: number, dir: string): Promise<Run> {
  const out = join(dir, "results.xml");
  const cli = ["-s", `res://${GUT_CLI}`, "-gexit", "-gdisable_colors", `-gjunit_xml_file=${out}`];
  let paths = args.paths;
  if (!paths && !gutConfig(ctx.project.root)) {
    paths = testDirs(ctx.project.root).map((d) => `res://${d}`);
    if (!paths.length) fail("No res://test or res://tests folder; pass `path` or add a .gutconfig.json with dirs.");
  }
  if (paths) {
    // GUT skips a script it already has. Its arguments cannot hold paths with commas, but a config can.
    const isDir = (p: string) => statSync(ctx.project.abs(p)).isDirectory();
    const config = { dirs: paths.filter(isDir), tests: paths.filter((p) => !isDir(p)), include_subdirs: true };
    writeFileSync(join(dir, "config.json"), JSON.stringify(config));
    cli.push(`-gconfig=res://.godot/mcp/test/${basename(dir)}/config.json`);
  }
  if (args.name) cli.push(`-gunit_test_name=${args.name}`);
  const result = await runProcess(ctx, cli, timeoutS, "gut", dir);
  if (!existsSync(out))
    throw new RunCrash(`GUT did not write results (exit code ${result.code}): ${leftBehind(result, "gut")}`);
  const parsed = parseJunit(readFileSync(out, "utf8"), (tag) => `res://${attr(tag, "name") ?? "?"}`);
  // -gunit_test_name matches substrings; GUT reports the others as pending, so drop them.
  const kept = args.name ? parsed.filter((r) => r.test.endsWith(`::${args.name}`) || r.status !== "skipped") : parsed;
  const broken = brokenGutFiles(ctx, result, kept, args.name);
  const results = [...withOutput(kept, parseGutOutput(result.stdout)), ...broken];
  const warning = exitWarning("gut", result.code, results.filter((r) => r.status === "failed").length);
  return { results, notes: [], ...(warning ? { exitCode: result.code!, warning } : {}) };
}

async function runGdunit(ctx: Ctx, args: RunArgs, timeoutS: number, dir: string): Promise<Run> {
  const reportDir = `.godot/mcp/test/${basename(dir)}`;
  const cli = ["-s", `res://${GDUNIT_CLI}`, "--ignoreHeadlessMode", "-c", "-rd", reportDir, "-rc", "1"];
  let targets = args.paths
    ? withoutCovered(ctx.project, args.paths)
    : testDirs(ctx.project.root).map((d) => `res://${d}`);
  if (args.name) {
    const withTest = discover(ctx.project.root, "gdunit", args.paths).filter((f) => f.tests.includes(args.name!));
    if (!withTest.length)
      fail(`No GdUnit4 test named ${args.name}${inPaths(args)}; see godot_test {action: "discover"}.`);
    targets = withTest.map((f) => f.path);
    for (const f of withTest) {
      const suite = f.path.slice(f.path.lastIndexOf("/") + 1).replace(/\.gd$/, "");
      for (const t of f.tests) if (t !== args.name) cli.push("-i", `${suite}:${t}`);
    }
  }
  if (!targets.length) fail("No res://test or res://tests folder; pass `path`.");
  for (const t of targets) cli.push("-a", t);
  const result = await runProcess(ctx, cli, timeoutS, "gdunit", dir);
  const reports = existsSync(dir) ? readdirSync(dir).filter((d) => d.startsWith("report_")) : [];
  const report = reports.sort().at(-1);
  const xml = report ? join(dir, report, "results.xml") : "";
  if (!xml || !existsSync(xml)) {
    const broken = brokenGdunitFiles(result.stderr);
    if (broken.length)
      return { results: broken, notes: ["GdUnit4 runs no tests while a file in the selection does not compile."] };
    throw new RunCrash(`GdUnit4 did not write results (exit code ${result.code}): ${leftBehind(result, "gdunit")}`);
  }
  const console = parseGdunitConsole(result.stdout);
  const parsed = parseJunit(
    readFileSync(xml, "utf8"),
    (tag) => `res://${attr(tag, "package") ? `${attr(tag, "package")}/` : ""}${attr(tag, "name")}.gd`,
  ).map((r) => {
    // The report strips the colours that mark a string diff; the console keeps them.
    const shown = console.failures.get(r.test);
    return r.status === "failed" && shown && shown.at === r.at ? { ...r, message: shown.message } : r;
  });
  const results = withOutput(parsed, console.output);
  const failed = results.filter((r) => r.status === "failed").length;
  const warning = exitWarning("gdunit", result.code, failed, console.orphans);
  return {
    results,
    notes: [],
    ...(console.orphans ? { orphans: console.orphans } : {}),
    ...(warning ? { exitCode: result.code!, warning } : {}),
  };
}

async function runBuiltin(ctx: Ctx, args: RunArgs, timeoutS: number, dir: string): Promise<Run> {
  const deadline = Date.now() + timeoutS * 1000;
  const results: TestResult[] = [];
  const notes: string[] = [];
  const skip: string[] = [];
  let timedOut: string | undefined;
  // A hanging or crashing test ends the process; restart after it so the remaining tests still run.
  for (let round = 0; round < 50; round++) {
    const log = join(dir, `run${round}.log`);
    const user = [
      ...(args.paths ?? []).map((p) => `--file=${p}`),
      ...(args.name ? [`--test=${args.name}`] : []),
      ...skip.map((id) => `--skip=${id}`),
    ];
    const cli = ["--headless", "--path", ctx.project.root, "--log-file", log, "-s", `res://${BUILTIN_RUNNER}`];
    if (user.length) cli.push("--", ...user);
    const run = await runToEnd(ctx.godotBin(), cli, {
      cwd: ctx.project.root,
      env: testEnv(dir),
      timeoutMs: Math.max(1000, deadline - Date.now()),
    });
    const text = existsSync(log) ? readFileSync(log, "utf8") : run.stdout + run.stderr;
    const parsed = parseBuiltinLog(text);
    results.push(...parsed.results.map((r) => (r.output ? { ...r, output: clipOutput(r.output) } : r)));
    // Scripts that failed to load are skipped by path in later rounds, tests by id.
    skip.push(...parsed.results.map((r) => r.test));
    if (parsed.done) break;
    if (!parsed.open) {
      if (run.timedOut)
        throw new RunTimeout(`Tests timed out after ${timeoutS} s before a test started; raise timeout.`);
      throw new RunCrash(`The test runner stopped before any test (exit code ${run.code}): ${tail(run)}`);
    }
    const why = run.timedOut
      ? `timed out (whole run limited to ${timeoutS} s)`
      : `crashed the engine (exit code ${run.code})`;
    results.push({ test: parsed.open, status: "failed", message: why });
    skip.push(parsed.open);
    if (run.timedOut || Date.now() >= deadline) {
      notes.push(`Stopped after ${parsed.open} ${why}; later tests did not run.`);
      if (run.timedOut) timedOut = `${parsed.open} ${why}`;
      break;
    }
  }
  return { results, notes, ...(timedOut ? { timedOut } : {}) };
}

/**
 * Removes a run's folder. On Windows a program the tests left running can hold a file in it, which
 * must not cost the run its results: removeOldRuns takes the folder later.
 */
export function removeRun(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch (error) {
    log(`Could not remove ${dir}: ${(error as Error).message}`);
  }
}

/**
 * Run folders that stayed behind. No run lasts a day, so none is in use by another server. Like the
 * storage cleanup, it deletes nothing through a link, which can lead out of the project.
 */
export function removeOldRuns(base: string): void {
  if (realpathSync(base) !== base) return;
  for (const name of readdirSync(base)) {
    const dir = join(base, name);
    if (!/^(gut|gdunit|builtin)-[A-Za-z0-9]{6}$/.test(name)) continue;
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (stat?.isDirectory() && stat.mtimeMs < Date.now() - DAY) removeRun(dir);
  }
}

const inPaths = (args: RunArgs) => (args.paths ? ` in ${args.paths.join(", ")}` : "");

/** Runs the selection once. */
async function runOnce(ctx: Ctx, framework: Framework, args: RunArgs, timeoutS: number): Promise<Run> {
  const base = join(ctx.project.mcpDir, "test");
  mkdirSync(base, { recursive: true });
  removeOldRuns(base);
  const dir = mkdtempSync(join(base, framework + "-"));
  try {
    if (framework === "gut") return await runGut(ctx, args, timeoutS, dir);
    if (framework === "gdunit") return await runGdunit(ctx, args, timeoutS, dir);
    return await runBuiltin(ctx, args, timeoutS, dir);
  } finally {
    removeRun(dir);
  }
}

export async function runTests(ctx: Ctx, framework: Framework, args: RunArgs): Promise<Record<string, unknown>> {
  await ensureImported(ctx);
  const timeoutS = args.timeout ?? 300;
  const repeat = args.repeat ?? 1;
  const started = Date.now();
  const runs: Run[] = [];
  const notes: string[] = [];
  // With repeat, a crashed run is recorded and the next one starts; a timeout stops the repeats.
  for (let i = 1; i <= repeat; i++) {
    let run: Run;
    try {
      run = await runOnce(ctx, framework, args, timeoutS);
    } catch (error) {
      if (repeat === 1) throw error;
      if (error instanceof RunTimeout) run = { results: [], notes: [], timedOut: error.message };
      else if (error instanceof RunCrash) run = { results: [], notes: [], crashed: error.message };
      else throw error;
    }
    runs.push(run);
    notes.push(...run.notes);
    if (run.timedOut) {
      if (i < repeat) notes.push(`Run ${i} timed out; the remaining ${repeat - i} did not run.`);
      break;
    }
  }
  const last = runs.at(-1)!;
  const layout = {
    gut: "extend GutTest",
    gdunit: "extend GdUnitTestSuite",
    builtin: "follow the built-in runner layout",
  }[framework];
  const rule = `test scripts must ${layout} and define test_ functions.`;
  if (!runs.some((r) => r.results.length || r.crashed || r.timedOut || r.exitCode))
    fail(`${framework} ran no tests${inPaths(args)}${args.name ? ` named ${args.name}` : ""}; ${rule}`);
  // A run that stopped early has a note or an error that says so.
  const complete = runs.filter((r) => !r.crashed && !r.timedOut && !r.notes.length);
  const unrun = (args.paths ?? []).filter((p) => complete.some((r) => !r.results.some((t) => isUnder(p, t.test))));
  if (unrun.length && args.name) notes.push(`No test named ${args.name} ran in ${unrun.join(", ")}.`);
  const missed = unrun.length && !args.name ? `No tests ran in ${unrun.join(", ")}; ${rule}` : undefined;
  const results = last.results;
  const count = (s: TestResult["status"]) => results.filter((r) => r.status === s).length;
  const failures = results.filter((r) => r.status === "failed").map(({ status: _s, ms: _m, ...r }) => r);
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  const slowest =
    seconds >= 10 || args.verbose
      ? results
          .filter((r) => r.ms !== undefined)
          .sort((a, b) => b.ms! - a.ms!)
          .slice(0, 5)
          .map((r) => ({ test: r.test, ms: r.ms! }))
      : [];
  const { warning: repeated, ...aggregate } = repeat > 1 ? aggregateRuns(runs) : {};
  const warning = [hiddenErrors(ctx), missed, last.warning, repeated].filter(Boolean).join(" ");
  return {
    framework,
    tests: results.length,
    passed: count("passed"),
    failed: failures.length,
    ...(count("skipped") ? { skipped: count("skipped") } : {}),
    seconds,
    ...(repeat > 1
      ? {
          runs: runs.length,
          passed_per_run: runs.map((run) => run.results.filter((result) => result.status === "passed").length),
        }
      : {}),
    ...(last.exitCode !== undefined ? { exit_code: last.exitCode } : {}),
    ...(last.orphans ? { orphans: last.orphans } : {}),
    ...(warning ? { warning } : {}),
    ...(failures.length ? { failures } : {}),
    ...aggregate,
    ...(slowest.length ? { slowest } : {}),
    ...(notes.length ? { notes: [...new Set(notes)] } : {}),
    ...(args.verbose && results.length ? { results } : {}),
  };
}
