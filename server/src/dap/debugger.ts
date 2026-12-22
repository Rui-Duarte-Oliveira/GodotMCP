import { readFileSync } from "node:fs";
import { basename, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Ctx } from "../context.ts";
import { fail } from "../errors.ts";
import { startRun } from "../game/launch.ts";
import { DapClient, type DapEvent } from "./client.ts";

/** Where the game is stopped. */
interface Stop {
  reason: string;
  text?: string;
  at: number;
  /** The editor's own record of the stop, when the debug adapter did not see it happen. */
  editor?: EditorBreak;
}

/** The editor debugger's view of a stopped game (run.break). */
interface EditorBreak {
  session: number;
  stopped: boolean;
  reason?: string;
  can_debug?: boolean;
  stack?: string[];
  file?: string;
  line?: number;
}

interface Breakpoint {
  line: number;
  condition?: string;
}

export interface DebugState {
  client?: DapClient;
  stop?: Stop;
  /** Breakpoints by absolute script path; kept across sessions and sent on launch/attach. */
  breakpoints: Map<string, Breakpoint[]>;
  stopWaiters: Set<() => void>;
  ended: boolean;
  lastPause: number;
  /**
   * Godot 4.4's editor crashes when the debug adapter removes a breakpoint, so there breakpoints
   * are only ever added: lines sent per script (for this editor pid) stay set, and stops at lines
   * that are no longer ours are continued automatically.
   */
  addOnly: boolean;
  sent: Map<string, Set<number>>;
  editorPid?: number;
}

interface Variable {
  name: string;
  value: string;
  type?: string;
  variablesReference: number;
}

interface Frame {
  id: number;
  name: string;
  line: number;
  source?: { path?: string };
}

const THREAD = 1;
const STEP_OUT_MAX = 200;

function state(ctx: Ctx): DebugState {
  if (ctx.areas.dap) return ctx.areas.dap;
  const state: DebugState = {
    breakpoints: new Map(),
    stopWaiters: new Set(),
    ended: true,
    lastPause: 0,
    addOnly: false,
    sent: new Map(),
  };
  ctx.areas.dap = state;
  ctx.cleanups.push(() => state.client?.close());
  return state;
}

/** The session's client while it is connected and the game has not ended. */
function live(s: DebugState): DapClient | undefined {
  return s.client && !s.client.closed && !s.ended ? s.client : undefined;
}

function session(ctx: Ctx): DapClient {
  return (
    live(state(ctx)) ??
    fail(
      'No debug session; start one with godot_debug {action: "launch"} or attach to a running game with {action: "attach"}.',
    )
  );
}

function stopped(ctx: Ctx): DapClient {
  const client = session(ctx);
  if (!state(ctx).stop)
    fail('The game is running; pause it or wait for a breakpoint with godot_debug {action: "wait"}.');
  return client;
}

/** Opens a debug adapter connection to the editor serving this project. */
async function open(ctx: Ctx): Promise<DapClient> {
  const s = state(ctx);
  if (live(s)) fail('A debug session is already active; end it with godot_debug {action: "stop"} first.');
  s.client?.close();
  await editorVersion(ctx);
  const ports = await ctx.editor.call<{ dap: number }>("code.ports", {});
  const info = ctx.editor.info;
  if (info?.pid !== s.editorPid) s.sent.clear();
  s.editorPid = info?.pid;
  s.addOnly = /^4\.[0-4]\./.test(info?.godot_version ?? "");
  const client = new DapClient();
  try {
    await client.connect(ports.dap, 3000);
  } catch {
    fail(
      `The editor's debug adapter is not listening on port ${ports.dap}; another Godot editor may hold it. Close it or restart this editor with godot_editor start.`,
    );
  }
  client.onEvent = (e) => onEvent(s, client, e);
  client.onClose = () => {
    if (s.client === client) {
      s.ended = true;
      s.stop = undefined;
      wake(s);
    }
  };
  await client.request("initialize", {
    clientID: "godot-mcp",
    adapterID: "godot",
    linesStartAt1: true,
    columnsStartAt1: true,
    pathFormat: "path",
    supportsVariableType: true,
  });
  s.client = client;
  s.stop = undefined;
  s.ended = false;
  return client;
}

