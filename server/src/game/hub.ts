import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { WebSocketServer, type WebSocket } from "ws";
import { ToolError } from "../errors.ts";
import { parseGodotJson } from "../godot-text.ts";

/** How long a game gets to answer that it dropped a request. */
const CANCEL_WAIT_MS = 2000;

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

interface Peer {
  ws: WebSocket;
  pending: Map<number, Pending>;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A packet as a JSON object, or undefined for anything else (invalid JSON, null, arrays, numbers). */
function parseMessage(text: string): Record<string, unknown> | undefined {
  try {
    const value = parseGodotJson(text);
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Local WebSocket server that games launched by this server connect back to. The game gets the
 * URL, token and run id in GODOT_MCP_RUNTIME / GODOT_MCP_TOKEN / GODOT_MCP_RUN_ID and sends
 * `hello {token, run_id}` first; after that it speaks the same request/response format as the editor.
 */
export class RuntimeHub {
  readonly token = randomBytes(24).toString("hex");
  private wss: WebSocketServer | undefined;
  private peers = new Map<string, Peer>();
  private waiters = new Map<string, Set<() => void>>();
  private nextId = 1;
  /** Events pushed by a game: `{event, data}`. */
  onEvent: (runId: string, event: string, data: Record<string, unknown>) => void = () => {};
  /** A game said hello with the right token. */
  onConnect: (runId: string) => void = () => {};
  onDisconnect: (runId: string) => void = () => {};

  async url(): Promise<string> {
    if (!this.wss) {
      this.wss = new WebSocketServer({ host: "127.0.0.1", port: 0, maxPayload: 256 * 1024 * 1024 });
      this.wss.on("connection", (ws) => this.accept(ws));
    }
    // Concurrent first launches must all receive the same listening port.
    if (!this.wss.address()) await once(this.wss, "listening");
    const address = this.wss.address();
    const port = typeof address === "object" && address ? address.port : 0;
    return `ws://127.0.0.1:${port}`;
  }

  /** Environment for a game process launched for `runId`. */
  async env(runId: string): Promise<Record<string, string>> {
    return { GODOT_MCP_RUNTIME: await this.url(), GODOT_MCP_TOKEN: this.token, GODOT_MCP_RUN_ID: runId };
  }

  private accept(ws: WebSocket): void {
    let runId = "";
    const helloTimer = setTimeout(() => ws.close(), 10000);
    ws.on("message", (raw) => {
      // Anything local can connect, so a packet is untrusted until the hello carried the token.
      const msg = parseMessage(String(raw));
      if (!runId) {
        const params = msg?.params;
        if (msg?.method !== "hello" || !isObject(params) || params.token !== this.token) {
          ws.close();
          return;
        }
        clearTimeout(helloTimer);
        runId = String(params.run_id ?? "");
        this.peers.set(runId, { ws, pending: new Map() });
        this.onConnect(runId);
        for (const wake of this.waiters.get(runId) ?? []) wake();
        this.waiters.delete(runId);
        return;
      }
      if (!msg) return;
      if (typeof msg.event === "string") {
        this.onEvent(runId, msg.event, isObject(msg.data) ? msg.data : {});
        return;
      }
      const peer = this.peers.get(runId);
      const pending = typeof msg.id === "number" ? peer?.pending.get(msg.id) : undefined;
      if (!peer || !pending) return;
      peer.pending.delete(msg.id as number);
      clearTimeout(pending.timer);
      if (msg.error !== undefined) pending.reject(new ToolError(String(msg.error)));
      else pending.resolve(msg.result ?? null);
    });
    // A broken frame emits "error" (ws closes the socket after it); unhandled, it would end the server.
    ws.on("error", () => {});
    ws.on("close", () => {
      clearTimeout(helloTimer);
      const peer = this.peers.get(runId);
      if (!peer || peer.ws !== ws) return;
      this.peers.delete(runId);
      for (const p of peer.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new ToolError("The game exited or closed its connection; check godot_logs."));
      }
      this.onDisconnect(runId);
    });
  }

  connected(runId: string): boolean {
    return this.peers.has(runId);
  }

  /** Stop waiting when the game says hello or exits without a runtime connection. */
  waitFor(runId: string, timeoutMs: number, closed?: Promise<void>): Promise<void> {
    if (this.peers.has(runId)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const list = this.waiters.get(runId) ?? new Set<() => void>();
      const finish = (error?: ToolError) => {
        clearTimeout(timer);
        if (list.delete(finish) && !list.size) this.waiters.delete(runId);
        if (error) reject(error);
        else resolve();
      };
      const timer = setTimeout(() => {
        finish(
          new ToolError(
            `The game did not connect within ${Math.round(timeoutMs / 1000)} s; check godot_logs for startup errors.`,
          ),
        );
      }, timeoutMs);
      list.add(finish);
      this.waiters.set(runId, list);
      closed?.then(() => finish());
    });
  }

  /** Sends a request to a connected game. */
  call(runId: string, method: string, params: Record<string, unknown>, timeoutMs = 60000): Promise<unknown> {
    const peer = this.peers.get(runId)!;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const giveUp = () => {
        peer.pending.delete(id);
        reject(
          new ToolError(
            `The game did not answer ${method} within ${Math.round(timeoutMs / 1000)} s; it may be frozen or at a breakpoint.`,
          ),
        );
      };
      const timer = setTimeout(() => {
        // A game that still runs answers this at once and is free for the next call.
        peer.ws.send(JSON.stringify({ method: "request.cancel", params: { id } }));
        pending.timer = setTimeout(giveUp, CANCEL_WAIT_MS);
      }, timeoutMs);
      const pending = { resolve, reject, timer };
      peer.pending.set(id, pending);
      peer.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    this.wss?.close();
  }
}
