import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";

/** Children this server started. Only these are ever killed, and all of them are stopped on exit. */
const children = new Set<ChildProcess>();

/** Spawns with an argument array (never a shell) and tracks the child. */
export function spawnTracked(bin: string, args: string[], options: SpawnOptions = {}): ChildProcess {
  const child = spawn(bin, args, { ...options, shell: false });
  children.add(child);
  child.on("exit", () => children.delete(child));
  child.on("error", () => children.delete(child));
  return child;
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
  options: SpawnOptions & { timeoutMs?: number } = {},
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawnTracked(bin, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout?.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr?.on("data", (d: Buffer) => (stderr += d.toString()));
    const timer = options.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          child.kill("SIGKILL");
        }, options.timeoutMs)
      : undefined;
    child.on("error", reject);
    child.on("exit", (code) => {
      if (timer) clearTimeout(timer);
      // Godot's output on Windows ends lines with \r\n; every parser here splits on \n.
      resolve({ code, stdout: stdout.replaceAll("\r\n", "\n"), stderr: stderr.replaceAll("\r\n", "\n"), timedOut });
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
