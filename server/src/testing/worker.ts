import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { callScope, type Ctx } from "../context.ts";
import { fail } from "../errors.ts";
import { stripAnsi } from "../godot-text.ts";
import { runToEnd, stopChild, type RunResult } from "../procs.ts";
import type { Framework } from "./discover.ts";

export interface TestProgress {
  framework: Framework;
  iteration: number;
  tests_started: number;
  last_test?: string;
}

// GdUnit clears user://tmp after every suite. Report directories alone cannot isolate it.
function testEnv(dir: string): NodeJS.ProcessEnv {
  const home = join(dir, "home");
  mkdirSync(home, { recursive: true });
  if (process.platform === "win32") return { APPDATA: home, LOCALAPPDATA: home };
  if (process.platform === "darwin") return { HOME: home };
  return { XDG_DATA_HOME: home, XDG_CACHE_HOME: home, XDG_CONFIG_HOME: home };
}

/** Follow test starts without keeping a second copy of the runner's output. */
function onLine(progress: TestProgress) {
  let script: string | undefined;
  return (raw: string) => {
    const line = stripAnsi(raw).trimEnd();
    let id: string | undefined;
    if (progress.framework === "gdunit") {
      const m = /^\s*(res:\/\/.+?\.gd) > (.+?) STARTED\b/.exec(line);
      if (m) id = `${m[1]}::${m[2]}`;
    } else if (progress.framework === "gut") {
      if (/^res:\/\/.+\.gd$/i.test(line)) script = line;
      const test = /^\* (test_\w+)/.exec(line);
      if (script && test) id = `${script}::${test[1]}`;
    } else id = /^MCP_TEST BEGIN (.+)$/.exec(line)?.[1];
    if (id) {
      progress.last_test = id;
      progress.tests_started++;
    }
  };
}

/** Only this test's import or current runner is ours to stop on cancellation. */
export async function testWorker(
  ctx: Ctx,
  args: string[],
  timeoutMs: number,
  dir?: string,
  progress?: TestProgress,
): Promise<RunResult> {
  const signal = callScope.getStore()?.signal;
  const check = () => {
    if (signal?.aborted) fail("The test run was cancelled.");
  };
  check();
  let cancel: (() => void) | undefined;
  const result = await runToEnd(ctx.godotBin(), ["--headless", "--path", ctx.project.root, ...args], {
    cwd: ctx.project.root,
    env: { ...process.env, ...(dir ? testEnv(dir) : {}), GODOT_MCP_WORKER: "1" },
    timeoutMs,
    onSpawn: (child) => {
      cancel = () => void stopChild(child);
      signal?.addEventListener("abort", cancel, { once: true });
      if (progress && child.stdout)
        createInterface({ input: child.stdout, crlfDelay: Infinity }).on("line", onLine(progress));
    },
  }).finally(() => {
    if (cancel) signal?.removeEventListener("abort", cancel);
  });
  check();
  return result;
}
