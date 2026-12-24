import type { ChildProcess } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Ctx } from "../context.ts";
import { fail } from "../errors.ts";
import { freePort, spawnTracked, stopChild } from "../procs.ts";
import { LspClient, type LspDiagnostic } from "./client.ts";
import { projectFiles } from "./walk.ts";

export interface LspState {
  client?: LspClient;
  worker?: ChildProcess;
  /** "editor" when the developer's (or our) open editor serves it, "worker" for our headless one. */
  source?: "editor" | "worker";
  starting?: Promise<LspClient>;
  /** Text last sent to the server per absolute path, so changed files are re-sent. */
  sent: Map<string, string>;
  /** What the worker indexed at startup: project.godot's mtime and the class_name set. */
  workerBasis?: string;
}

const WORKER_START_MS = 180000;

function state(ctx: Ctx): LspState {
  if (ctx.areas.lsp) return ctx.areas.lsp;
  const state: LspState = { sent: new Map() };
  ctx.areas.lsp = state;
  ctx.cleanups.push(async () => {
    state.client?.close();
    if (state.worker) await stopChild(state.worker);
  });
  return state;
}

/**
 * The GDScript language server for the project: the open editor's when it serves this project,
 * otherwise one project-isolated headless editor started for it (kept until the server exits).
 */
export async function languageServer(ctx: Ctx): Promise<LspClient> {
  const s = state(ctx);
  // A headless worker never sees new autoloads or class_names; start a fresh one when they change.
  if (s.client && !s.client.closed && s.source === "worker" && s.workerBasis !== workerBasis(ctx)) {
    s.client.close();
    if (s.worker) await stopChild(s.worker);
    s.worker = undefined;
  }
  if (s.client && !s.client.closed) return s.client;
  s.starting ??= open(ctx, s).finally(() => (s.starting = undefined));
  return s.starting;
}

export function lspSource(ctx: Ctx): string | undefined {
  return ctx.areas.lsp?.source;
}

async function open(ctx: Ctx, s: LspState): Promise<LspClient> {
  const root = ctx.project.root;
  s.sent.clear();
  if (ctx.editor.connected || ctx.editor.readInfo()) {
    try {
      await ctx.editor.connect();
      const ports = await ctx.editor.call<{ lsp: number }>("code.ports", {});
      const client = new LspClient();
      await client.connect(ports.lsp, 3000);
      await client.initialize(root);
      if (!client.otherWorkspace) return ready(ctx, s, client, "editor");
      client.close();
    } catch {
      // The editor's language server is off, unreachable or another project's; use a worker.
    }
  }
  if (!s.worker || s.worker.exitCode !== null || s.worker.signalCode !== null) {
    s.workerBasis = workerBasis(ctx);
    s.worker = await startWorker(ctx);
  }
  const port = (s.worker as ChildProcess & { lspPort: number }).lspPort;
  const deadline = Date.now() + WORKER_START_MS;
  let output = "";
  s.worker.stderr?.on("data", (d: Buffer) => (output = (output + d.toString()).slice(-2000)));
  while (Date.now() < deadline) {
    if (s.worker.exitCode !== null) {
      fail(
        `The headless Godot language server exited (code ${s.worker.exitCode}); check that the project opens in Godot.`,
      );
    }
    const client = new LspClient();
    try {
      await client.connect(port, 1000);
      await client.initialize(root);
      return ready(ctx, s, client, "worker");
    } catch {
      client.close();
      await sleep(300);
    }
  }
  fail(
    "The headless Godot language server did not start within 3 minutes; open the project in the Godot editor once and retry.",
  );
}

/** The server indexed the project from disk when it initialized; remember that state. */
function ready(ctx: Ctx, s: LspState, client: LspClient, source: "editor" | "worker"): LspClient {
  for (const abs of projectFiles(ctx.project.root, [".gd"])) {
    try {
      s.sent.set(abs, readFileSync(abs, "utf8"));
    } catch {
      // Unreadable; it is re-sent when used.
    }
  }
  s.client = client;
  s.source = source;
  return client;
}

/** class_name declarations of the project's scripts: name -> res:// path. A name declared twice
 *  is left out: the editor can map it to only one file, which validation reports as an error. */
export function scriptClasses(ctx: Ctx): Record<string, string> {
  const out: Record<string, string> = {};
  const twice = new Set<string>();
  for (const abs of projectFiles(ctx.project.root, [".gd"])) {
    let text: string;
    try {
      text = readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    const name = /^class_name\s+([A-Za-z_]\w*)/m.exec(text)?.[1];
    if (!name) continue;
    if (name in out) twice.add(name);
    out[name] = ctx.project.res(abs);
  }
  for (const name of twice) delete out[name];
  return out;
}

function workerBasis(ctx: Ctx): string {
  const mtime = statSync(join(ctx.project.root, "project.godot")).mtimeMs;
  return `${mtime} ${JSON.stringify(scriptClasses(ctx))}`;
}

async function startWorker(ctx: Ctx): Promise<ChildProcess> {
  const lspPort = await freePort();
  const dapPort = await freePort();
  const ports = ["--lsp-port", String(lspPort), "--dap-port", String(dapPort)];
  const child = spawnTracked(ctx.godotBin(), ["--editor", "--headless", "--path", ctx.project.root, ...ports], {
    stdio: ["ignore", "ignore", "pipe"],
    env: { ...process.env, GODOT_MCP_WORKER: "1" },
  });
  return Object.assign(child, { lspPort });
}

/**
 * Sends the on-disk text of files the server has not seen in that state (didOpen/didChange), so
 * its index matches the disk after edits. With `force`, every file is sent and its fresh
 * diagnostics are returned. `skipped` collects the files without diagnostics and the reason.
 */
export async function syncFiles(
  ctx: Ctx,
  client: LspClient,
  absPaths: string[],
  force = false,
  skipped = new Map<string, string>(),
): Promise<Map<string, LspDiagnostic[]>> {
  const s = state(ctx);
  const out = new Map<string, LspDiagnostic[]>();
  for (const abs of absPaths) {
    let text: string;
    try {
      text = readFileSync(abs, "utf8");
    } catch {
      skipped.set(abs, "the file could not be read; check that it exists and is readable");
      continue;
    }
    if (!force && s.sent.get(abs) === text) continue;
    s.sent.set(abs, text);
    // Godot sometimes publishes nothing for a file right after a restart; one retry, then move on.
    try {
      out.set(abs, await client.sync(abs, text));
    } catch (error) {
      if (client.closed) throw error;
      try {
        out.set(abs, await client.sync(abs, text));
      } catch {
        skipped.set(abs, "the language server published no diagnostics for it; validate it alone with path to retry");
      }
    }
  }
  return out;
}

/** Re-sends every project script changed on disk since the server last saw it. */
export async function syncProject(ctx: Ctx, client: LspClient): Promise<void> {
  await syncFiles(ctx, client, projectFiles(ctx.project.root, [".gd"]));
}
