import { callScope, type Ctx } from "../context.ts";
import { fail } from "../errors.ts";
import { answerMs, inProject, settles } from "../tools/queue.ts";
import type { Framework } from "./discover.ts";
import { runTests, type RunArgs } from "./run.ts";
import type { TestProgress } from "./worker.ts";

const keepMs = Number(process.env.GODOT_MCP_RESULT_MS ?? 600000);

export interface TestJob {
  name: string;
  start: number;
  progress: TestProgress;
  controller: AbortController;
  warnings: string[];
  done: Promise<Record<string, unknown>>;
  waiting?: boolean;
  finished?: number;
  expiry?: NodeJS.Timeout;
}

function jobFor(ctx: Ctx, name: string): TestJob {
  return (
    ctx.areas.tests?.get(name) ??
    fail(`No test result named "${name}" here. Check godot_test status on the connection that started it.`)
  );
}

function status(job: TestJob) {
  return {
    result_name: job.name,
    ...(job.finished ? { finished: true } : { running: "godot_test run" }),
    seconds: Math.round(((job.finished ?? Date.now()) - job.start) / 1000),
    ...job.progress,
  };
}

export function testStatus(ctx: Ctx, name?: string) {
  return name ? status(jobFor(ctx, name)) : { runs: [...(ctx.areas.tests?.values() ?? [])].map(status) };
}

/** Keep only the structured report. The runner still removes its temporary user data on exit. */
export function startTests(ctx: Ctx, framework: Framework, args: RunArgs, name?: string) {
  if (!name) return inProject(() => runTests(ctx, framework, args));
  if (!ctx.areas.tests) {
    const jobs = new Map<string, TestJob>();
    ctx.areas.tests = jobs;
    ctx.cleanups.push(async () => {
      for (const job of jobs.values()) job.controller.abort();
      await Promise.allSettled([...jobs.values()].map((job) => job.done));
      for (const job of jobs.values()) clearTimeout(job.expiry);
      jobs.clear();
    });
  }
  const jobs = ctx.areas.tests;
  if (jobs.has(name)) fail(`Test result "${name}" already exists. Use godot_test wait or choose another result_name.`);
  if (jobs.size >= 16) fail("Collect a test result with godot_test wait before starting another named run.");

  const controller = new AbortController();
  const warnings: string[] = [];
  const progress = { framework, iteration: 1, tests_started: 0 };
  const start = Date.now();
  // The launch request ends immediately. Only an explicit cancel or disconnect stops this worker.
  const done = inProject(() =>
    callScope.run({ signal: controller.signal, warnings, progress: () => {} }, () =>
      ctx.session.during(() => runTests(ctx, framework, { ...args, progress })),
    ),
  );
  const job: TestJob = { name, start, progress, controller, done, warnings };
  jobs.set(name, job);
  const finish = () => {
    job.finished = Date.now();
    job.expiry = setTimeout(() => jobs.delete(name), keepMs).unref();
  };
  void done.then(finish, finish);
  return {
    ...status(job),
    hint: "Use godot_test status for progress or godot_test wait with this result_name for the report.",
  };
}

/** A cancelled wait leaves both the test and its eventual result alone. */
export async function waitTests(ctx: Ctx, name: string) {
  const job = jobFor(ctx, name);
  if (job.waiting) fail(`Another call is waiting for "${name}". Use godot_test status for progress.`);
  job.waiting = true;
  try {
    const scope = callScope.getStore();
    if (!(await settles(job.done, answerMs, scope?.signal)) || scope?.signal.aborted) return status(job);
    scope?.warnings.push(...job.warnings);
    clearTimeout(job.expiry);
    ctx.areas.tests!.delete(name);
    return job.done;
  } finally {
    job.waiting = false;
  }
}

export async function cancelTests(ctx: Ctx, name: string) {
  const job = jobFor(ctx, name);
  if (job.finished) fail(`Tests "${name}" already finished. Collect the report with godot_test wait.`);
  job.controller.abort();
  await job.done.catch(() => {});
  clearTimeout(job.expiry);
  ctx.areas.tests!.delete(name);
  return { cancelled: name };
}
