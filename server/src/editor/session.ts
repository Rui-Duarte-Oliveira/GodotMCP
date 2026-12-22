import { randomBytes } from "node:crypto";
import { fail } from "../errors.ts";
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
  /** Modification times of the project's source files and project.godot when this session began. */
  private startTimes: Map<string, number> | undefined;
  /** Takes that snapshot; set by Ctx, since the session does not know the project. */
  snapshot: () => Map<string, number> | undefined = () => undefined;
  /** res:// paths of those files created, changed or deleted since a snapshot; set by Ctx. */
  changedSince: (times: Map<string, number>) => string[] = () => [];
  /** Ids of every session started by this process, newest last, for revert. */
  readonly history: string[] = [];
  /** Sessions with writes or observed outside changes, oldest first. */
  readonly past: SessionPaths[] = [];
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

  /** A tool call is running. */
  get busy(): boolean {
    return this.calls > 0;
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
    const record = this.currentPaths();
    this.editor.notify("session.end", { session: this.id, files: record.files, reason });
    const summary = this.report(true, 0, record);
    if (record.files.length || record.outside.length) this.past.push(record);
    this.id = "";
    this.written = new Set();
    this.startTimes = undefined;
    return summary;
  }

  private currentPaths(): SessionPaths {
    const outside = this.startTimes
      ? this.changedSince(this.startTimes).filter((path) => !this.written.has(path) && !this.known.has(path))
      : [];
    return { session: this.id, files: [...this.written], outside };
  }

  paths(session: string, kind: "files" | "outside", offset: number, limit: number) {
    const record = session === this.id ? this.currentPaths() : this.past.find((s) => s.session === session);
    if (!record) fail("Unknown session; use godot_session status in the same connection.");
    const paths = record[kind];
    return {
      session,
      total: paths.length,
      [kind]: paths.slice(offset, offset + limit),
      ...(offset + limit < paths.length ? { next_offset: offset + limit } : {}),
    };
  }

  report(ending = false, offset = 0, record = this.currentPaths()) {
    const { session, files, outside } = record;
    const end = Math.max(0, this.past.length - offset);
    const past = this.past.slice(Math.max(0, end - 8), end).reverse();
    const pastOutside = past.filter((s) => s.outside.length);
    return {
      session: session || null,
      files_count: files.length,
      outside_count: outside.length,
      ...(outside.length ? briefPaths("outside", outside) : {}),
      ...(pastOutside.length ? { earlier_outside: bySession(pastOutside, "outside") } : {}),
      ...(past.length ? { earlier: bySession(past, "files", ending) } : {}),
      ...(offset + past.length < this.past.length ? { earlier_next_offset: offset + past.length } : {}),
      ...briefPaths("files", files),
    };
  }
}

interface SessionPaths {
  session: string;
  files: string[];
  outside: string[];
}
type Summary = ReturnType<Session["report"]>;

/** Each session's paths while they are short, else (or with `counts`) how many it has. */
function bySession(sessions: SessionPaths[], kind: "files" | "outside", counts = false) {
  const lists = Object.fromEntries(sessions.map((s) => [s.session, s[kind]]));
  if (!counts && JSON.stringify(lists).length <= 500) return lists;
  return Object.fromEntries(sessions.map((s) => [s.session, s[kind].length]));
}

function briefPaths(kind: "files" | "outside", paths: string[]) {
  if (paths.length <= 40 && JSON.stringify(paths).length <= 550) return { [kind]: paths };
  const counts = new Map<string, number>();
  for (const path of paths) {
    const folder = path.slice(0, path.lastIndexOf("/") + 1);
    counts.set(folder, (counts.get(folder) ?? 0) + 1);
  }
  const folders = Object.fromEntries([...counts].sort((a, b) => b[1] - a[1]).slice(0, 5));
  const other = paths.length - Object.values(folders).reduce((a, b) => a + b, 0);
  if (other) folders.other = other;
  return { [kind]: paths.slice(0, 3), [kind + "_by_folder"]: folders };
}