function wake(s: DebugState): void {
  for (const w of [...s.stopWaiters]) w();
}

function onEvent(s: DebugState, client: DapClient, e: DapEvent): void {
  if (s.client !== client) return;
  if (e.event === "stopped") {
    // Godot follows a pause outside script code with an empty "exception" stop; it is the same stop.
    if (e.body.reason === "exception" && !e.body.text && s.stop && Date.now() - s.lastPause < 1000) return;
    void filterStop(s, client, e.body);
  } else if (e.event === "continued") {
    s.stop = undefined;
  } else if (e.event === "terminated" || e.event === "exited") {
    s.ended = true;
    s.stop = undefined;
    wake(s);
  }
}

/** Applies breakpoint conditions (Godot's adapter has none) before reporting a stop. */
async function filterStop(s: DebugState, client: DapClient, body: Record<string, unknown>): Promise<void> {
  if (body.reason === "breakpoint") {
    try {
      const frames = await stackFrames(client);
      const top = frames[0];
      const bp = top?.source?.path ? s.breakpoints.get(top.source.path)?.find((b) => b.line === top.line) : undefined;
      if (!bp && s.addOnly && top?.source?.path && s.sent.get(top.source.path)?.has(top.line)) {
        await client.request("continue", { threadId: THREAD });
        return;
      }
      if (bp?.condition && top) {
        const value = await evaluated(client, bp.condition, top.id);
        // Continuing here would hide a mistyped condition: the breakpoint would just never stop.
        if (!value) body = { ...body, text: `The breakpoint's condition failed: ${evalFailure(bp.condition)}` };
        else if (["false", "0", "<null>", "", "0.0"].includes(value.value)) {
          await client.request("continue", { threadId: THREAD });
          return;
        }
      }
    } catch {
      // Report the stop as is.
    }
  }
  s.stop = {
    reason: String(body.reason ?? "pause"),
    ...(body.text ? { text: String(body.text) } : {}),
    at: Date.now(),
  };
  wake(s);
}

/** Waits until the game stops (or the session ends). */
function waitStop(s: DebugState, timeoutMs: number): Promise<boolean> {
  if (s.stop) return Promise.resolve(true);
  if (s.ended) return Promise.resolve(false);
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      s.stopWaiters.delete(done);
      resolve(Boolean(s.stop));
    };
    const timer = setTimeout(done, timeoutMs);
    s.stopWaiters.add(done);
  });
}

async function stackFrames(client: DapClient): Promise<Frame[]> {
  const r = await client.request<{ stackFrames?: Frame[] }>("stackTrace", { threadId: THREAD });
  return (r.stackFrames ?? []) as Frame[];
}

function res(ctx: Ctx, path: string | undefined): string {
  if (!path) return "?";
  try {
    return ctx.project.res(path);
  } catch {
    return path;
  }
}

function frameText(ctx: Ctx, f: Frame): string {
  return `${f.name} ${res(ctx, f.source?.path)}:${f.line}`;
}

/** A DAP Source. Godot reads `name` and `checksums` without checking, and logs an engine error when they are missing. */
function dapSource(abs: string): { path: string; name: string; checksums: never[] } {
  return { path: abs, name: basename(abs), checksums: [] };
}

/**
 * A script path the way Godot's adapter writes it in stack frames, forward slashes even on Windows
 * ("C:/game/x.gd"); breakpoints are keyed by it so a stop finds its breakpoint.
 */
function dapPath(abs: string): string {
  return sep === "\\" ? abs.replaceAll("\\", "/") : abs;
}

