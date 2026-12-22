import { existsSync, readFileSync } from "node:fs";
import { constants } from "node:os";

/** Exit status of editors this server started, by pid (a detached editor still reports to us). */
const statuses = new Map<number, { code: number | null; signal: NodeJS.Signals | null }>();

export function recordExit(pid: number, code: number | null, signal: NodeJS.Signals | null): void {
  statuses.set(pid, { code, signal });
}

/** True while the process exists and is not a zombie (a killed child we have not reaped yet). */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3) !== "Z";
  } catch {
    return true;
  }
}

/** The signal or Windows exception that ended a process; undefined if it was asked to stop or exited by itself. */
export function crashStatus(code: number | null, signal: NodeJS.Signals | null): string | undefined {
  if (signal && signal !== "SIGTERM" && signal !== "SIGINT") return signal;
  // Windows reports a crash as its NTSTATUS code, such as 0xC0000005 (access violation). A program
  // that exits with -1 ends with 0xFFFFFFFF there.
  if (code !== null && code > 0xffff && code < 0xffff0000) return `exit code 0x${code.toString(16).toUpperCase()}`;
  return undefined;
}

/** How an editor that went away ended, from its exit status when we started it. */
export function describeExit(pid: number): { how: "crashed" | "quit" | "exited"; detail?: string } {
  const status = statuses.get(pid);
  if (!status) return { how: "exited" };
  const crash = crashStatus(status.code, status.signal);
  if (crash) return { how: "crashed", detail: crash };
  // Godot's crash handler re-raises the signal; a shell reports that as 128 + signal number.
  if (status.code !== null && status.code > 128) {
    const name = Object.entries(constants.signals).find(([, n]) => n === status.code! - 128)?.[0];
    return { how: "crashed", detail: name ?? `exit code ${status.code}` };
  }
  if (status.code !== null && status.code !== 0) return { how: "crashed", detail: `exit code ${status.code}` };
  return { how: "quit" };
}

/**
 * What the addon noted when Godot's crash handler ran in process `pid` (note_crash in exec.gd): the
 * signal, and the output lines from there on.
 */
export function crashNote(
  file: string | undefined,
  pid: number | undefined,
): { how: "crashed"; detail: string; output: string } | undefined {
  if (!file || !existsSync(file)) return undefined;
  const lines = readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean);
  if (lines[0] !== `pid ${pid}`) return undefined;
  const at = lines.findIndex((l) => /Program crashed with signal \d+/.test(l));
  const signal = at >= 0 ? /signal (\d+)/.exec(lines[at]!)![1] : undefined;
  const output = lines
    .slice(at >= 0 ? at : 1)
    .filter((l) => !/^=+$/.test(l.trim()))
    .slice(0, 6)
    .map((l) => l.trim())
    .join(" | ")
    .slice(0, 600);
  return { how: "crashed", detail: signal ? `signal ${signal}` : "Godot's crash handler ran", output };
}

/** The last lines of the editor's own log that look like errors or a crash backtrace. */
export function logTail(file: string, max = 6): string {
  return existsSync(file) ? lastErrors(readFileSync(file, "utf8").trimEnd().split("\n"), max) : "";
}

/** The start of the crash backtrace in `lines`, or the last lines that look like errors. */
export function lastErrors(lines: string[], max = 6): string {
  const crash = lines.findIndex((l) => /Program crashed|handle_crash|CrashHandlerException/.test(l));
  const picked =
    crash >= 0 ? lines.slice(crash, crash + max) : lines.filter((l) => /error|fatal|crash|signal/i.test(l)).slice(-max);
  return picked
    .map((l) => l.trim())
    .join(" | ")
    .slice(0, 600);
}
