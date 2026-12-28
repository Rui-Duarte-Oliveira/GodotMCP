/** Test files that did not load. GUT leaves them out and passes; GdUnit4 then runs no test at all. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Ctx } from "../context.ts";
import { stripAnsi } from "../godot-text.ts";
import type { RunResult } from "../procs.ts";
import { clip, type TestResult } from "./report.ts";

interface LoadError {
  file: string;
  result: TestResult;
  /** GDScript backtrace of the load, innermost call first. */
  callers: string[];
}

/** Scripts Godot could not load, with what its compiler logged for each. */
export function parseLoadErrors(stderr: string): LoadError[] {
  const failed: LoadError[] = [];
  let errors: Array<{ message: string; at: string }> = [];
  const lines = stripAnsi(stderr).split(/\r?\n/);
  lines.forEach((line, i) => {
    const next = lines[i + 1] ?? "";
    const message = /^SCRIPT ERROR: ((?:Parse|Compile) Error: .+)$/.exec(line)?.[1];
    const at = /^\s+at: GDScript::reload \((res:\/\/.+:\d+)\)$/.exec(next)?.[1];
    if (message && at) errors.push({ message, at });
    // Godot logs this line after the compiler's errors for the script and the helpers it uses.
    const file = /^ERROR: Failed to load script "(res:\/\/.+)" with error/.exec(line)?.[1];
    if (!file || !/^\s+at: load \(/.test(next)) return;
    const callers: string[] = [];
    for (let j = i + 2; /^\s+(GDScript backtrace|\[\d+\])/.test(lines[j] ?? ""); j++)
      if (/^\s+\[/.test(lines[j]!)) callers.push(lines[j]!);
    const why = errors.map((e) => e.message).join("; ");
    failed.push({
      file,
      result: {
        test: file,
        status: "failed",
        message: clip(`failed to load${why ? `: ${why}` : ""}`),
        ...(errors[0] ? { at: errors[0].at } : {}),
      },
      callers,
    });
    errors = [];
  });
  return failed;
}

const unique = (results: TestResult[]) => [...new Map(results.map((r) => [r.test, r])).values()];

/** Files that GdUnit4's scan for suites could not load, or that a suite loaded meanwhile: each stops the run. */
export function brokenGdunitFiles(stderr: string): TestResult[] {
  const scanned = (e: LoadError) => e.callers.some((c) => c.includes("_load_is_test_suite (res://addons/gdUnit4/"));
  return unique(
    parseLoadErrors(stderr)
      .filter(scanned)
      .map((e) => e.result),
  );
}

/** Test files that GUT could not load. `ran` are its results; with `name`, only files that may hold that test. */
export function brokenGutFiles(ctx: Ctx, run: RunResult, ran: TestResult[], name?: string): TestResult[] {
  const errors = parseLoadErrors(run.stderr);
  // A script that a test file loads while GUT collects it has that file as its innermost caller.
  const broken = errors
    .filter((e) => e.callers[0]?.includes("(res://addons/gut/"))
    .filter((e) => e.callers.some((c) => c.includes("(res://addons/gut/test_collector.gd:")))
    .map((e) => e.result);
  // Without errors or backtraces (hidden by the project, or Godot 4.4), GUT's own warning is what is left.
  const ignored = /^\[WARNING\]:\s+Ignoring script (.+) because it does not extend GutTest/gm;
  for (const [, given] of stripAnsi(run.stdout).replace(/\r/g, "").matchAll(ignored)) {
    const test = ctx.project.normalize(given!);
    if (broken.some((r) => r.test === test) || ran.some((r) => r.test.startsWith(`${test}::`))) continue;
    if (!existsSync(ctx.project.abs(test)) || !bases(source(ctx, test), "^").some(isGutTest)) continue;
    const logged = errors.find((e) => e.file === test)?.result;
    const message = "failed to load, and Godot logged no reason; check it with godot_validate";
    broken.push(logged ?? { test, status: "failed", message });
  }
  return unique(broken).filter((r) => {
    if (!existsSync(ctx.project.abs(r.test))) return false;
    return !name || !ran.length || mayHold(source(ctx, r.test), name);
  });
}

/** A script without its comments. */
const source = (ctx: Ctx, path: string) => readFileSync(ctx.project.abs(path), "utf8").replace(/#.*/g, "");

const bases = (text: string, start = "\\b") =>
  [...text.matchAll(new RegExp(`${start}extends\\s+("[^"]+"|'[^']+'|[\\w.]+)`, "gm"))].map((m) => m[1]!);

const isGutTest = (base: string) => /^(GutTest|["']res:\/\/addons\/gut\/test\.gd["'])$/.test(base);

/** Whether a script defines a test that GUT selects by `name` (a substring), or may inherit one. */
function mayHold(text: string, name: string): boolean {
  const functions = [...text.matchAll(/\bfunc\s+(\w+)/g)].map((m) => m[1]!);
  return functions.some((f) => f.includes(name)) || bases(text).some((b) => !isGutTest(b));
}

/** A warning when the project hides the errors that show which files and checks failed. */
export function hiddenErrors(ctx: Ctx): string | undefined {
  const system = { win32: "windows", darwin: "macos" }[process.platform as string] ?? "linux";
  const cpu = process.arch === "arm64" ? "arm64" : "x86_64";
  const tags = [system, "pc", "debug", "editor", "editor_runtime", "64", cpu, "single", "threads"];
  const setting = /^run\/disable_stderr(?:\.([\w.]+))?\s*=\s*(true|false)/gm;
  const override = join(ctx.project.root, "override.cfg");
  const text = `${ctx.project.projectGodotText()}\n${existsSync(override) ? readFileSync(override, "utf8") : ""}`;
  const values = new Map([...text.matchAll(setting)].map((m) => [m[1] ?? "", m[2]]));
  // The first override with a tag that fits this run beats the plain setting, wherever that stands.
  const applies = [...values.keys()].find((key) => key.split(".").some((tag) => tags.includes(tag)));
  if (values.get(applies ?? "") !== "true") return undefined;
  return "Cannot verify this result: the project hides Godot's errors (application/run/disable_stderr), so broken test files and failed checks can go unnoticed; turn that setting off and run again.";
}