/** DAP value text to a compact value: numbers, bools and null as JSON, the rest as text. */
export function compactValue(value: string, type?: string): unknown {
  if (value === "<null>") return null;
  // Objects arrive as an opaque instance id; the class (and `refs` to expand it) say more.
  if (/^<EncodedObjectAsID#-?\d+>$/.test(value)) return `<${type || "Object"}>`;
  value = value.replace(/<EncodedObjectAsID#-?\d+>/g, "<Object>");
  if (value === "true" || value === "false") return value === "true";
  if (/^-?\d+(\.\d+)?(e[-+]?\d+)?$/.test(value) && type !== "String") return Number(value);
  if (
    type &&
    /^(Vector|Rect|Color|Transform|Basis|Quaternion|Plane|AABB|Projection)/.test(type) &&
    value.startsWith("(")
  ) {
    return `${type}${value}`;
  }
  return value;
}

/** Godot can answer `variables` with an error until the stop's variable data has arrived. */
async function variables(client: DapClient, ref: number): Promise<Variable[]> {
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await client.request<{ variables?: Variable[] }>("variables", { variablesReference: ref });
      return r.variables ?? [];
    } catch (error) {
      if (attempt >= 40) throw error;
      await sleep(50);
    }
  }
}

/**
 * The value of an expression in a frame, or undefined when it failed. Godot answers a failed
 * expression with null and no error, so it is sent inside an array: only one that worked comes
 * back as an array, a null value included.
 */
async function evaluated(client: DapClient, expression: string, frameId: number): Promise<Variable | undefined> {
  const r = await client.request<{ result: string; variablesReference: number }>("evaluate", {
    expression: `[${expression}]`,
    frameId,
    context: "repl",
  });
  if (!(r.variablesReference > 0)) return undefined;
  const items = (await variables(client, r.variablesReference)).filter((v) => v.name !== "size");
  return items.length === 1 ? items[0] : undefined;
}

const evalFailure = (expression: string) =>
  `Godot could not evaluate "${expression}"; use one expression (no statements) with names this function or its script knows.`;

async function scopeRef(client: DapClient, frame: number, scope: string): Promise<number> {
  const r = await client.request<{ scopes?: Array<{ name: string; variablesReference: number }> }>("scopes", {
    frameId: frame,
  });
  const found = (r.scopes ?? []).find((sc) => String(sc.name).toLowerCase() === scope);
  if (!found)
    fail(
      `Frame ${frame} has no ${scope} scope; scopes: ${(r.scopes ?? []).map((x) => String(x.name).toLowerCase()).join(", ")}.`,
    );
  return found.variablesReference;
}

async function readVars(client: DapClient, ref: number): Promise<Record<string, unknown>> {
  const vars: Record<string, unknown> = {};
  const refs: Record<string, number> = {};
  for (const v of await variables(client, ref)) {
    vars[v.name] = compactValue(v.value, v.type);
    if (v.variablesReference > 0) refs[v.name] = v.variablesReference;
  }
  return Object.keys(refs).length ? { vars, refs } : { vars };
}

/** Everything about the current stop in one result: reason, location, stack and locals. */
async function describeStop(ctx: Ctx): Promise<Record<string, unknown>> {
  const s = state(ctx);
  const client = session(ctx);
  if (!s.stop) return { running: true };
  const frames = await stackFrames(client).catch(() => [] as Frame[]);
  const out: Record<string, unknown> = { reason: s.stop.reason, ...(s.stop.text ? { error: s.stop.text } : {}) };
  const top = frames[0];
  if (!top) {
    if (s.stop.editor?.stack?.length)
      return {
        ...out,
        ...editorStop(ctx, s.stop.editor),
        note: "The game stopped before this debug session attached, so locals and eval are unavailable; continue, and the next stop has them.",
      };
    return {
      ...out,
      note: "Stopped outside script code (no GDScript on the stack); set a breakpoint to inspect variables.",
    };
  }
  out.file = res(ctx, top.source?.path);
  out.line = top.line;
  out.function = top.name;
  out.stack = frames.slice(0, 10).map((f) => frameText(ctx, f));
  try {
    out.locals = (await readVars(client, await scopeRef(client, top.id, "locals"))).vars;
  } catch {
    // Locals are a convenience here; `variables` reports errors properly.
  }
  return out;
}

