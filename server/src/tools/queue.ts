import { callScope, type CallScope } from "../context.ts";
import { fail } from "../errors.ts";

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
    if (await settles(before, this.limitMs)) {
      this.current = { name, since: Date.now() };
      return () => {
        this.current = undefined;
        leave();
      };
    }
    leave();
    const next = this.current === this.long ? 'call godot_editor {action: "wait"} until it is done' : "wait";
    const { name: busy } = this.current!;
    fail(
      `${name} did not start because ${busy} has been running for ${seconds(this.current!)} s; ${next}, then retry. If Godot hangs, godot_editor {action: "stop", force: true} ends the work.`,
    );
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

/** True once `work` has succeeded or failed, false if that takes longer than `ms`. */
async function settles(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<boolean>((resolve) => (timer = setTimeout(resolve, ms, false)));
  const settled = () => true;
  return Promise.race([work.then(settled, settled), late]).finally(() => clearTimeout(timer));
}

/** The server's one queue. Tests shorten its limit. */
export const queue = new EditQueue(Number(process.env.GODOT_MCP_ANSWER_MS ?? 45000));
