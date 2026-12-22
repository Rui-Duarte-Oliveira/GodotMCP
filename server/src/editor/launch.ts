import type { ChildProcess } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { saveFiles, savingScenes } from "./saving.ts";
import type { Ctx } from "../context.ts";
import { fail } from "../errors.ts";
import { projectFiles } from "../lsp/walk.ts";
import { freePort, runToEnd, type RunResult, spawnTracked, stopChild, untrack } from "../procs.ts";
import { addonInstalled, installAddon } from "../project/install.ts";
import { TYPES } from "../project/scan.ts";
import { alive, logTail, recordExit } from "./exits.ts";

/**
 * Source files Godot imports: the image, model, audio and font types without .font. Blender files
 * are left out: importing them needs Blender itself.
 */
const IMPORTED = [...TYPES.image!, ...TYPES.model!, ...TYPES.audio!, ...TYPES.font!]
  .filter((e) => e !== "blend" && e !== "font")
  .map((e) => `.${e}`);

/** Source files with no import yet, or changed since their import. */
export function pendingImports(root: string): string[] {
  const out: string[] = [];
  for (const abs of projectFiles(root, IMPORTED)) {
    const meta = `${abs}.import`;
    if (!existsSync(meta) || statSync(meta).mtimeMs + 1000 < statSync(abs).mtimeMs) out.push(abs);
  }
  return out;
}

/** Only a guard against a hang: a big project can import for many minutes, and a killed import starts over. */
export const IMPORT_LIMIT_MS = 3600000;

/** The headless import at work. They take turns in the edit queue, so there is one at most. */
let importing: ChildProcess | undefined;

/** Runs a headless Godot that imports the project's assets; stopEditor with `force` ends it. */
export async function headlessImport(ctx: Ctx, args: string[] = []): Promise<RunResult> {
  const { root } = ctx.project;
  try {
    const run = await runToEnd(ctx.godotBin(), ["--headless", ...args, "--import", "--path", root], {
      cwd: root,
      env: { ...process.env, GODOT_MCP_WORKER: "1" },
      timeoutMs: IMPORT_LIMIT_MS,
      onSpawn: (child) => (importing = child),
    });
    if (importing?.killed && !run.timedOut)
      fail("godot_editor stop ended the import; check the assets it was importing, then retry.");
    return run;
  } finally {
    importing = undefined;
  }
}

export interface StartResult {
  pid: number;
  started?: boolean;
  already_running?: boolean;
  installed?: boolean;
  imported?: number;
}

/**
 * Starts an editor for the project with the addon enabled and connects to it. A visible editor is
 * detached so it outlives this server (it belongs to the developer); a headless one is ours.
 */
export async function startEditor(
  ctx: Ctx,
  opts: { headless?: boolean; timeoutMs?: number } = {},
): Promise<StartResult> {
  const project = ctx.project;
  const running = ctx.editor.readInfo();
  if (running) {
    try {
      await ctx.editor.connect();
      return { pid: running.pid, already_running: true };
    } catch (error) {
      // An editor that is just exiting still has its pid; anything else is a real failure.
      if (!(await gone(running.pid, 5000))) throw error;
      ctx.editor.close();
    }
  }
  const out: StartResult = { pid: 0, started: true };
  if (!addonInstalled(project.root)) {
    installAddon(project.root, true);
    ctx.files.seen([project.abs("res://project.godot")]);
    out.installed = true;
  }
  // An editor that imports at startup can sit unresponsive for minutes (or hang on a bad asset)
  // before the plugin is up; a headless import first keeps that out of the visible session.
  const pending = pendingImports(project.root);
  if (pending.length) {
    const run = await headlessImport(ctx, ["--editor"]);
    if (run.timedOut)
      fail(
        `Importing ${pending.length} new assets did not finish within an hour (first: ${project.res(pending[0]!)}); check that file in Godot.`,
      );
    out.imported = pending.length;
  }
  const infoFile = join(project.mcpDir, "editor.json");
  rmSync(infoFile, { force: true });
  // The language server and debug adapter must be this editor's (godot_code, godot_debug), and
  // another editor may hold Godot's defaults. A visible editor keeps 6005/6006 when they are free
  // (the developer's IDE expects them); a headless one takes OS-picked ports so parallel ones never race.
  const lspPort = await freePort(opts.headless ? undefined : 6005);
  const dapPort = await freePort(opts.headless ? undefined : 6006);
  const args = ["--editor", "--path", project.root, "--lsp-port", String(lspPort), "--dap-port", String(dapPort)];
  if (opts.headless) args.push("--headless");
  // The editor's own output goes to a file, so a crash can be explained after the fact.
  mkdirSync(project.mcpDir, { recursive: true });
  const log = openSync(ctx.editor.logFile, "w");
  const child = spawnTracked(ctx.godotBin(), args, {
    detached: !opts.headless,
    stdio: ["ignore", log, log],
    // Godot hides --lsp-port/--dap-port from scripts; the addon reads them from here (code.ports).
    env: { ...process.env, GODOT_MCP_LSP_PORT: String(lspPort), GODOT_MCP_DAP_PORT: String(dapPort) },
  });
  closeSync(log);
  if (child.pid) ctx.editor.startedPid = child.pid;
  child.on("exit", (code, signal) => {
    if (child.pid) recordExit(child.pid, code, signal);
  });
  if (!opts.headless) {
    child.unref();
    untrack(child);
  }
  const deadline = Date.now() + (opts.timeoutMs ?? 180000);
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      fail(
        `The editor exited during startup (${child.signalCode ?? `code ${child.exitCode}`}): ${logTail(ctx.editor.logFile, 3) || "no output"}`,
      );
    }
    if (existsSync(infoFile)) {
      try {
        const info = JSON.parse(readFileSync(infoFile, "utf8")) as { pid: number };
        if (info.pid === child.pid) {
          await ctx.editor.connect();
          return { ...out, pid: info.pid };
        }
      } catch {
        // Being written; poll again.
      }
    }
    await sleep(250);
  }
  fail(
    "The editor did not come up within the timeout; check that the godot_mcp plugin loads without errors (.godot/mcp/editor.log has its output).",
  );
}

