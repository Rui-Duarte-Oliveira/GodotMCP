/**
 * Runs tests once in a headless Godot process and turns the framework's report into
 * `{tests, passed, failed, skipped, failures: [{test, message, at}]}`.
 * GUT and GdUnit4 write JUnit XML; the built-in runner prints markers that are paired with the errors
 * Godot logs in between.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Ctx } from "../context.ts";
import { fail } from "../errors.ts";
import { runToEnd, type RunResult } from "../procs.ts";
import { BUILTIN_RUNNER, discover, GDUNIT_CLI, GUT_CLI, gutConfig, testDirs, type Framework } from "./discover.ts";

export interface TestResult {
  test: string;
  status: "passed" | "failed" | "skipped";
  message?: string;
  at?: string;
  ms?: number;
}

export interface RunArgs {
  path?: string;
  name?: string;
  timeout?: number;
  verbose?: boolean;
}

const clip = (s: string, n = 400) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);
const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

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
        const message = body(failure[3] ?? "") || attr(failure[2] ?? failure[5] ?? "", "message") || "failed";
        result.message = clip(message.replace(/\s*\n\s*at (line \d+|'[^']*' in \S+)\s*$/, "").replace(/\s+/g, " "));
        const gdunitAt =
          /\bin (res:\/\/\S+:\d+)/.exec(message) ??
          /(res:\/\/\S+\.gd:\d+)/.exec(attr(failure[2] ?? "", "message") ?? "");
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
  type Running = { id: string; errors: Array<{ message: string; at?: string }> };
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
        current = { id, errors: [] };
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
    }
  }
  return { results, ...(current ? { open: current.id } : {}), done };
}

/** Frameworks need the global class cache, which only an editor scan writes. */
async function ensureImported(ctx: Ctx): Promise<void> {
  const dir = join(ctx.project.root, ".godot");
  if (existsSync(join(dir, "global_script_class_cache.cfg")) || existsSync(join(dir, "uid_cache.bin"))) return;
  await runToEnd(ctx.godotBin(), ["--headless", "--path", ctx.project.root, "--import"], { timeoutMs: 300000 });
}

