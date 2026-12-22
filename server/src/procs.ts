import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { Socket } from "node:net";

/** Children this server started. Only these are ever killed, and all of them are stopped on exit. */
const children = new Set<ChildProcess>();

/** Spawns with an argument array (never a shell) and tracks the child. */
export function spawnTracked(bin: string, args: string[], options: SpawnOptions = {}) {
  const child = spawn(bin, args, { ...options, shell: false });
  children.add(child);
  child.once("exit", () => children.delete(child));
  child.on("error", () => children.delete(child));
  return Object.assign(child, { outputDone: outputDone(child) });
}

/** Output can arrive after exit. A program left running may have inherited the pipes, so
 * finish collecting after a second but keep draining them to avoid breaking its next write. */
function outputDone(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    let timer: NodeJS.Timeout | undefined;
    const finish = () => {
      clearTimeout(timer);
      child.off("close", finish);
      resolve();
    };
    child.once("close", finish);
    child.once("exit", () => {
      timer = setTimeout(() => {
        for (const pipe of [child.stdout, child.stderr]) {
          if (!pipe || pipe.destroyed) continue;
          pipe.removeAllListeners("data");
          pipe.resume();
          if (pipe instanceof Socket) pipe.unref();
        }
        finish();
      }, 1000);
    });
  });
}

/** Stops a tracked child: SIGTERM, then SIGKILL after a grace period (on Windows both end it at once). */
export async function stopChild(child: ChildProcess, graceMs = 3000): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), graceMs);
  await exited;
  clearTimeout(timer);
}

/** Kills every tracked child; resolves once they are gone (a killed process takes a moment to exit). */
export function stopAllChildren(): Promise<void> {
  const exits: Promise<void>[] = [];
  for (const child of children) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    exits.push(new Promise((resolve) => child.once("exit", () => resolve())));
    child.kill("SIGKILL");
  }
  return Promise.all(exits).then(() => {});
}

/** Stops tracking a child that must outlive this server (a visible editor belongs to the developer). */
export function untrack(child: ChildProcess): void {
  children.delete(child);
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** Runs a tracked process to completion and collects its output. */
export function runToEnd(
  bin: string,
  args: string[],
  options: SpawnOptions & { timeoutMs?: number; onSpawn?: (child: ChildProcess) => void } = {},
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawnTracked(bin, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
    options.onSpawn?.(child);
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout?.setEncoding("utf8").on("data", (d: string) => (stdout += d));
    child.stderr?.setEncoding("utf8").on("data", (d: string) => (stderr += d));
    const timer = options.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          child.kill("SIGKILL");
        }, options.timeoutMs)
      : undefined;
    child.once("exit", () => clearTimeout(timer));
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.outputDone.then(() => {
      // Godot's output on Windows ends lines with \r\n; every parser here splits on \n.
      resolve({
        code: child.exitCode,
        stdout: stdout.replaceAll("\r\n", "\n"),
        stderr: stderr.replaceAll("\r\n", "\n"),
        timedOut,
      });
    });
  });
}

/** A free localhost TCP port: `preferred` when it is free, otherwise one the OS picks. */
export async function freePort(preferred?: number): Promise<number> {
  const { createServer } = await import("node:net");
  const tryPort = (port: number) =>
    new Promise<number | undefined>((resolve) => {
      const server = createServer();
      server.once("error", () => resolve(undefined));
      server.listen(port, "127.0.0.1", () => {
        const got = (server.address() as { port: number }).port;
        server.close(() => resolve(got));
      });
    });
  if (preferred !== undefined) {
    const got = await tryPort(preferred);
    if (got !== undefined) return got;
  }
  const got = await tryPort(0);
  if (got === undefined) throw new Error("No free localhost port.");
  return got;
}
