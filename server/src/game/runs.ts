import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { EditorClient } from "../editor/client.ts";
import { fail, ToolError } from "../errors.ts";
import { stripAnsi } from "../godot-text.ts";
import { RuntimeHub } from "./hub.ts";

export interface Run {
  /** Short id like "r1"; the only opaque handle the agent sees besides debug ids. */
  id: string;
  /** "editor": started by the editor (F5 or godot_run from the editor), talks through the debugger.
   *  "process": spawned by this server, talks through the RuntimeHub. */
  kind: "editor" | "process";
  child?: ChildProcess;
  background?: boolean;
  /** Editor debugger session id of an editor run. */
  debugSession?: number;
  startedAt: number;
  exitCode?: number | null;
  /** Captured output with a running line number for since-cursors: stdout/stderr of process runs,
   *  "game" for entries the runtime forwarded (editor runs). Errors carry their script stack. */
  lines: LogLine[];
  nextLine: number;
  /** The runtime helper said hello. */
  ready?: boolean;
  /** Scene or build that was started, for list output. */
  target?: string;
  endedAt?: number;
}

export interface LogLine {
  n: number;
  stream: "out" | "err" | "game";
  text: string;
  level?: "info" | "warning" | "error";
  stack?: string[];
  /** Milliseconds since the run started. */
  t?: number;
}

/** Most lines kept per run; older ones are dropped (cursors stay valid, they just skip ahead). */
const MAX_LINES = 20000;

type InputWait = { run: Run; finish: (error?: ToolError) => void };

/** Game runs known to this server and the route to each one's runtime helper. */
export class Runs {
  readonly hub = new RuntimeHub();
  readonly all = new Map<string, Run>();
  private counter = 0;
  private inputWaits = new Map<string, InputWait>();
  /** Why the newest godot_run start failed; calls that would pick a run by default refuse meanwhile. */
  lastStartError: string | undefined;

  private editor: EditorClient;

  constructor(editor: EditorClient) {
    this.editor = editor;
    this.hub.onEvent = (runId, event, data) => {
      const run = this.all.get(runId);
      if (!run) return;
      if (event === "log") this.addEntries(run, data.entries);
      if (event === "input.hold_finished") this.inputFinished(run, data);
    };
    // Readiness follows the hello, so a wait that is already polling sees a game that connects late.
    this.hub.onConnect = (runId) => {
      const run = this.all.get(runId);
      if (run && run.exitCode === undefined) run.ready = true;
    };
    this.hub.onDisconnect = (runId) => {
      const run = this.all.get(runId);
      if (run) run.ready = false;
      this.interruptInput(
        (waiting) => waiting === run,
        "The game disconnected during the input hold; check godot_logs.",
      );
    };
    editor.onDisconnect = () =>
      this.interruptInput(
        (run) => run.kind === "editor",
        "The editor disconnected during the input hold; reconnect and retry.",
      );
  }

  /** Appends a line to a run's output buffer. */
  push(run: Run, line: Omit<LogLine, "n" | "t">): LogLine {
    const entry: LogLine = { n: run.nextLine++, t: Date.now() - run.startedAt, ...line };
    run.lines.push(entry);
    if (run.lines.length > MAX_LINES) run.lines.splice(0, run.lines.length - MAX_LINES);
    return entry;
  }

  addEntries(run: Run, entries: unknown): void {
    if (!Array.isArray(entries)) return;
    for (const e of entries as Array<{ level?: string; text?: string; stack?: string[] } | null>) {
      if (typeof e !== "object" || e === null) continue;
      const level = e.level === "error" || e.level === "warning" ? e.level : "info";
      const text = stripAnsi(String(e.text ?? ""));
      if (level !== "info")
        this.push(run, { stream: "game", level, text, ...(Array.isArray(e.stack) ? { stack: e.stack } : {}) });
      else for (const line of text.split("\n")) this.push(run, { stream: "game", level, text: line });
    }
  }

  /** Editor events about games started by the editor: `game {session, event, data}`. */
  onEditorEvent(event: string, data: Record<string, unknown>): void {
    if (event === "paused") {
      this.interruptInput(
        (run) => run.kind === "editor",
        "The developer paused the editor; wait for Resume, then retry.",
      );
    }
    if (event !== "game") return;
    const session = Number(data.session);
    const kind = String(data.event);
    let run = this.editorRun(session);
    if (kind === "started") run ??= this.addEditorRun(session);
    if (!run) return;
    const payload = (data.data ?? {}) as Record<string, unknown>;
    if (kind === "hello") run.ready = true;
    else if (kind === "log") this.addEntries(run, payload.entries);
    else if (kind === "input.hold_finished") this.inputFinished(run, payload);
    else if (kind === "stopped") {
      run.exitCode = null;
      run.ready = false;
      run.endedAt = Date.now();
      this.interruptInput(
        (waiting) => waiting === run,
        "The game stopped during the input hold; start it again to retry.",
      );
    }
  }