export async function launch(ctx: Ctx, scene?: string): Promise<unknown> {
  const target = !scene || scene === "main" || scene === "current" ? (scene ?? "main") : ctx.project.normalize(scene);
  if (target.startsWith("res://") && (await editorVersion(ctx)).startsWith("4.4.")) {
    // Godot 4.4's adapter always launches the main scene: play the scene from the editor and attach.
    await startRun(ctx, { mode: "editor", scene: target, timeoutMs: 30000 });
    return {
      ...((await attach(ctx)) as object),
      note: "Godot 4.4 cannot launch a given scene under the debugger; it was played from the editor and attached.",
    };
  }
  const client = await open(ctx);
  const s = state(ctx);
  const started = Date.now();
  const launching = client.request(
    "launch",
    {
      project: ctx.project.root,
      scene: target,
      ...(ctx.config.run_args.length ? { playArgs: ctx.config.run_args } : {}),
    },
    60000,
  );
  launching.catch(() => {});
  try {
    const first = await Promise.race([
      launching.then(() => "launched"),
      client.waitEvent((e) => e.event === "initialized", 10000),
    ]);
    if (!first) fail("The debug adapter did not initialize; restart the editor and retry.");
    await sendAllBreakpoints(ctx, client);
    await client.request("configurationDone");
    await launching;
  } catch (error) {
    client.close();
    s.ended = true;
    const message = (error as Error).message;
    if (/different paths/.test(message)) {
      fail(
        "The debug adapter on this port belongs to another Godot editor; close that editor or restart this one with godot_editor start.",
      );
    }
    throw error;
  }
  const run = await findRun(ctx, started);
  if (run) run.target = target === "main" ? "main scene" : target;
  return { debugging: true, ...(run ? { run: run.id } : {}), breakpoints: countBreakpoints(s) };
}

/** Connects to the editor serving this project and returns its Godot version. */
async function editorVersion(ctx: Ctx): Promise<string> {
  try {
    await ctx.editor.connect();
  } catch {
    fail(
      'The debugger runs in the Godot editor; start it with godot_editor {action: "start"} (headless works) and retry.',
    );
  }
  return ctx.editor.info?.godot_version ?? "";
}

async function findRun(ctx: Ctx, since: number) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const run = ctx.runs.running().find((r) => r.kind === "editor" && r.startedAt >= since - 1000);
    if (run) return run;
    await sleep(100);
  }
  return undefined;
}

export async function attach(ctx: Ctx): Promise<unknown> {
  const client = await open(ctx);
  const s = state(ctx);
  try {
    await client.request("attach", { project: ctx.project.root });
  } catch (error) {
    client.close();
    s.ended = true;
    if (/isn't one/.test((error as Error).message)) {
      fail(
        'No game started from the editor is running; start one with godot_run {action: "start"} or use godot_debug {action: "launch"}.',
      );
    }
    throw error;
  }
  await sendAllBreakpoints(ctx, client);
  await client.request("configurationDone").catch(() => {});
  // A game that broke (error or breakpoint) before we attached sends no stop; the editor's debugger
  // still knows about it, and the adapter's stack may show it.
  if (!s.stop) {
    const held = await editorBreak(ctx);
    if (held) s.stop = fromEditor(held);
    else if ((await stackFrames(client).catch(() => [])).length) s.stop = { reason: "break", at: Date.now() };
  }
  const run = ctx.runs.running().find((r) => r.kind === "editor");
  return {
    debugging: true,
    ...(run ? { run: run.id } : {}),
    breakpoints: countBreakpoints(s),
    ...(s.stop ? { stopped: true, ...(s.stop.text ? { error: s.stop.text } : {}) } : {}),
  };
}

/** The editor debugger's record of a stopped game started from the editor, if one is stopped. */
async function editorBreak(ctx: Ctx): Promise<EditorBreak | undefined> {
  if (!ctx.editor.readInfo()) return undefined;
  try {
    const b = await ctx.editor.call<EditorBreak>("run.break", {});
    return b.stopped ? b : undefined;
  } catch {
    return undefined;
  }
}

