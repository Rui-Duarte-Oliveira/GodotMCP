import { callScope, type CallScope, type Ctx } from "../context.ts";
import { fail } from "../errors.ts";
import { syncEditorRuns } from "../game/launch.ts";

/** The call whose turn it is. */
interface Running {
  name: string;
  since: number;
}

/** A call that may be answered before it is done; its result waits here. */
interface LongCall extends Running {
  key: string;
  /** Its own scope: warnings that come after the first answer go to whoever collects the result. */
  scope: CallScope;
  done: Promise<unknown>;
}

/**
 * Edits run one at a time, in the order they arrive: two moves (or a move and a write) running
 * together would each check files the other is about to change. MCP clients give up on a call after
 * a while (Codex after 60 s), so one whose turn has not come within the limit is refused, and a long
 * one is answered by then and goes on in the background until `wait` collects its result.
 */
export class EditQueue {
  private last: Promise<unknown> = Promise.resolve();
  private current: Running | undefined;
  private long: LongCall | undefined;
  private readonly limitMs: number;

  constructor(limitMs: number) {
    this.limitMs = limitMs;
  }

  /** What runs now and for how long, for godot_status. */
  get running(): string | undefined {
    return this.current && `${this.current.name} for ${seconds(this.current)} s`;
  }

  async run<T>(name: string, run: () => Promise<T>): Promise<T> {
    const end = await this.turn(name);
    try {
      return await run();
    } finally {
      end();
    }
  }

  /** Like run, but answers after the limit. The same call made again while it runs joins it. */
  async runLong(name: string, args: Record<string, unknown>, run: () => Promise<unknown>): Promise<unknown> {
    const arrived = Date.now();
    const key = JSON.stringify([name, args]);
    let call = this.long;
    if (!call || call !== this.current || call.key !== key) {
      const end = await this.turn(name);
      const scope: CallScope = { ...callScope.getStore()!, warnings: [] };
      // The long call before this one is done, but nobody may have seen that it failed.
      const last = this.long;
      await last?.done.catch((error: Error) =>
        scope.warnings.push(`${last.name} failed before its result was collected: ${error.message}`),
      );
      call = { name, since: Date.now(), key, scope, done: callScope.run(scope, run).finally(end) };
      this.current = this.long = call;
    }
    return this.collect(call, this.limitMs - (Date.now() - arrived));
  }

  /** The result of the last long call, once it is done. */
  async wait(): Promise<unknown> {
    if (!this.long) return { running: null, note: "No long call is running and no result is waiting." };
    return this.collect(this.long, this.limitMs);
  }

  /** Waits until every call before this one is done; the caller runs the returned function when it is done too. */
  private async turn(name: string): Promise<() => void> {
    const before = this.last;
    let leave!: () => void;
    const left = new Promise<void>((resolve) => (leave = resolve));
    this.last = before.then(() => left);
    const signal = callScope.getStore()?.signal;
    const ready = await settles(before, this.limitMs, signal);
    if (signal?.aborted) {
      leave();
      fail("The call was cancelled before it could start.");
    }
    if (ready) {
      this.current = { name, since: Date.now() };
      return () => {
        this.current = undefined;
        leave();
      };
    }
    leave();
    const busy = this.current;
    if (!busy) fail(`${name} did not start in time; retry in a few seconds.`);
    const next =
      busy === this.long ? 'call godot_editor {action: "wait"} until it is done, then retry' : "retry in a few seconds";
    fail(`${name} did not start because ${busy.name} has been running for ${seconds(busy)} s; ${next}.`);
  }

  private async collect(call: LongCall, limitMs: number): Promise<unknown> {
    const done = await settles(call.done, limitMs);
    const scope = callScope.getStore();
    if (scope && call.scope.usedEditor) scope.usedEditor = true;
    if (!done)
      return {
        running: call.name,
        seconds: seconds(call),
        hint: 'Godot is still working; call godot_editor {action: "wait"} for the result.',
      };
    // The client gets no answer to a call it cancelled, so the result stays for `wait`.
    if (scope?.signal.aborted) return call.done;
    scope?.warnings.push(...call.scope.warnings);
    if (this.long === call) this.long = undefined;
    return call.done;
  }
}

const seconds = (call: Running) => Math.round((Date.now() - call.since) / 1000);

/** True if work settles before the deadline or cancellation. */
export async function settles(work: Promise<unknown>, ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return false;
  const late = Promise.withResolvers<boolean>();
  const stop = () => late.resolve(false);
  signal?.addEventListener("abort", stop, { once: true });
  const timer = setTimeout(stop, ms);
  const settled = () => true;
  return Promise.race([work.then(settled, settled), late.promise]).finally(() => {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  });
}

export const answerMs = Number(process.env.GODOT_MCP_ANSWER_MS ?? 45000);
export const queue = new EditQueue(answerMs);
const games = new Map<string, EditQueue>();
let discovering: Promise<void> | undefined;
const headless = new Set<Running>();
let active = 0;
let switching = false;

export function executing(): string[] {
  const calls = [...headless].map((call) => `${call.name} for ${seconds(call)} s`);
  for (const game of games.values()) if (game.running) calls.push(game.running);
  return calls;
}

// The editor queue already excludes editor calls during a switch. Also protect the project
// while resolving a game, waiting for its turn or refreshing files after a headless call.
export async function switchProject<T>(change: () => Promise<T>): Promise<T> {
  if (active) fail("Project code is still running; retry after it finishes.");
  switching = true;
  try {
    return await change();
  } finally {
    switching = false;
  }
}

export function checkCancelled(): void {
  if (callScope.getStore()?.signal.aborted) fail("The call was cancelled before it could start.");
}

/** Keep the same project until an independent worker has finished with its files. */
export function inProject<T>(run: () => Promise<T>): Promise<T> {
  checkCancelled();
  if (switching) fail("The project is changing; retry when the switch finishes.");
  active++;
  return Promise.resolve()
    .then(run)
    .finally(() => {
      active--;
      if (!active) games.clear();
    });
}

export async function executeCode(
  ctx: Ctx,
  name: string,
  target: string,
  id: string | undefined,
  run: (runId?: string) => Promise<unknown>,
) {
  checkCancelled();
  if (switching) fail("The project is changing; retry when the switch finishes.");
  const check = () => {
    checkCancelled();
    ctx.assertNotPaused();
    if (!ctx.config.allow_exec)
      fail(
        name === "godot_ext call"
          ? "godot_ext call runs project code, which allow_exec: false in godot-mcp.json disables."
          : "godot_exec is disabled by allow_exec: false in godot-mcp.json.",
      );
  };
  if (target === "editor")
    return queue.run(name + " (editor)", () => {
      check();
      return run();
    });
  check();
  const call = { name: name + " (headless)", since: Date.now() };
  return inProject(async () => {
    if (target === "headless") {
      headless.add(call);
      try {
        return await run();
      } finally {
        headless.delete(call);
      }
    }
    // The first lookup also fetches the editor's log backlog. Join it so later
    // calls cannot reach the same game's queue first.
    discovering ??= syncEditorRuns(ctx).finally(() => (discovering = undefined));
    await discovering;
    const runId = ctx.runs.get(id).id;
    const game = games.get(runId) ?? new EditQueue(answerMs);
    games.set(runId, game);
    return await game.run(`${name} (game ${runId})`, () => {
      check();
      return run(runId);
    });
  });
}
