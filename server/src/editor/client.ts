import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import WebSocket from "ws";
import { fail, ToolError } from "../errors.ts";
import { parseGodotJson } from "../godot-text.ts";
import type { Project } from "../project/paths.ts";
import { alive, crashNote, describeExit, logTail } from "./exits.ts";

export interface EditorInfo {
  port: number;
  token: string;
  pid: number;
  godot_version: string;
  project: string;
  headless?: boolean;
  /** Version of the addon the editor loaded; older addons do not say. */
  addon_version?: string;
  /** File the addon writes when Godot's crash handler runs (plugin.gd). */
  log?: string;
}

/** How the last editor went away, for the next call and godot_status. */
export interface EditorExit {
  pid: number;
  at: number;
  how: "crashed" | "quit" | "stopped" | "exited" | "reloaded" | "disconnected";
  detail?: string;
  /** The editor's last output lines, when the addon noted a crash (exits.ts crashNote). */
  output?: string;
}

/** The text of open dialogs, for messages. */
export const dialogText = (dialogs: NonNullable<PingReply["dialogs"]>): string =>
  `"${dialogs.map((d) => (typeof d === "string" ? d : [d.title, d.text, ...(d.items ?? [])].filter(Boolean).join(" "))).join('"; "')}"`;

/** What `ping` reports: answered outside the editor's request queue. */
export interface PingReply {
  queued: number;
  scanning: boolean;
  running?: string;
  running_ms?: number;
  /** Name of an unsaved resource change made outside MCP. */
  unsaved_action?: string;
  dialogs?: Array<{ title: string; items?: string[]; text?: string } | string>;
}

type Pending = {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout | undefined;
};

const DEFAULT_TIMEOUT_MS = 60000;

/**
 * WebSocket client for the editor plugin. Connects lazily on the first call by reading
 * `.godot/mcp/editor.json`, so the agent finds the developer's open editor by itself.
 */
export class EditorClient {
  private ws: WebSocket | undefined;
  private connecting: Promise<void> | undefined;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  info: EditorInfo | undefined;
  /** Called for `{event, data}` messages pushed by the editor. */
  onEvent: (event: string, data: Record<string, unknown>) => void = () => {};
  /** Called once per new connection, before the first request is sent. */
  onConnect: (paused: boolean) => void = () => {};
  /** Called when the current connection closes, including on an explicit close. */
  onDisconnect: () => void = () => {};
  /** Called before every request (session activity). */
  onCall: (method: string) => void = () => {};
  /** Pid of the editor godot_editor stop/restart closed, so its exit reads as "stopped". */
  stoppedPid: number | undefined;
  /** Pid of the editor this server started, whose output is in .godot/mcp/editor.log. */
  startedPid: number | undefined;
  lastExit: EditorExit | undefined;

  private project: () => Project;
  private agentName: () => string;

  constructor(project: () => Project, agentName: () => string) {
    this.project = project;
    this.agentName = agentName;
  }

  get connected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  /** File edits can be the first call of a new client, before the lazy connection opens. */
  get running(): boolean {
    return this.connected || !!this.readInfo();
  }

  /** Reads editor.json if the editor that wrote it is still alive. */
  readInfo(): EditorInfo | undefined {
    const info = this.readInfoFile();
    return info && alive(info.pid) ? info : undefined;
  }

  /** editor.json as written, whether or not its editor still runs. */
  readInfoFile(): EditorInfo | undefined {
    const file = join(this.project().mcpDir, "editor.json");
    if (!existsSync(file)) return undefined;
    try {
      return JSON.parse(readFileSync(file, "utf8")) as EditorInfo;
    } catch {
      return undefined;
    }
  }

  get logFile(): string {
    return join(this.project().mcpDir, "editor.log");
  }

  /** Where a game this editor started notes its crash (runtime.gd). */
  get gameCrashFile(): string {
    return join(this.project().mcpDir, "game-crash.log");
  }

