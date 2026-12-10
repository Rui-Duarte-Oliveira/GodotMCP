import { FramedClient } from "../lsp/frames.ts";

export interface DapEvent {
  event: string;
  body: Record<string, unknown>;
}

/** Debug Adapter Protocol client for Godot's editor-side adapter (TCP). */
export class DapClient extends FramedClient {
  protected readonly peer = "debug adapter";
  private waiters = new Set<{ match: (e: DapEvent) => boolean; resolve: (e: DapEvent) => void }>();
  /** Events not consumed by a waiter, oldest first (bounded). */
  readonly events: DapEvent[] = [];
  onEvent: (e: DapEvent) => void = () => {};
  onClose: () => void = () => {};

  protected handle(message: unknown): void {
    const msg = message as {
      type?: string;
      success?: boolean;
      body?: Record<string, unknown> & { error?: { format?: string } };
      message?: string;
      command?: string;
      request_seq?: number;
      event?: string;
    };
    if (msg.type === "response") {
      const error = msg.success ? undefined : String(msg.body?.error?.format ?? msg.message ?? `${msg.command} failed`);
      this.answer(Number(msg.request_seq), error, msg.body ?? {});
      return;
    }
    if (msg.type !== "event") return;
    const event: DapEvent = { event: String(msg.event), body: msg.body ?? {} };
    this.onEvent(event);
    for (const waiter of this.waiters) {
      if (waiter.match(event)) {
        this.waiters.delete(waiter);
        waiter.resolve(event);
        return;
      }
    }
    this.events.push(event);
    if (this.events.length > 200) this.events.shift();
  }

  protected requestMessage(seq: number, command: string, args: unknown): unknown {
    return { seq, type: "request", command, arguments: args };
  }

  /** Takes the oldest queued event matching `match`, or waits for one. Resolves undefined on timeout. */
  waitEvent(match: (e: DapEvent) => boolean, timeoutMs: number): Promise<DapEvent | undefined> {
    const index = this.events.findIndex(match);
    if (index >= 0) return Promise.resolve(this.events.splice(index, 1)[0]);
    if (this.closed) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      const waiter = {
        match,
        resolve: (e: DapEvent | undefined) => {
          clearTimeout(timer);
          this.waiters.delete(waiter);
          resolve(e);
        },
      };
      const timer = setTimeout(() => waiter.resolve(undefined), timeoutMs);
      this.waiters.add(waiter);
    });
  }

  override close(): void {
    if (this.closed) return;
    super.close();
    for (const w of [...this.waiters]) w.resolve(undefined as unknown as DapEvent);
    this.onClose();
  }
}