function fromEditor(b: EditorBreak): Stop {
  // The adapter's own words for the same stops, so a result reads the same however it was seen.
  return {
    reason: b.can_debug ? "breakpoint" : "exception",
    ...(b.reason && !b.can_debug ? { text: b.reason } : {}),
    at: Date.now(),
    editor: b,
  };
}

function editorStop(ctx: Ctx, b: EditorBreak): Record<string, unknown> {
  const stack = (b.stack ?? []).map((f) =>
    f.replace(/\(((?:[A-Za-z]:)?\/[^:)]+)/, (_m, p: string) => `(${res(ctx, p)}`),
  );
  return { ...(b.file ? { file: res(ctx, b.file), line: b.line } : {}), stack: stack.slice(0, 10) };
}

function countBreakpoints(s: DebugState): number {
  return [...s.breakpoints.values()].reduce((n, list) => n + list.length, 0);
}

async function sendAllBreakpoints(ctx: Ctx, client: DapClient): Promise<void> {
  for (const abs of state(ctx).breakpoints.keys()) await sendBreakpoints(ctx, client, abs);
}

async function sendBreakpoints(ctx: Ctx, client: DapClient, abs: string): Promise<boolean[]> {
  const s = state(ctx);
  const lines = new Set((s.breakpoints.get(abs) ?? []).map((b) => b.line));
  if (s.addOnly) {
    const sent = s.sent.get(abs) ?? new Set();
    for (const line of sent) lines.add(line);
    s.sent.set(abs, lines);
  }
  const r = await client.request<{ breakpoints?: Array<{ verified?: boolean }> }>("setBreakpoints", {
    source: dapSource(abs),
    breakpoints: [...lines].sort((a, b) => a - b).map((line) => ({ line })),
  });
  return (r.breakpoints ?? []).map((b) => b.verified !== false);
}

/** True when the line belongs to a `static func` (Godot cannot evaluate expressions there). */
function inStaticFunc(abs: string, line: number): boolean {
  let lines: string[];
  try {
    lines = readFileSync(abs, "utf8").split("\n");
  } catch {
    return false;
  }
  for (let i = Math.min(line, lines.length) - 1; i >= 0; i--) {
    const m = /^\s*(static\s+)?func\s/.exec(lines[i]!);
    if (m) return Boolean(m[1]);
  }
  return false;
}

export async function setBreakpoint(ctx: Ctx, path: string, line: number, condition?: string): Promise<unknown> {
  const abs = dapPath(ctx.project.abs(path));
  let lines: string[];
  try {
    lines = readFileSync(abs, "utf8").split("\n");
  } catch {
    fail(`Script ${path} does not exist.`);
  }
  if (line > lines.length) fail(`${path} has ${lines.length} lines; line ${line} is out of range.`);
  const code = lines[line - 1]!.trim();
  if (!code || code.startsWith("#")) fail(`Line ${line} of ${path} is empty or a comment; break on a line with code.`);
  if (condition && inStaticFunc(abs, line)) {
    fail(
      "Godot cannot evaluate conditions inside a static func; break without a condition or on a line in an instance method.",
    );
  }
  const s = state(ctx);
  const list = (s.breakpoints.get(abs) ?? []).filter((b) => b.line !== line);
  list.push({ line, ...(condition ? { condition } : {}) });
  list.sort((a, b) => a.line - b.line);
  s.breakpoints.set(abs, list);
  const client = live(s);
  if (client) await sendBreakpoints(ctx, client, abs);
  return { set: `${ctx.project.res(abs)}:${line}`, ...(condition ? { condition } : {}), active: Boolean(client) };
}