  /** One line about the last editor exit, for messages. */
  lastExitText(): string {
    const e = this.lastExit;
    if (!e) return "";
    const ago = Math.round((Date.now() - e.at) / 1000);
    const what =
      e.how === "crashed"
        ? `crashed${e.detail ? ` (${e.detail})` : ""}`
        : e.how === "exited"
          ? "exited (it was not started by this server, so whether it crashed is unknown)"
          : e.how;
    const tail = e.how !== "crashed" ? "" : (e.output ?? (e.pid === this.startedPid ? logTail(this.logFile) : ""));
    return `the last editor (pid ${e.pid}) ${what} ${ago} s ago${tail ? `; its last output: ${tail}` : ""}`;
  }

  async connect(): Promise<void> {
    if (this.connected) return;
    this.connecting ??= this.open().finally(() => (this.connecting = undefined));
    return this.connecting;
  }

  private async open(): Promise<void> {
    const info = this.readInfo();
    if (!info) {
      const last = this.lastExitText();
      fail(
        `No Godot editor is running for this project${last ? ` (${last})` : ""}; open it, or call godot_editor {action: "start"}.`,
      );
    }
    // A frozen editor's port still accepts connections; without a timeout this would wait forever.
    const ws = new WebSocket(`ws://127.0.0.1:${info.port}`, {
      maxPayload: 256 * 1024 * 1024,
      handshakeTimeout: 10000,
    });
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", (e) =>
        reject(
          new ToolError(
            `Could not reach the editor on port ${info.port} (${e.message}); check that it is not frozen and that the godot_mcp plugin is enabled.`,
          ),
        ),
      );
    });
    ws.on("message", (data) => this.receive(String(data)));
    ws.on("close", () => {
      // An old socket can finish closing after the next one's hello is already pending.
      if (this.ws !== ws) return;
      const pending = this.takePending();
      this.ws = undefined;
      this.onDisconnect();
      void this.whyClosed(info).then((text) => {
        for (const p of pending) p.reject(new ToolError(text.replace("%s", p.method)));
      });
    });
    this.ws = ws;
    this.info = info;
    const hello = { token: info.token, agent: this.agentName(), pid: process.pid };
    const { paused } = (await this.send("hello", hello, 10000)) as { paused?: boolean };
    this.onConnect(paused === true);
  }

  /** Calls an editor method. Connects first if needed. With `Infinity` only a closed connection ends the wait. */
  async call<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = DEFAULT_TIMEOUT_MS,
  ): Promise<T> {
    this.onCall(method);
    await this.connect();
    return (await this.send(method, params, timeoutMs)) as T;
  }

  /**
   * Works out why the connection closed: the process crashed, quit or was stopped, or it still runs
   * and reloaded the plugin. Records it as lastExit; "%s" in the text is the interrupted method.
   */
  private async whyClosed(info: EditorInfo): Promise<string> {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (!alive(info.pid)) {
        // The exit status arrives just after the process is gone.
        await sleep(300);
        let exit: Omit<EditorExit, "pid" | "at"> =
          this.stoppedPid === info.pid ? { how: "stopped" } : describeExit(info.pid);
        // An editor the developer started: the addon notes a crash itself (plugin.gd).
        if (exit.how === "exited") exit = crashNote(info.log, info.pid) ?? exit;
        this.lastExit = { pid: info.pid, at: Date.now(), ...exit };
        const start = 'start it again with godot_editor {action: "start"}';
        if (exit.how === "stopped") return "The editor was stopped while handling %s.";
        if (exit.how === "quit") return `The editor quit while handling %s; ${start}.`;
        if (exit.how === "exited")
          return `The editor (pid ${info.pid}) exited while handling %s; it was not started by this server, so whether it crashed or was closed is unknown. ${start[0]!.toUpperCase()}${start.slice(1)}.`;
        const tail = exit.output ?? (info.pid === this.startedPid ? logTail(this.logFile) : "");
        return `The editor crashed (${exit.detail}) while handling %s${tail ? `; its last output: ${tail}` : ""}. ${start[0]!.toUpperCase()}${start.slice(1)}.`;
      }
      const now = this.readInfoFile();
      if (now && now.pid === info.pid && now.token !== info.token) {
        this.lastExit = { pid: info.pid, at: Date.now(), how: "reloaded" };
        return "The editor reloaded the godot_mcp plugin while handling %s; the call may or may not have run, so check the state before retrying.";
      }
      await sleep(100);
    }
    this.lastExit = { pid: info.pid, at: Date.now(), how: "disconnected" };
    return "The editor closed the connection while handling %s but is still running; retry the call.";
  }

  /** Asks the editor whether its main thread runs; undefined when it does not answer in time. */
  async ping(timeoutMs = 2500, dialogs = false): Promise<PingReply | undefined> {
    try {
      await this.connect();
      return (await this.send("ping", dialogs ? { dialogs: true } : {}, timeoutMs, true)) as PingReply;
    } catch {
      return undefined;
    }
  }

  /** Fire-and-forget notification (no reply expected). */
  notify(method: string, params: Record<string, unknown> = {}): void {
    if (this.connected) this.ws!.send(JSON.stringify({ method, params }));
  }

  /** `quiet`: on timeout just reject (used by ping, which must not diagnose itself). */
  private send(method: string, params: Record<string, unknown>, timeoutMs: number, quiet = false): Promise<unknown> {
    const ws = this.ws;
    if (!ws) return Promise.reject(new ToolError("Not connected to the editor; retry the call."));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const giveUp = () => {
        this.pending.delete(id);
        if (quiet) {
          reject(new ToolError(`The editor did not answer ${method}.`));
          return;
        }
        // Requests run one at a time in the editor; a stuck one would block every later call.
        this.notify("request.cancel", { id });
        void this.timeoutText(method, timeoutMs).then((text) => reject(new ToolError(text)));
      };
      const timer = timeoutMs === Infinity ? undefined : setTimeout(giveUp, timeoutMs);
      this.pending.set(id, { method, resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  /** Why a request timed out: a blocked main thread, a dialog waiting for an answer, or just slow. */
  private async timeoutText(method: string, timeoutMs: number): Promise<string> {
    const secs = Math.round(timeoutMs / 1000);
    const ping = this.connected ? await this.ping(2000, true) : undefined;
    if (!ping) {
      return `The editor did not answer ${method} within ${secs} s and does not respond at all: its main thread is blocked (an import, a long operation, or a freeze). godot_status shows when it answers again; godot_editor {action: "stop", force: true} ends a frozen editor.`;
    }
    if (ping.dialogs?.length) {
      return `The editor did not finish ${method} within ${secs} s; it is showing a dialog: ${dialogText(ping.dialogs)}. Ask the developer to answer it, then check the state before retrying.`;
    }
    return `The editor did not finish ${method} within ${secs} s (still working); it may still have applied it, so check the state before retrying.`;
  }

  private receive(text: string): void {
    let msg: { id?: number; result?: unknown; error?: string; event?: string; data?: Record<string, unknown> };
    try {
      msg = parseGodotJson(text) as typeof msg;
    } catch (e) {
      // Its request times out; without this line nothing would say that the editor did answer.
      process.stderr.write(`[godot-mcp] unreadable message from the editor: ${(e as Error).message}\n`);
      return;
    }
    if (msg.event) {
      this.onEvent(msg.event, msg.data ?? {});
      return;
    }
    const pending = msg.id !== undefined ? this.pending.get(msg.id) : undefined;
    if (!pending) return;
    this.pending.delete(msg.id!);
    clearTimeout(pending.timer);
    if (msg.error !== undefined) pending.reject(new ToolError(msg.error, msg.data));
    else pending.resolve(msg.result ?? null);
  }

  private takePending(): Pending[] {
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const p of pending) clearTimeout(p.timer);
    return pending;
  }

  close(): void {
    const ws = this.ws;
    this.ws = undefined;
    if (ws) {
      for (const p of this.takePending())
        p.reject(new ToolError(`The connection to the editor was closed while handling ${p.method}; retry the call.`));
      ws.close();
      this.onDisconnect();
    }
  }
}
