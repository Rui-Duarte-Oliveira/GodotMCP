import { stripAnsi } from "../godot-text.ts";

export interface TestResult {
  test: string;
  status: "passed" | "failed" | "skipped";
  message?: string;
  at?: string;
  ms?: number;
  output?: string[];
}

/** One run of the selection. */
export interface RunOutcome {
  results: TestResult[];
  /** Exit code of a runner that exited non-zero although no test failed. */
  exitCode?: number;
  /** Why the runner produced no results. */
  crashed?: string;
  /** Why the run was stopped at the timeout. */
  timedOut?: string;
}

const SGR = /\x1b\[([0-9;]*)m/g;
export const clip = (s: string, n = 400) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);

/** A failure message as the result shows it: one line, without GdUnit's or GUT's trailing location. */
export function cleanMessage(message: string): string {
  const body = message.replace(/\s+at (line \d+|'[^']*' in res:\/\/.+?:\d+)\s*$/, "");
  // Keep spaces inside GdUnit's quoted values and collapse the runners' formatting.
  return clip(body.replace(/'[^'\r\n]*'|\s+/g, (part) => (part.startsWith("'") ? part : " ")));
}

/**
 * Turns GdUnit's background-coloured diff spans into text markers. GdUnit colours characters only
 * in the expected value with a red background (SUB_COLOR) and characters only in the actual value
 * with a green one (ADD_COLOR); they become [-…-] and {+…+}. Other escape codes are dropped.
 */
export function markDiffs(ansi: string): string {
  let out = "";
  let plain = "";
  let bg: "sub" | "add" | undefined;
  let open: "sub" | "add" | undefined;
  const close = () => {
    if (open) out += open === "sub" ? "-]" : "+}";
    open = undefined;
  };
  let last = 0;
  const text = (s: string) => {
    if (!s) return;
    if (bg !== "sub") plain += s;
    if (bg !== open) {
      close();
      if (bg) out += bg === "sub" ? "[-" : "{+";
      open = bg;
    }
    out += s;
  };
  for (const m of ansi.matchAll(SGR)) {
    text(ansi.slice(last, m.index));
    last = m.index + m[0].length;
    const codes = m[1]!.split(";").map(Number);
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i]!;
      if (c === 0 || c === 49) bg = undefined;
      else if ((c === 38 || c === 48) && codes[i + 1] === 2) {
        if (c === 48) {
          const [r = 0, g = 0] = codes.slice(i + 2, i + 4);
          bg = r > g ? "sub" : g > r ? "add" : undefined;
        }
        i += 4;
      } else if ((c === 38 || c === 48) && codes[i + 1] === 5) i += 2;
    }
  }
  text(ansi.slice(last));
  close();
  // Remove only coloured deletions. Literal marker characters may be part of the actual value.
  return /Expecting:\s*'[^'\n]{0,80}'\s*but was\s*'[^'\n]{0,80}'/.test(plain) ? plain : out;
}

/** Printed lines kept per failure: at most 20 lines and about 2 KB. */
export function clipOutput(lines: string[]): string[] | undefined {
  const kept: string[] = [];
  let size = 0;
  for (const line of lines) {
    if (kept.length === 20 || size + line.length > 2048) {
      kept.push(`… ${lines.length - kept.length} more lines`);
      break;
    }
    kept.push(line);
    size += line.length + 1;
  }
  return kept.length ? kept : undefined;
}

export interface GdunitConsole {
  /** First failure of each failed test, diffs marked: "res://x.gd::test" → message and location. */
  failures: Map<string, { message: string; at?: string }>;
  /** Lines each test printed between its STARTED and result lines. */
  output: Map<string, string[]>;
  orphans?: number;
}

const GDUNIT_STATUS = /^\s*(res:\/\/.+?\.gd) > (.+?) (STARTED|PASSED|FAILED|ERRORS?|SKIPPED|FLAKY)\b/;

/** Reads GdUnit4's console (`-c`, with its colour codes) for what the JUnit report leaves out. */
export function parseGdunitConsole(raw: string): GdunitConsole {
  const failures = new Map<string, { message: string; at?: string }>();
  const output = new Map<string, string[]>();
  let running: string | undefined;
  let printed: string[] = [];
  let report: { id: string; lines: string[] } | undefined;
  const finishReport = () => {
    if (!report) return;
    const text = markDiffs(report.lines.join("\n")).trim();
    const at = /\bin (res:\/\/.+?:\d+)/.exec(text)?.[1];
    if (text && !failures.has(report.id))
      failures.set(report.id, { message: cleanMessage(text), ...(at ? { at } : {}) });
    report = undefined;
  };
  for (const line of raw.replace(/\r/g, "").split("\n")) {
    const plain = stripAnsi(line);
    const status = GDUNIT_STATUS.exec(plain);
    if (status) {
      finishReport();
      const id = `${status[1]}::${status[2]}`;
      if (status[3] === "STARTED") {
        running = id;
        printed = [];
      } else {
        if (running === id && printed.length) output.set(id, printed);
        running = undefined;
        if (/^(FAILED|ERRORS?)$/.test(status[3]!)) report = { id, lines: [] };
      }
      continue;
    }
    if (report) {
      if (/^\s*Report:\s*$/.test(plain)) continue;
      if (!plain.trim()) finishReport();
      else report.lines.push(line);
      continue;
    }
    if (running && plain.trim()) printed.push(plain.trimEnd());
  }
  finishReport();
  const orphans = [...raw.matchAll(/\|\s*(\d+) orphans\s*\|/g)].at(-1)?.[1];
  return { failures, output, ...(orphans && Number(orphans) > 0 ? { orphans: Number(orphans) } : {}) };
}