function workDir(ctx: Ctx, name: string): string {
  const dir = join(ctx.project.mcpDir, "test", name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  return dir;
}

function tail(result: RunResult, n = 6): string {
  return strip(result.stdout + result.stderr)
    .split("\n")
    .filter((l) => l.trim() && !/^Godot Engine v/.test(l))
    .slice(-n)
    .join(" | ");
}

function lastStarted(output: string, framework: Framework): string | undefined {
  const text = strip(output);
  if (framework === "gdunit") {
    const m = [...text.matchAll(/(res:\/\/\S+\.gd) > (\S+) STARTED/g)].at(-1);
    return m ? `${m[1]}::${m[2]}` : undefined;
  }
  const scripts = [...text.matchAll(/^(res:\/\/\S+\.gd)\s*$/gm)].at(-1);
  const test = [...text.matchAll(/^\* (test_\w+)/gm)].at(-1);
  return scripts && test ? `${scripts[1]}::${test[1]}` : undefined;
}

async function runProcess(ctx: Ctx, args: string[], timeoutS: number, framework: Framework): Promise<RunResult> {
  const result = await runToEnd(ctx.godotBin(), ["--headless", "--path", ctx.project.root, ...args], {
    cwd: ctx.project.root,
    timeoutMs: timeoutS * 1000,
  });
  if (result.timedOut) {
    const last = lastStarted(result.stdout, framework);
    fail(`Tests timed out after ${timeoutS} s${last ? ` in ${last}` : ""}; fix that test or raise \`timeout\`.`);
  }
  return result;
}

async function runGut(ctx: Ctx, args: RunArgs, timeoutS: number): Promise<TestResult[]> {
  const out = join(workDir(ctx, "gut"), "results.xml");
  const cli = ["-s", `res://${GUT_CLI}`, "-gexit", "-gdisable_colors", `-gjunit_xml_file=${out}`];
  if (args.path) cli.push("-gconfig=", `-gtest=${args.path}`);
  else if (!gutConfig(ctx.project.root)) {
    const dirs = testDirs(ctx.project.root);
    if (!dirs.length) fail("No res://test or res://tests folder; pass `path` or add a .gutconfig.json with dirs.");
    cli.push("-gconfig=", `-gdir=${dirs.map((d) => `res://${d}`).join(",")}`, "-ginclude_subdirs");
  }
  if (args.name) cli.push(`-gunit_test_name=${args.name}`);
  const result = await runProcess(ctx, cli, timeoutS, "gut");
  if (!existsSync(out)) fail(`GUT did not write results (exit code ${result.code}): ${tail(result)}`);
  const results = parseJunit(readFileSync(out, "utf8"), (tag) => `res://${attr(tag, "name") ?? "?"}`);
  // -gunit_test_name matches substrings; GUT reports the others as pending, so drop them.
  return args.name ? results.filter((r) => r.test.endsWith(`::${args.name}`) || r.status !== "skipped") : results;
}

async function runGdunit(ctx: Ctx, args: RunArgs, timeoutS: number): Promise<TestResult[]> {
  workDir(ctx, "gdunit");
  const reportDir = ".godot/mcp/test/gdunit";
  const cli = ["-s", `res://${GDUNIT_CLI}`, "--ignoreHeadlessMode", "-c", "-rd", reportDir, "-rc", "1"];
  const files = discover(ctx.project.root, "gdunit");
  let targets = args.path ? [args.path] : testDirs(ctx.project.root).map((d) => `res://${d}`);
  if (args.name) {
    const withTest = files.filter((f) => f.tests.includes(args.name!) && (!args.path || f.path === args.path));
    if (!withTest.length)
      fail(
        `No GdUnit4 test named ${args.name}${args.path ? ` in ${args.path}` : ""}; see godot_test {action: "discover"}.`,
      );
    targets = withTest.map((f) => f.path);
    for (const f of withTest) {
      const suite = f.path.slice(f.path.lastIndexOf("/") + 1).replace(/\.gd$/, "");
      for (const t of f.tests) if (t !== args.name) cli.push("-i", `${suite}:${t}`);
    }
  }
  if (!targets.length) fail("No res://test or res://tests folder; pass `path`.");
  for (const t of targets) cli.push("-a", t);
  const result = await runProcess(ctx, cli, timeoutS, "gdunit");
  const dir = join(ctx.project.root, reportDir);
  const reports = existsSync(dir) ? readdirSync(dir).filter((d) => d.startsWith("report_")) : [];
  const report = reports.sort().at(-1);
  const xml = report ? join(dir, report, "results.xml") : "";
  if (!xml || !existsSync(xml)) fail(`GdUnit4 did not write results (exit code ${result.code}): ${tail(result)}`);
  return parseJunit(
    readFileSync(xml, "utf8"),
    (tag) => `res://${attr(tag, "package") ? `${attr(tag, "package")}/` : ""}${attr(tag, "name")}.gd`,
  );
}

async function runBuiltin(
  ctx: Ctx,
  args: RunArgs,
  timeoutS: number,
): Promise<{ results: TestResult[]; notes: string[] }> {
  const dir = workDir(ctx, "builtin");
  const deadline = Date.now() + timeoutS * 1000;
  const results: TestResult[] = [];
  const notes: string[] = [];
  const skip: string[] = [];
  // A hanging or crashing test ends the process; restart after it so the remaining tests still run.
  for (let round = 0; round < 50; round++) {
    const log = join(dir, `run${round}.log`);
    const user = [
      ...(args.path ? [`--file=${args.path}`] : []),
      ...(args.name ? [`--test=${args.name}`] : []),
      ...(skip.length ? [`--skip=${skip.join(",")}`] : []),
    ];
    const cli = ["--headless", "--path", ctx.project.root, "--log-file", log, "-s", `res://${BUILTIN_RUNNER}`];
    if (user.length) cli.push("--", ...user);
    const run = await runToEnd(ctx.godotBin(), cli, {
      cwd: ctx.project.root,
      timeoutMs: Math.max(1000, deadline - Date.now()),
    });
    const text = existsSync(log) ? readFileSync(log, "utf8") : run.stdout + run.stderr;
    const parsed = parseBuiltinLog(text);
    results.push(...parsed.results);
    // Scripts that failed to load are skipped by path in later rounds, tests by id.
    skip.push(...parsed.results.map((r) => r.test));
    if (parsed.done) break;
    if (!parsed.open) fail(`The test runner stopped before any test (exit code ${run.code}): ${tail(run)}`);
    const why = run.timedOut
      ? `timed out (whole run limited to ${timeoutS} s)`
      : `crashed the engine (exit code ${run.code})`;
    results.push({ test: parsed.open, status: "failed", message: why });
    skip.push(parsed.open);
    if (run.timedOut || Date.now() >= deadline) {
      notes.push(`Stopped after ${parsed.open} ${why}; later tests did not run.`);
      break;
    }
  }
  return { results, notes };
}

export async function runTests(ctx: Ctx, framework: Framework, args: RunArgs): Promise<Record<string, unknown>> {
  if (args.path) args.path = ctx.project.normalize(args.path);
  if (args.path && !existsSync(ctx.project.abs(args.path)))
    fail(`${args.path} does not exist; see godot_test {action: "discover"}.`);
  await ensureImported(ctx);
  const timeoutS = args.timeout ?? 300;
  const started = Date.now();
  let results: TestResult[];
  let notes: string[] = [];
  if (framework === "gut") results = await runGut(ctx, args, timeoutS);
  else if (framework === "gdunit") results = await runGdunit(ctx, args, timeoutS);
  else ({ results, notes } = await runBuiltin(ctx, args, timeoutS));
  if (!results.length && !notes.length) {
    const base = {
      gut: "extend GutTest",
      gdunit: "extend GdUnitTestSuite",
      builtin: "follow the built-in runner layout",
    }[framework];
    fail(
      `${framework} ran no tests${args.path ? ` in ${args.path}` : ""}${args.name ? ` named ${args.name}` : ""}; test scripts must ${base} and define test_ functions.`,
    );
  }
  const count = (s: TestResult["status"]) => results.filter((r) => r.status === s).length;
  const failures = results.filter((r) => r.status === "failed").map(({ status: _s, ms: _m, ...r }) => r);
  return {
    framework,
    tests: results.length,
    passed: count("passed"),
    failed: count("failed"),
    ...(count("skipped") ? { skipped: count("skipped") } : {}),
    seconds: Math.round((Date.now() - started) / 100) / 10,
    ...(failures.length ? { failures } : {}),
    ...(notes.length ? { notes } : {}),
    ...(args.verbose ? { results } : {}),
  };
}