export async function clearBreakpoints(ctx: Ctx, path?: string, line?: number): Promise<unknown> {
  const s = state(ctx);
  const files = path ? [dapPath(ctx.project.abs(path))] : [...s.breakpoints.keys()];
  let removed = 0;
  for (const abs of files) {
    const list = s.breakpoints.get(abs) ?? [];
    const keep = line === undefined ? [] : list.filter((b) => b.line !== line);
    removed += list.length - keep.length;
    s.breakpoints.set(abs, keep);
    const client = live(s);
    if (client) await sendBreakpoints(ctx, client, abs);
    if (!keep.length) s.breakpoints.delete(abs);
  }
  if (!removed)
    fail(path ? `No breakpoint ${line ? `at line ${line} ` : ""}in ${path}.` : "There are no breakpoints to clear.");
  if (s.addOnly && s.sent.size) {
    return {
      removed,
      note: "Godot 4.4 cannot drop breakpoints over the debug adapter; they stay in the editor and are skipped while debugging.",
    };
  }
  return { removed };
}

export function listBreakpoints(ctx: Ctx): unknown {
  const out: string[] = [];
  for (const [abs, list] of state(ctx).breakpoints) {
    for (const b of list) out.push(`${ctx.project.res(abs)}:${b.line}${b.condition ? ` if ${b.condition}` : ""}`);
  }
  return { breakpoints: out };
}

export async function stack(ctx: Ctx, limit = 20): Promise<unknown> {
  const s = state(ctx);
  const numbered = (frames: string[]) => frames.slice(0, limit).map((f, i) => `#${i} ${f}`);
  if (!live(s)) {
    const held = await editorBreak(ctx);
    if (held?.stack?.length)
      return { frames: numbered(held.stack), ...(held.reason && !held.can_debug ? { error: held.reason } : {}) };
  }
  const frames = await stackFrames(stopped(ctx));
  if (!frames.length && s.stop?.editor?.stack?.length) return { frames: numbered(s.stop.editor.stack) };
  return { frames: numbered(frames.map((f) => frameText(ctx, f))) };
}

export async function vars(ctx: Ctx, opts: { frame?: number; scope?: string; ref?: number }): Promise<unknown> {
  const client = stopped(ctx);
  const ref = opts.ref ?? (await scopeRef(client, opts.frame ?? 0, opts.scope ?? "locals"));
  return readVars(client, ref);
}

export async function evaluate(ctx: Ctx, expression: string, frame = 0): Promise<unknown> {
  const client = stopped(ctx);
  const frames = await stackFrames(client);
  const f = frames[frame];
  if (!f)
    fail(
      frames.length
        ? `There are ${frames.length} frames; use frame 0 to ${frames.length - 1}.`
        : "Stopped outside script code; nothing to evaluate in.",
    );
  if (f.source?.path && inStaticFunc(f.source.path, f.line)) {
    fail(
      `Frame ${frame} (${f.name}) is a static func, where Godot cannot evaluate; use a caller frame (frame: ${frame + 1}).`,
    );
  }
  const v = (await evaluated(client, expression, f.id)) ?? fail(evalFailure(expression));
  return {
    value: compactValue(v.value, v.type),
    ...(v.variablesReference > 0 ? { ref: v.variablesReference } : {}),
  };
}

async function resume(ctx: Ctx, command: string): Promise<void> {
  const s = state(ctx);
  const client = stopped(ctx);
  s.stop = undefined;
  await client.request(command, { threadId: THREAD });
}

export async function step(ctx: Ctx, mode: "over" | "in" | "out", timeoutMs: number): Promise<unknown> {
  const s = state(ctx);
  const client = stopped(ctx);
  const noStop = () => (s.ended ? { ended: true } : { running: true, note: "No stop within the timeout." });
  if (mode !== "out") {
    await resume(ctx, mode === "in" ? "stepIn" : "next");
    return (await waitStop(s, timeoutMs)) ? describeStop(ctx) : noStop();
  }
  // Godot's adapter has no stepOut: step over until the stack is shallower than now.
  const depth = (await stackFrames(client)).length;
  if (!depth) fail("Stopped outside script code; there is no function to step out of.");
  for (let i = 0; i < STEP_OUT_MAX; i++) {
    await resume(ctx, "next");
    if (!(await waitStop(s, timeoutMs))) return noStop();
    if (s.stop?.reason !== "step" || (await stackFrames(client)).length < depth) return describeStop(ctx);
  }
  fail(`Still inside the function after ${STEP_OUT_MAX} steps; set a breakpoint after the call and continue.`);
}