  /** Starts input in a short RPC, leaving both queues free while Godot finishes the hold. */
  async holdInput(
    runId: string | undefined,
    params: Record<string, unknown>,
    seconds: number,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (signal?.aborted) fail("The input hold was cancelled; start a new hold to retry.");
    const run = this.get(runId);
    const token = randomUUID();
    const outcome = Promise.withResolvers<void>();
    const interrupted = Promise.withResolvers<never>();
    const finish = (error?: ToolError) => {
      if (!this.inputWaits.delete(token)) return;
      if (error) outcome.reject(error);
      else outcome.resolve();
    };
    const release = () => {
      if (this.inputWaits.has(token))
        void this.call(run.id, "input.cancel_hold", { token }, 3000).catch(() => undefined);
    };
    const cancel = (message: string) => {
      release();
      interrupted.reject(new ToolError(message));
    };
    const abort = () => cancel("The input hold was cancelled; start a new hold to retry.");
    this.inputWaits.set(token, { run, finish });
    signal?.addEventListener("abort", abort, { once: true });
    // Include time to reach the game and process a frame after the release.
    const timer = setTimeout(
      () => cancel("The game did not confirm the input release; check godot_logs before retrying."),
      Math.ceil(seconds * 1000) + 15000,
    );
    try {
      const start = this.call(run.id, "input.hold", { ...params, token }, 10000).catch((error: unknown) => {
        release();
        throw error;
      });
      const [pressed] = await Promise.race([Promise.all([start, outcome.promise]), interrupted.promise]);
      const { held: _held, release_in: _releaseIn, ...rest } = pressed as Record<string, unknown>;
      return { ...rest, released: true };
    } finally {
      this.inputWaits.delete(token);
      signal?.removeEventListener("abort", abort);
      clearTimeout(timer);
    }
  }

  private inputFinished(run: Run, data: Record<string, unknown>): void {
    const wait = this.inputWaits.get(String(data.token));
    if (wait?.run !== run) return;
    if (data.released === true) wait.finish();
    else if (data.released === false)
      wait.finish(new ToolError("New input interrupted the hold; start a new hold to retry."));
  }

  private interruptInput(matches: (run: Run) => boolean, message: string): void {
    for (const wait of this.inputWaits.values()) {
      if (matches(wait.run)) wait.finish(new ToolError(message));
    }
  }

  newId(): string {
    return `r${++this.counter}`;
  }

  add(run: Run): Run {
    this.all.set(run.id, run);
    return run;
  }

  /** The running game of an editor debugger session. */
  editorRun(session: number): Run | undefined {
    return this.running().find((r) => r.kind === "editor" && r.debugSession === session);
  }

  addEditorRun(session: number, more: Partial<Run> = {}): Run {
    const run: Run = {
      id: this.newId(),
      kind: "editor",
      debugSession: session,
      startedAt: Date.now(),
      lines: [],
      nextLine: 1,
    };
    return this.add({ ...run, ...more });
  }

  running(): Run[] {
    return [...this.all.values()].filter((r) => r.exitCode === undefined);
  }

  /** The run to address: the given id, else the only (or newest) running one. */
  get(id?: string): Run {
    if (id) {
      const run = this.all.get(id);
      if (!run) fail(`Unknown run "${id}"; godot_run {action: "list"} shows the runs.`);
      return run;
    }
    if (this.lastStartError) {
      fail(
        `The last godot_run start failed (${this.lastStartError.slice(0, 200)}); start the game again, or pass run (see godot_run list) to use one that is running.`,
      );
    }
    const run = this.running().at(-1);
    if (!run) fail('No game is running; start one with godot_run {action: "start"}.');
    return run;
  }

  /** Sends a request to the runtime helper of a run. */
  async call(
    id: string | undefined,
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 60000,
  ): Promise<unknown> {
    const run = this.get(id);
    if (run.exitCode !== undefined) fail(`Run ${run.id} has exited (code ${run.exitCode}); start it again.`);
    if (run.kind === "process") return this.hub.call(run.id, method, params, timeoutMs);
    return this.editor.call(
      "game.call",
      { session: run.debugSession ?? -1, method, params, timeout_ms: timeoutMs },
      timeoutMs + 5000,
    );
  }
}
