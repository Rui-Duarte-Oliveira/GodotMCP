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

/** How an editor that went away ended, from its exit status when we started it. */
export function describeExit(pid: number): { how: "crashed" | "quit" | "exited"; detail?: string } {
  const status = statuses.get(pid);
  if (!status) return { how: "exited" };
  if (status.signal && status.signal !== "SIGTERM" && status.signal !== "SIGINT")
    return { how: "crashed", detail: status.signal };
  // Windows reports a crash as its NTSTATUS code, such as 0xC0000005 (access violation).
  if (status.code !== null && status.code > 0xffff)
    return { how: "crashed", detail: `exit code 0x${status.code.toString(16).toUpperCase()}` };
  // Godot's crash handler re-raises the signal; a shell reports that as 128 + signal number.
  if (status.code !== null && status.code > 128) {
    const name = Object.entries(constants.signals).find(([, n]) => n === status.code! - 128)?.[0];
    return { how: "crashed", detail: name ?? `exit code ${status.code}` };
  }
  if (status.code !== null && status.code !== 0) return { how: "crashed", detail: `exit code ${status.code}` };
  return { how: "quit" };
}

/**
 * What the addon noted when Godot's crash handler ran in editor `pid` (plugin.gd writes the file
 * named by editor.json "log"): the signal, and the last output lines before it.
 */
export function crashNote(
  file: string | undefined,
  pid: number,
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
  if (!existsSync(file)) return "";
  const lines = readFileSync(file, "utf8").trimEnd().split("\n");
  const crash = lines.findIndex((l) => /Program crashed|handle_crash|CrashHandlerException/.test(l));
  const picked =
    crash >= 0 ? lines.slice(crash, crash + max) : lines.filter((l) => /error|fatal|crash|signal/i.test(l)).slice(-max);
  return picked
    .map((l) => l.trim())
    .join(" | ")
    .slice(0, 600);
}
