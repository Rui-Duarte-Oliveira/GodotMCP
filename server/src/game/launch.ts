import { existsSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { callScope, type Ctx } from "../context.ts";
import { appExecutable } from "../config.ts";
import { crashStatus } from "../editor/exits.ts";
import { savingScenes } from "../editor/saving.ts";
import { fail } from "../errors.ts";
import { spawnTracked, stopChild } from "../procs.ts";
import { assertRuntimeInstalled } from "../project/install.ts";
import { attachOutput, exitOutput } from "./output.ts";
import { ending, type Run } from "./runs.ts";

export interface StartOptions {
  mode?: "editor" | "process";
  replace?: boolean;
  scene?: string;
  script?: string;
  args?: string[];
  build?: string;
  headless?: boolean;
  background?: boolean;
  /** Extra environment variables of a process run. Never logged or listed: they may hold secrets. */
  env?: Record<string, string>;
  /** Wait for the process to end and return its exit code and output (a command-line runner). */
  untilExit?: boolean;
  timeoutMs: number;
}

export interface StartResult {
  run: string;
  mode: "editor" | "process";
  pid?: number;
  ready?: boolean;
  startup_errors?: number;
  first_error?: string;
  /** An editor run shown in the editor's Game view. */
  embedded?: boolean;
  saved?: string[];
  also_saved?: string[];
  note?: string;
  exited?: number;
  output?: string[];
  exit_code?: number | null;
  crashed?: string;
  seconds?: number;
  /** Lines the run printed in all; godot_logs pages them. */
  lines?: number;
}

/** Starts the game from the editor (play) or as a process this server owns. */
export async function startRun(ctx: Ctx, opts: StartOptions): Promise<StartResult> {
  try {
    const result = await startOne(ctx, opts);
    if (result.ready !== undefined) {
      const errors = ctx.runs.get(result.run).lines.filter((line) => line.level === "error");
      const first = errors[0];
      if (first) {
        result.startup_errors = errors.length;
        result.first_error = [first.text, first.stack?.[0]].filter(Boolean).join(" at ").slice(0, 400);
      }
    }
    ctx.runs.lastStartError = undefined;
    return result;
  } catch (error) {
    ctx.runs.lastStartError = (error as Error).message;
    throw error;
  }
}

/** The engine options agents try in args, which reach only the game. */
const ENGINE_OPTIONS = [
  "--resolution",
  "--position",
  "--screen",
  "--windowed",
  "--fullscreen",
  "--maximized",
  "--headless",
  "--disable-vsync",
  "--max-fps",
  "--fixed-fps",
  "--time-scale",
  "--rendering-method",
  "--rendering-driver",
];

/** A game may use the same names, so this is not refused. */
function warnEngineOptions(args: string[]): void {
  if (args.some((arg) => /^(--script|-s)(=|$)/.test(arg)))
    callScope
      .getStore()
      ?.warnings.push(
        'args follow -- and go to the game. Use godot_run start with script: "res://validator.gd" to launch a standalone script.',
      );
  const found = args.filter((arg) => ENGINE_OPTIONS.includes(arg.split("=")[0]!));
  if (found.length)
    callScope
      .getStore()
      ?.warnings.push(
        `${found.join(", ")} went to the game, not to Godot; use headless: true for no window, or start with mode: "process" and set the window, VSync or frame rate through DisplayServer and Engine in godot_exec {target: "game"}.`,
      );
}

async function startOne(ctx: Ctx, opts: StartOptions): Promise<StartResult> {
  if (opts.script) {
    ctx.assertNotPaused();
    if (!ctx.config.allow_exec) fail("allow_exec is disabled in godot-mcp.json, so godot_run cannot launch a script.");
    if (
      opts.scene !== undefined ||
      opts.build !== undefined ||
      opts.mode === "editor" ||
      opts.background ||
      opts.untilExit === false
    )
      fail("Run a script on its own as a process with until_exit enabled, without scene, build or background.");
    const script = ctx.project.normalize(opts.script);
    if (
      !script.startsWith("res://") ||
      !/\.gd$/i.test(script) ||
      !statSync(ctx.project.abs(script), { throwIfNoEntry: false })?.isFile()
    )
      fail("Pass an existing .gd script inside the project, such as res://validator.gd.");
    opts = { ...opts, script, headless: opts.headless ?? true, untilExit: true };
  }
  if (opts.background && (opts.headless || opts.mode === "editor" || opts.build))
    fail("Use background for a rendered process run of the project.");
  if (opts.replace) {
    await syncEditorRuns(ctx);
    for (const run of ctx.runs.running()) await stopRun(ctx, run);
  }
  const needsProcess = opts.build || opts.background || opts.headless || opts.env || opts.untilExit;
  const mode = opts.mode ?? (!needsProcess && ctx.editor.readInfo() ? "editor" : "process");
  // Without the autoload the game starts but never answers; say so now instead of after the timeout.
  if (!opts.build && !opts.script) assertRuntimeInstalled(ctx.project.root);
  warnEngineOptions([...ctx.config.run_args, ...(opts.args ?? [])]);
  if (mode === "editor") {
    if (opts.build) fail('An exported build runs as a process; use mode: "process".');
    if (opts.headless) fail('headless applies to process runs; use mode: "process".');
    if (opts.env) fail('env needs mode: "process"; the editor starts its games itself.');
    if (opts.untilExit) fail('until_exit needs mode: "process".');
    return startEditorRun(ctx, opts);
  }
  if (opts.background) {
    // Godot chooses focus before the autoload runs. The feature confines the setting to this launch.
    const feature = "godot_mcp_background";
    // Godot for macOS moves a new window onto the screen and activates the app before our code runs.
    if (process.platform === "darwin")
      callScope.getStore()?.warnings.push("On macOS a background game can show and take focus while it starts.");
    const features = [opts.env?.GODOT_EDITOR_CUSTOM_FEATURES ?? process.env.GODOT_EDITOR_CUSTOM_FEATURES, feature]
      .filter(Boolean)
      .join(",");
    const env = { ...opts.env, GODOT_EDITOR_CUSTOM_FEATURES: features, GODOT_MCP_BACKGROUND: "1" };
    const release = await ctx.files.addTemporary(
      "res://override.cfg",
      `[display]\nwindow/size/no_focus.${feature}=true\n`,
    );
    try {
      return await startProcessRun(ctx, { ...opts, env }, release);
    } finally {
      release();
    }
  }
  return startProcessRun(ctx, opts);
}

async function startEditorRun(ctx: Ctx, opts: StartOptions): Promise<StartResult> {
  const scene = opts.scene ? ctx.project.normalize(opts.scene) : undefined;
  const args = [...ctx.config.run_args, ...(opts.args ?? [])];
  const paths = await ctx.editor.call<string[]>("files.may_save", { play: true });
  const played = await savingScenes(
    ctx,
    paths,
    () =>
      ctx.editor.call<{ saved: string[] }>(
        "run.play",
        { ...(scene ? { scene } : {}), ...(args.length ? { args } : {}) },
        opts.timeoutMs + 10000,
      ),
    "play",
  );
  // Outside savingScenes: what the developer or the game saves during the wait is not this session's.
  const reply = await ctx.editor.call<{ session: number; ready: boolean }>(
    "run.wait",
    { timeout_ms: opts.timeoutMs },
    opts.timeoutMs + 10000,
  );
  const run = ctx.runs.editorRun(reply.session) ?? ctx.runs.addEditorRun(reply.session);
  run.target = scene ?? "main scene";
  if (reply.ready) run.ready = true;
  const out: StartResult = { run: run.id, mode: "editor", ready: Boolean(run.ready) };
  if (played.saved.length) out.saved = played.saved;
  if (played.also_saved?.length) out.also_saved = played.also_saved;
  if (!run.ready)
    out.note = `The game's runtime helper did not answer within ${Math.round(opts.timeoutMs / 1000)} s; is the McpRuntime autoload enabled?`;
  else if (
    ((await ctx.runs.call(run.id, "ping", {}, 5000).catch(() => undefined)) as { embedded?: boolean } | undefined)
      ?.embedded
  ) {
    out.embedded = true;
    out.note =
      'Embedded in the editor\'s Game view (possibly floating), which sets the window size; start with mode: "process" for a window of its own (resizable, full resolution).';
  }
  return out;
}

/** `onConnected` runs once a waited-for game (untilExit) has started and so read its settings. */
async function startProcessRun(ctx: Ctx, opts: StartOptions, onConnected?: () => void): Promise<StartResult> {
  const id = ctx.runs.newId();
  let bin = ctx.godotBin();
  let args: string[];
  let target: string;
  if (opts.script) {
    target = opts.script;
    args = ["--path", ctx.project.root, "--script", target];
    ctx.appendLog("exec.log", `--- ${new Date().toISOString()} godot_run script ${JSON.stringify(target)}\n`);
  } else if (opts.build) {
    const path = isAbsolute(opts.build) ? opts.build : resolve(ctx.project.root, opts.build.replace(/^res:\/\//, ""));
    if (!existsSync(path)) fail(`Build ${path} does not exist; export it first with godot_export.`);
    if (/\.(pck|zip)$/i.test(path)) {
      args = ["--main-pack", path];
    } else {
      const program = /\.app\/?$/.test(path) ? appExecutable(path) : path;
      const runnable =
        program && (process.platform === "win32" ? /\.exe$/i.test(path) : (statSync(program).mode & 0o111) !== 0);
      if (!runnable)
        fail(`${path} is not executable; pass the exported binary (.exe on Windows, .app on macOS) or its .pck.`);
      bin = program;
      args = [];
    }
    target = path;
  } else {
    args = ["--path", ctx.project.root];
    if (opts.scene) args.push(ctx.project.normalize(opts.scene));
    target = opts.scene ? ctx.project.normalize(opts.scene) : "main scene";
  }
  if (opts.headless) args.unshift("--headless");
  if (opts.background) args.unshift("--windowed", "--position", "-9999,-9999", "--audio-driver", "Dummy");
  const userArgs = [...ctx.config.run_args, ...(opts.args ?? [])];
  if (userArgs.length) args.push("--", ...userArgs);
  const env = {
    ...process.env,
    ...opts.env,
    ...(opts.script ? { GODOT_MCP_WORKER: "1" } : await ctx.runs.hub.env(id)),
  };
  const child = spawnTracked(bin, args, {
    cwd: ctx.project.root,
    windowsHide: opts.background,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const closed = child.outputDone;
  const run: Run = ctx.runs.add({
    id,
    kind: "process",
    background: opts.background,
    child,
    startedAt: Date.now(),
    lines: [],
    nextLine: 1,
    target,
  });
  attachOutput(ctx, run, child);
  child.on("exit", (code, signal) => {
    run.exitCode = code;
    // Stopping a game that hangs ends it with SIGKILL, which is not a crash.
    if (!child.killed) run.crash = crashStatus(code, signal);
    run.ready = false;
    run.endedAt = Date.now();
  });
  child.on("error", (error) => {
    ctx.runs.push(run, { stream: "err", level: "error", text: `Could not start ${bin}: ${error.message}` });
    run.exitCode ??= null;
  });
  if (opts.untilExit) {
    if (onConnected) ctx.runs.hub.waitFor(id, opts.timeoutMs, closed).then(onConnected, () => {});
    return untilExit(ctx, run, closed, opts.timeoutMs);
  }
  const out: StartResult = { run: id, mode: "process", pid: child.pid, ready: false };
  try {
    await ctx.runs.hub.waitFor(id, opts.timeoutMs, closed);
  } catch {
    // Reported below with the run left running.
  }
  if (run.exitCode !== undefined) {
    const errors = run.lines.filter((l) => l.level === "error");
    // A game that quits by itself without errors (a one-shot script, a test scene) did run.
    if (run.exitCode === 0 && !errors.length)
      return { run: id, mode: "process", ready: false, exited: 0, output: run.lines.slice(-20).map((l) => l.text) };
    const cause = errors[0]?.text ?? run.lines.at(-1)?.text ?? "";
    fail(
      `The game ${run.crash ? "crashed" : "exited"} during startup (${run.crash ?? `code ${run.exitCode}`})${cause ? `: ${cause.slice(0, 300)}` : ""}; see godot_logs {run: "${id}"}.`,
    );
  }
  run.ready = ctx.runs.hub.connected(id);
  out.ready = run.ready;
  if (!run.ready) {
    out.note = `The game is running but its runtime helper did not connect within ${Math.round(opts.timeoutMs / 1000)} s (release build, or addon autoload disabled?); godot_game will not work.`;
  }
  return out;
}

/** Waits for a process run to end: its exit code is a result, not a failure. */
async function untilExit(ctx: Ctx, run: Run, closed: Promise<void>, timeoutMs: number): Promise<StartResult> {
  let timer: NodeJS.Timeout | undefined;
  const timedOut = await Promise.race([
    closed.then(() => false),
    new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(true), timeoutMs))),
  ]);
  clearTimeout(timer);
  if (timedOut && run.exitCode === undefined) {
    await stopRun(ctx, run);
    fail(`The run did not exit within ${Math.round(timeoutMs / 1000)} s, so it was stopped; raise timeout.`);
  }
  await closed;
  return {
    run: run.id,
    mode: "process",
    exit_code: run.exitCode,
    ...(run.crash ? { crashed: run.crash } : {}),
    seconds: Math.round(((run.endedAt ?? Date.now()) - run.startedAt) / 100) / 10,
    output: exitOutput(run, 100, true),
    lines: run.nextLine - 1,
  };
}

/** Resolves when the run has exited. */
function exited(run: Run): Promise<void> {
  return new Promise((resolve) => {
    const check = () => (run.exitCode !== undefined ? resolve() : setTimeout(check, 100));
    check();
  });
}

/** Stops a run and waits until it is gone. */
export async function stopRun(ctx: Ctx, run: Run): Promise<{ run: string; stopped: boolean; code?: number | null }> {
  if (run.exitCode !== undefined) return { run: run.id, stopped: false, code: run.exitCode };
  if (run.kind === "process" && run.child) {
    await stopChild(run.child);
    await exited(run);
  } else {
    const reply = await ctx.editor.call<{ stopped: boolean }>("run.stop", { session: run.debugSession ?? -1 }, 60000);
    if (!reply.stopped) {
      const list = await ctx.editor.call<{ sessions: Array<{ session: number }> }>("run.list");
      if (list.sessions.some((s) => s.session === run.debugSession))
        fail(`The editor did not stop run ${run.id}; stop it with the editor's Stop button.`);
    }
    if (run.exitCode === undefined) ctx.runs.endEditorRun(run);
  }
  return { run: run.id, stopped: true, code: run.exitCode };
}

/** Adds games the developer started from the editor (F5) that this server has not seen yet. */
export async function syncEditorRuns(ctx: Ctx): Promise<void> {
  if (!ctx.editor.readInfo()) return;
  try {
    await ctx.editor.connect();
  } catch {
    return;
  }
  const list = await ctx.editor.call<{ sessions: Array<{ session: number; ready: boolean; pid: number }> }>("run.list");
  const live = new Set(list.sessions.map((s) => s.session));
  for (const run of ctx.runs.running()) {
    if (run.kind === "editor" && !live.has(run.debugSession ?? -1)) ctx.runs.endEditorRun(run);
  }
  for (const s of list.sessions) {
    const known = ctx.runs.editorRun(s.session);
    if (known) {
      known.ready ||= s.ready;
      known.pid ||= s.pid;
      continue;
    }
    const run = ctx.runs.addEditorRun(s.session, { ready: s.ready, pid: s.pid, target: "started in the editor" });
    // It started before this server was listening: fetch what it printed so far.
    const backlog = await ctx.editor
      .call<{ entries: unknown[] }>("run.log", { session: s.session })
      .catch(() => ({ entries: [] }));
    ctx.runs.addEntries(run, backlog.entries);
  }
}

export interface WaitOptions {
  for: "ready" | "exit" | "log" | "condition";
  pattern?: string;
  condition?: string;
  since?: number;
  timeoutMs: number;
}

/** Waits for the game to be ready, to exit, to print a matching line or for a condition to hold. */
export async function waitRun(ctx: Ctx, run: Run, opts: WaitOptions): Promise<Record<string, unknown>> {
  const deadline = Date.now() + opts.timeoutMs;
  const secs = `${Math.round(opts.timeoutMs / 1000)} s`;
  const poll = async (test: () => unknown, message: string): Promise<void> => {
    while (!test()) {
      if (Date.now() > deadline) fail(message);
      await sleep(100);
    }
  };
  switch (opts.for) {
    case "ready":
      await poll(
        () => run.ready || run.exitCode !== undefined,
        `Run ${run.id} was not ready after ${secs}; check godot_logs.`,
      );
      if (!run.ready) fail(`Run ${run.id} ${ending(run)} before it was ready; see godot_logs.`);
      return { run: run.id, ready: true };
    case "exit":
      await poll(() => run.exitCode !== undefined, `Run ${run.id} was still running after ${secs}.`);
      return {
        run: run.id,
        exited: true,
        exit_code: run.exitCode,
        ...(run.crash ? { crashed: run.crash } : {}),
        output: exitOutput(run, 10),
      };
    case "log": {
      if (!opts.pattern) fail('wait for "log" needs pattern (a regular expression).');
      const re = regex(opts.pattern);
      const since = opts.since ?? 0;
      let hit: Run["lines"][number] | undefined;
      await poll(() => {
        hit = run.lines.find((l) => l.n > since && re.test(l.text));
        return hit || run.exitCode !== undefined;
      }, `No output line matched /${opts.pattern}/ within ${secs}.`);
      if (!hit) fail(`Run ${run.id} ${ending(run)} without printing a line matching /${opts.pattern}/.`);
      return { run: run.id, line: hit.text, cursor: hit.n };
    }
    case "condition": {
      if (!opts.condition) fail('wait for "condition" needs condition (a GDScript expression).');
      if (!run.ready) await waitRun(ctx, run, { for: "ready", timeoutMs: opts.timeoutMs });
      const left = Math.max(1000, deadline - Date.now());
      return ctx.runs.call(
        run.id,
        "game.wait",
        { condition: opts.condition, timeout_ms: left },
        left + 5000,
      ) as Promise<Record<string, unknown>>;
    }
  }
}

export function regex(pattern: string): RegExp {
  try {
    return new RegExp(pattern);
  } catch {
    fail(`pattern /${pattern}/ is not a valid regular expression.`);
  }
}