export async function pause(ctx: Ctx, timeoutMs: number): Promise<unknown> {
  const s = state(ctx);
  const client = session(ctx);
  if (s.stop) return describeStop(ctx);
  s.lastPause = Date.now();
  await client.request("pause", { threadId: THREAD });
  if (!(await waitStop(s, timeoutMs))) fail("The game did not pause; it may be blocked in native code.");
  // The adapter says "paused" as soon as it has asked the editor; the game stops a few frames later,
  // and the previous resume's own late "continued" may clear the stop meanwhile.
  const stop = s.stop;
  if (!(await settled(ctx, true))) fail("The game did not pause; it may be blocked in native code.");
  s.stop ??= stop;
  return describeStop(ctx);
}

export async function cont(ctx: Ctx): Promise<unknown> {
  const s = state(ctx);
  // A stop the adapter never saw (it happened before attach), or no debug session at all: resume
  // through the editor's debugger, as its Continue button does.
  if ((!live(s) || s.stop?.editor) && (await editorBreak(ctx))) {
    await ctx.editor.call("run.continue", {});
    s.stop = undefined;
    return { running: true };
  }
  stopped(ctx);
  await resume(ctx, "continue");
  await settled(ctx, false);
  return { running: true };
}

/**
 * Waits (up to 3 s) until the editor sees the game stopped or running, as the adapter already
 * claimed: it answers `pause` and `continue` at once, and a request that reaches the editor before
 * it caught up with the last one is lost (a pause that never pauses, or one that lands after the
 * continue meant to end it).
 */
async function settled(ctx: Ctx, stopped: boolean): Promise<boolean> {
  const deadline = Date.now() + 3000;
  for (;;) {
    if (Boolean(await editorBreak(ctx)) === stopped) return true;
    if (Date.now() > deadline) return false;
    await sleep(50);
  }
}

/** Waits for the next breakpoint, error or pause and describes it. */
export async function wait(ctx: Ctx, timeoutMs: number): Promise<unknown> {
  const s = state(ctx);
  // With a session the adapter reports stops itself (the editor's state lags a resume by a few
  // frames); without one, the editor's debugger is the only witness of a stopped game.
  if (!live(s)) {
    const held = await editorBreak(ctx);
    if (held) {
      return {
        reason: fromEditor(held).reason,
        ...(held.reason && !held.can_debug ? { error: held.reason } : {}),
        ...editorStop(ctx, held),
        note: 'No debug session: godot_debug {action: "continue"} resumes it; attach first for locals and eval.',
      };
    }
  }
  session(ctx);
  if (!(await waitStop(s, timeoutMs))) {
    if (s.ended) return { ended: true };
    fail(`No breakpoint or error within ${Math.round(timeoutMs / 1000)} s; the game is still running.`);
  }
  return describeStop(ctx);
}

export async function stop(ctx: Ctx, detach: boolean): Promise<unknown> {
  const s = state(ctx);
  const client = session(ctx);
  if (detach) {
    if (s.addOnly && [...s.sent.values()].some((lines) => lines.size)) {
      fail(
        "On Godot 4.4 breakpoints cannot be removed over the debug adapter, so a detached game would stop at them; use stop, or remove them in the editor first.",
      );
    }
    // Leave the game running without our breakpoints.
    for (const abs of s.breakpoints.keys()) {
      await client.request("setBreakpoints", { source: dapSource(abs), breakpoints: [] }).catch(() => {});
    }
    if (s.stop) await client.request("continue", { threadId: THREAD }).catch(() => {});
    client.close();
    return { detached: true };
  }
  await client.request("terminate").catch(() => {});
  await client.waitEvent((e) => e.event === "terminated" || e.event === "exited", 10000);
  client.close();
  return { stopped: true };
}