/** Lines each GUT test printed: after its "* test_x" line, minus GUT's own result lines. */
export function parseGutOutput(raw: string): Map<string, string[]> {
  const output = new Map<string, string[]>();
  let script: string | undefined;
  let id: string | undefined;
  for (const line of stripAnsi(raw).replace(/\r/g, "").split("\n")) {
    const test = /^\* (test_\w+)/.exec(line);
    if (/^\d+\/\d+ passed\.|^=+$/.test(line)) id = undefined;
    else if (/^res:\/\/.+\.gd\s*$/i.test(line)) {
      script = line.trim();
      id = undefined;
    } else if (test && script) id = `${script}::${test[1]}`;
    else if (id && line.trim() && !/^\s+(\[\w+\]|at line \d+)/.test(line)) {
      const printed = output.get(id) ?? [];
      printed.push(line.trimEnd());
      output.set(id, printed);
    }
  }
  return output;
}

/** GdUnit4's or GUT's exit code when it says more than the results: a CI run counts it as failed. */
export function exitWarning(
  framework: "gut" | "gdunit",
  code: number | null,
  failed: number,
  orphans?: number,
): string | undefined {
  if (code === null || code === 0 || failed > 0) return undefined;
  if (framework === "gdunit" && code === 101)
    return `GdUnit exited 101: ${orphans ?? "some"} orphan node(s); a CI run counts this as a failure. Free them, or see the test's orphan report.`;
  if (framework === "gut" && code === 1) return undefined;
  const name = framework === "gut" ? "GUT" : "GdUnit";
  return `${name} exited ${code} although no test failed; a CI run counts this as a failure.`;
}

export interface Aggregate {
  failed_runs?: number;
  warning?: string;
  failed_runs_detail?: Array<{
    run: number;
    exit_code?: number;
    crashed?: true;
    timed_out?: true;
    failures: Array<{ test: string; message: string }>;
    more?: number;
  }>;
  flaky?: Array<{ test: string; failed: number }>;
}

/**
 * Sums up repeated runs. A run failed when a test failed, the runner crashed or timed out, or it
 * exited non-zero; each failed run keeps its own messages, so a passing last run hides nothing.
 * Flaky tests failed in some of the runs they ran in, not all.
 */
export function aggregateRuns(runs: RunOutcome[]): Aggregate {
  const detail: NonNullable<Aggregate["failed_runs_detail"]> = [];
  const counts = new Map<string, { ran: number; failed: number }>();
  runs.forEach((run, i) => {
    const failed = run.results.filter((r) => r.status === "failed");
    for (const r of run.results) {
      if (r.status === "skipped") continue;
      const c = counts.get(r.test) ?? { ran: 0, failed: 0 };
      c.ran++;
      if (r.status === "failed") c.failed++;
      counts.set(r.test, c);
    }
    if (!failed.length && run.exitCode === undefined && !run.crashed && !run.timedOut) return;
    const reason = run.crashed ?? run.timedOut;
    const shown = failed.slice(0, reason ? 4 : 5);
    detail.push({
      run: i + 1,
      ...(run.exitCode !== undefined ? { exit_code: run.exitCode } : {}),
      ...(run.crashed ? { crashed: true as const } : {}),
      ...(run.timedOut ? { timed_out: true as const } : {}),
      failures: [
        ...shown.map((r) => ({ test: r.test, message: clip(r.message ?? "failed") })),
        ...(reason ? [{ test: "(runner)", message: clip(reason) }] : []),
      ],
      ...(failed.length > shown.length ? { more: failed.length - shown.length } : {}),
    });
  });
  if (!detail.length) return {};
  const flaky = [...counts]
    .filter(([, c]) => c.failed > 0 && c.failed < c.ran)
    .map(([test, c]) => ({ test, failed: c.failed }));
  return {
    failed_runs: detail.length,
    warning: `${detail.length} of ${runs.length} runs failed; see failed_runs_detail.`,
    failed_runs_detail: detail,
    ...(flaky.length ? { flaky } : {}),
  };
}