export interface StopOptions {
  save?: boolean;
  discard?: boolean;
  force?: boolean;
}

/**
 * Closes the project's editor the way its window's close button does. Unsaved scenes are refused
 * unless saved or discarded. `force` kills an editor that does not answer or does not quit; with
 * `save`, one that answers is not killed over a failed save, which would lose the unsaved edits.
 * While a headless import runs, `force` ends that instead and leaves any editor alone.
 */
export async function stopEditor(
  ctx: Ctx,
  opts: StopOptions,
): Promise<{ stopped: boolean; pid?: number; saved?: string[]; killed?: boolean; note?: string; headless?: boolean }> {
  if (opts.force && importing) {
    await stopChild(importing);
    return { stopped: true, note: "This ended the headless import; no editor was closed." };
  }
  const info = ctx.editor.readInfo();
  if (!info) return { stopped: false };
  let saved: string[] = [];
  let killed = false;
  let asked = false;
  ctx.editor.stoppedPid = info.pid;
  const answers = async () => Boolean(await ctx.editor.ping(15000));
  try {
    if (!(opts.save && opts.force) || (await answers())) {
      try {
        // Keep the editor open until the server has verified every write.
        if (opts.save && (await ctx.unsavedScenes()).length) {
          const paths = await ctx.editor.call<string[]>("files.may_save");
          const reply = await savingScenes(
            ctx,
            paths,
            () => ctx.editor.call<{ saved: string[] }>("editor.save_all", {}, 15000),
            "all",
          );
          saved = [...reply.saved, ...(reply.also_saved ?? [])];
        }
        if (opts.save) {
          const scripts = await ctx.files.unsavedScripts();
          if (scripts.length) {
            if (scripts.some((path) => !path.startsWith("res://") || !path.endsWith(".gd") || path.includes("::")))
              fail("Save embedded or external scripts in the editor before closing it.");
            await ctx.files.viaEditor(
              scripts,
              () => ctx.editor.call("editor.save_scripts", { paths: scripts }),
              false,
              {
                scriptTabs: scripts,
              },
            );
            saved.push(...scripts);
          }
          const resources = await ctx.unsavedResources();
          if (resources.length) {
            await ctx.editor.call("files.check_save", { paths: [] });
            await saveFiles(ctx, resources);
            saved.push(...resources);
          }
        }
        await ctx.editor.call("editor.quit", { discard: !opts.save && opts.discard }, 15000);
        asked = true;
      } catch (error) {
        if (!opts.force || /^Unsaved /.test((error as Error).message) || (opts.save && (await answers()))) throw error;
      }
    }
    if (!asked || !(await gone(info.pid, 30000))) {
      if (!opts.force) {
        fail(
          `The editor (pid ${info.pid}) is still running after 30 s; check for a save prompt with godot_editor dialog or in the editor.`,
        );
      }
      killed = true;
      kill(info.pid, "SIGTERM");
      if (!(await gone(info.pid, 5000))) kill(info.pid, "SIGKILL");
      if (!(await gone(info.pid, 5000))) fail(`The editor (pid ${info.pid}) survived SIGKILL; check the process.`);
    }
  } catch (error) {
    // A refused stop leaves the same editor running, including any unsaved edits.
    ctx.editor.stoppedPid = undefined;
    throw error;
  }
  ctx.editor.close();
  ctx.editor.lastExit = { pid: info.pid, at: Date.now(), how: "stopped" };
  // The plugin does not get to clean up on quit; a stale file must not point at a dead editor.
  const file = join(ctx.project.mcpDir, "editor.json");
  if (ctx.editor.readInfoFile()?.pid === info.pid) rmSync(file, { force: true });
  return {
    stopped: true,
    pid: info.pid,
    ...(saved.length ? { saved } : {}),
    ...(killed ? { killed } : {}),
    ...(opts.save && !asked ? { note: "The editor did not answer, so its pending changes were not saved." } : {}),
    headless: info.headless ?? false,
  };
}

/** Sends a signal to the project's editor, and only to it (its pid comes from this project's editor.json). */
function kill(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch {
    // Already gone.
  }
}

async function gone(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (alive(pid)) {
    if (Date.now() > deadline) return false;
    await sleep(100);
  }
  return true;
}
