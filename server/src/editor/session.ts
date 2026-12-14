import { randomBytes } from "node:crypto";
import { capped } from "../project/fs_helpers.ts";
import type { EditorClient } from "./client.ts";

/**
 * The agent's working session. Starts on the first editor-touching call, write or game input and
 * ends on `godot_session end`, after `idle_seconds` without calls, or when the client disconnects.
 * The editor shows the indicator while it runs and a finish toast when it ends.
 */
export class Session {
  id = "";
  startedAt = 0;
  private idleTimer: NodeJS.Timeout | undefined;
  /** Files written by the server in this session (set by SafeFiles). */
  written: Set<string> = new Set();
  /** Files whose current state the server knows without having written them (saved by the editor for it). */
  known: Set<string> = new Set();
  /** Modification times of the project's source files when this session began (see outside). */
  private startTimes: Map<string, number> | undefined;
  /** Takes that snapshot; set by Ctx, since the session does not know the project. */
  snapshot: () => Map<string, number> | undefined = () => undefined;
  /** res:// paths of source files created or changed since a snapshot; set by Ctx. */
  changedSince: (times: Map<string, number>) => string[] = () => [];
  /** Ids of every session started by this process, newest last, for revert. */
  readonly history: string[] = [];
  /** Sessions of this process that ended after writing files, oldest first. */
  readonly past: Array<{ session: string; files: string[] }> = [];
  /** What to let go of when the session ends (the agent's held and blocked game input), by key. */
  private atEnd = new Map<string, () => Promise<unknown>>();
  /** Tool calls running now; a long one (a soak, a test run) is not idle time. */
  private calls = 0;
  private ending: Promise<Summary> | undefined;

  private editor: EditorClient;
  private idleSeconds: () => number;

  constructor(editor: EditorClient, idleSeconds: () => number) {
    this.editor = editor;
    this.idleSeconds = idleSeconds;
  }

  get active(): boolean {
    return this.id !== "";
  }

  /** Current session id, starting a session if none is active. */
  current(): string {
    if (!this.active) this.begin();
    return this.id;
  }

  begin(): void {
    if (this.active) return;
    const now = new Date();
    const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-");
    this.id = `${stamp}-${randomBytes(2).toString("hex")}`;
    this.startedAt = now.getTime();
    this.startTimes = this.snapshot();
    this.known = new Set();
    this.history.push(this.id);
    if (this.editor.connected) this.editor.notify("session.begin", { session: this.id });
    this.touch();
  }

  /** Marks activity; restarts the idle timer. */
  touch(): void {
    if (!this.active) this.begin();
    clearTimeout(this.idleTimer);
    const seconds = this.idleSeconds();
    if (seconds > 0) {
      this.idleTimer = setTimeout(() => (this.calls > 0 ? this.touch() : void this.end("idle")), seconds * 1000);
      this.idleTimer.unref();
    }
  }

  /** Runs one tool call; the idle time counts from its end. */
  async during<T>(call: () => Promise<T>): Promise<T> {
    this.calls++;
    try {
      return await call();
    } finally {
      this.calls--;
      if (this.active) this.touch();
    }
  }

  /** Runs `release` when this session ends (starting one if none is active); a later one with the same key replaces it. */
  onEnd(key: string, release: () => Promise<unknown>): void {
    this.current();
    this.atEnd.set(key, release);
  }

  /** Lets go of what the session holds, then asks the editor to show the finish toast. */
  end(reason: "explicit" | "idle" | "disconnect"): Promise<Summary | undefined> {
    if (!this.active) return Promise.resolve(undefined);
    this.ending ??= this.finish(reason).finally(() => {
      this.ending = undefined;
    });
    return this.ending;
  }

  private async finish(reason: "explicit" | "idle" | "disconnect"): Promise<Summary> {
    const releases = [...this.atEnd.values()];
    this.atEnd.clear();
    // Their game calls go through the editor and touch this session, so it ends only after them.
    for (const release of releases) await release().catch(() => undefined);
    clearTimeout(this.idleTimer);
    const summary = { session: this.id, files: [...this.written] };
    this.editor.notify("session.end", { ...summary, reason });
    const outside = this.outside();
    const earlier = this.earlierCounts();
    if (summary.files.length) this.past.push(summary);
    this.id = "";
    this.written = new Set();
    this.startTimes = undefined;
    return { ...summary, ...outside, ...(earlier ? { earlier } : {}) };
  }

  /**
   * Source files created or changed since this session began that the server did not write (edits
   * by other tools or the developer): not backed up, so revert cannot restore them.
   */
  outside(): { outside?: string[]; outside_count?: number } {
    if (!this.active || !this.startTimes) return {};
    const paths = this.changedSince(this.startTimes).filter((path) => !this.written.has(path) && !this.known.has(path));
    if (!paths.length) return {};
    return { outside: paths.slice(0, 20), ...(paths.length > 20 ? { outside_count: paths.length } : {}) };
  }

  /**
   * Files written by earlier sessions of this process, by session id. A long piece of work spans
   * several sessions (each ends after idle_seconds), and revert takes one session at a time.
   */
  earlierCounts(): Record<string, number> | undefined {
    return this.past.length ? Object.fromEntries(this.past.map((s) => [s.session, s.files.length])) : undefined;
  }

  /** Like earlierCounts, with up to 20 files of each session. */
  earlier(): Record<string, string[]> | undefined {
    if (!this.past.length) return undefined;
    return Object.fromEntries(this.past.map((s) => [s.session, capped(s.files, 20)]));
  }
}

interface Summary {
  session: string;
  files: string[];
  outside?: string[];
  outside_count?: number;
  /** File counts of earlier sessions of this process (status lists their files). */
  earlier?: Record<string, number>;
}
