import { AsyncLocalStorage } from "node:async_hooks";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { findGodot, godotVersion, loadConfig, type Config } from "./config.ts";
import type { DebugState } from "./dap/debugger.ts";
import { EditorClient } from "./editor/client.ts";
import { Session } from "./editor/session.ts";
import { fail } from "./errors.ts";
import { Runs } from "./game/runs.ts";
import type { LspState } from "./lsp/connect.ts";
import type { ObjectSnapshot } from "./perf/analyze.ts";
import type { DesktopInput } from "./tools/input.ts";
import { SafeFiles } from "./project/files.ts";
import { DiskTimes, sourceChangedSince, sourceTimes } from "./project/mtimes.ts";
import { Project } from "./project/paths.ts";
import { touchSidecarOwners } from "./project/uids.ts";

/** The tool call being handled: the client's cancel signal and progress reporting (if it asked). */
export interface CallScope {
  usedEditor?: boolean;
  /** What the agent must know although the call succeeded, added to its result. */
  warnings: string[];
  signal: AbortSignal;
  progress(done: number, total?: number, message?: string): void;
}

/** Per-call scope, so long handlers (soak runs) can report progress and stop when cancelled. */
export const callScope = new AsyncLocalStorage<CallScope>();

/** Services an area creates on first use, dropped when the project changes. */
interface AreaServices {
  lsp?: LspState;
  dap?: DebugState;
  validate?: Map<string, string[]>;
  desktop?: DesktopInput;
  blockedRuns?: Set<string>;
  recordingName?: string;
  perf?: Map<string, Map<string, ObjectSnapshot>>;
}

/** Everything a tool handler needs for the lifetime of the client connection. */
export class Ctx {
  config: Config;
  private _project: Project | undefined;
  readonly editor: EditorClient;
  readonly session: Session;
  readonly runs: Runs;
  private _files: SafeFiles | undefined;
  /** Set by the developer's Stop button in the editor. */
  paused = false;
  /** Client name from the MCP handshake, e.g. "claude-code". */
  clientName = "agent";
  areas: AreaServices = {};
  private _diskTimes?: DiskTimes;
  /** Cleanup callbacks run on shutdown (stop LSP/DAP workers, …). */
  readonly cleanups: Array<() => void | Promise<void>> = [];
  /** When the server opened the project: files changed on disk since then may hold new problems. */
  openedAt = Date.now();

  constructor(projectPath: string | undefined) {
    if (projectPath) this._project = new Project(projectPath);
    this.config = loadConfig(this._project?.root);
    this.editor = new EditorClient(
      () => this.project,
      () => this.agentName,
    );
    this.session = new Session(this.editor, () => this.config.idle_seconds);
    this.session.snapshot = () => (this._project ? sourceTimes(this._project) : undefined);
    this.session.changedSince = (times) =>
      this._project ? sourceChangedSince(this._project, times).map((abs) => this.project.res(abs)) : [];
    this.runs = new Runs(this.editor);
    this.editor.onEvent = (event, data) => {
      if (event === "paused") this.paused = true;
      if (event === "resumed") this.paused = false;
      this.runs.onEditorEvent(event, data);
    };
    this.editor.onCall = (method) => {
      const scope = callScope.getStore();
      if (scope) scope.usedEditor = true;
      if (method !== "session.state") this.session.touch();
    };
    this.editor.onConnect = () => {
      this.paused = false;
      this.diskTimes.snapshot();
      if (this.session.active) this.editor.notify("session.begin", { session: this.session.id });
    };
  }

  /** Short agent name for the editor indicator ("claude", "codex", "cursor"). */
  get agentName(): string {
    const name = this.clientName.toLowerCase();
    const known = ["claude", "codex", "cursor", "gemini", "copilot", "windsurf"].find((k) => name.includes(k));
    return known ?? (name.split(/[-\s]/)[0] || "agent");
  }

  get hasProject(): boolean {
    return this._project !== undefined;
  }

  get project(): Project {
    return (
      this._project ?? fail('No Godot project selected; call godot_project {action: "open", path: "/path/to/project"}.')
    );
  }

  /**
   * Switches to another project (godot_project open). Drops the editor connection, the session
   * history and every per-area service (LSP, DAP, …), which all belong to the old project.
   */
  async openProject(path: string): Promise<Project> {
    const project = new Project(path);
    await this.session.end("explicit");
    this.session.history.length = 0;
    this.session.past.length = 0;
    await this.dropAreaState();
    this.editor.close();
    this._project = project;
    this.openedAt = Date.now();
    this._files = undefined;
    this.config = loadConfig(project.root);
    return project;
  }

  get files(): SafeFiles {
    if (!this._files) {
      const files = new SafeFiles(this.project, this.session);
      files.beforeWrite = async (resPath) => {
        await this.blockDirtyOpenScene(resPath);
        await this.blockUnsavedScript(resPath);
        if (/\.(tres|res)$/.test(resPath) && (await this.unsavedResources()).includes(resPath))
          fail(`${resPath} has unsaved resource edits in the editor; save or undo them first.`);
      };
      files.afterWrite = async (paths, reverting) => {
        const written = paths.filter((p) => p.startsWith("res://")).map((p) => this.project.abs(p));
        files.seen([...written, ...touchSidecarOwners(this.project, paths)]);
        if (!this.editor.connected) return;
        if (!reverting && paths.includes("res://project.godot")) {
          const path = "res://project.godot";
          // The files are written by now, so a failure here must not make the call look failed.
          await files
            .viaEditor([path], () => this.editor.call("files.changed", { paths, save_project: true }))
            .catch((error: Error) => {
              log(`files.changed: ${error.message}`);
              callScope
                .getStore()
                ?.warnings.push(
                  `project.godot was written, but the editor still has the old settings and may save them over it; call godot_editor {action: "restart"}. (${error.message})`,
                );
            });
          return;
        }
        // The files are written either way; the editor also notices them when it next scans.
        await this.editor
          .call("files.changed", { paths })
          .catch((error: Error) => log(`files.changed: ${error.message}`));
      };
      files.settle = async () => {
        if (this.editor.connected)
          await this.editor.call("files.settle").catch((error: Error) => log(`files.settle: ${error.message}`));
      };
      files.unsavedScenes = () => this.unsavedScenes();
      files.unsavedScripts = () => this.unsavedScripts();
      files.unsavedResources = () => this.unsavedResources();
      files.seen = (absPaths) => {
        this.diskTimes.seen(absPaths);
        for (const abs of absPaths) this.session.known.add(this.project.res(abs));
      };
      this._files = files;
    }
    return this._files;
  }

  /** Modification times of the files the editor reads as they are, for rescan's changed list. */
  get diskTimes(): DiskTimes {
    return (this._diskTimes ??= new DiskTimes(this.project));
  }

  /** Open scenes with unsaved changes are edited live in the editor, never on disk. */
  private async blockDirtyOpenScene(resPath: string): Promise<void> {
    if (!/\.(tscn|scn)$/.test(resPath)) return;
    if ((await this.unsavedScenes()).includes(resPath)) {
      fail(
        `${resPath} is open in the editor with unsaved changes; edit it with godot_node/godot_scene (live), or save it first.`,
      );
    }
  }

  /** A script with unsaved changes in the script editor would overwrite a server write when saved there. */
  private async blockUnsavedScript(resPath: string): Promise<void> {
    if (resPath.endsWith(".gd") && (await this.unsavedScripts()).includes(resPath)) {
      fail(
        `${resPath} has unsaved changes in the script editor, which would overwrite this write when saved; ask the developer to save or discard them, then retry.`,
      );
    }
  }

  async unsavedResources(): Promise<string[]> {
    return this.editor.running ? this.editor.call<string[]>("resource.unsaved") : [];
  }

  private async unsavedScripts(): Promise<string[]> {
    if (!this.editor.running) return [];
    return this.editor.call<string[]>("files.unsaved_scripts");
  }

  /** Open scenes with unsaved changes (none without an editor). */
  async unsavedScenes(): Promise<string[]> {
    if (!this.editor.running) return [];
    const open = await this.editor.call<Array<{ path: string; dirty: boolean }>>("editor.open_scenes");
    return open.filter((s) => s.dirty).map((s) => s.path);
  }

  godotBin(): string {
    return (
      findGodot(this.config, this._project?.root) ||
      fail('No Godot binary found; set "godot" in godot-mcp.json, set GODOT_BIN, or put godot on PATH.')
    );
  }

  godotVersion(): string {
    return godotVersion(this.godotBin());
  }

  assertNotPaused(): void {
    if (this.paused) fail("Paused by the developer in the Godot editor; wait until they press Resume, then retry.");
  }

  /** Appends a line to `.godot/mcp/<name>` (exec.log). */
  appendLog(name: string, text: string): void {
    const file = join(this.project.mcpDir, name);
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, text);
  }

  async shutdown(): Promise<void> {
    await this.session.end("disconnect");
    await this.dropAreaState();
    this.editor.close();
    this.runs.hub.close();
  }

  /** Runs the areas' cleanups and forgets their state; areas recreate it on next use. */
  private async dropAreaState(): Promise<void> {
    for (const cleanup of this.cleanups.splice(0)) {
      try {
        await cleanup();
      } catch {
        // The service is being dropped either way; nothing useful to report.
      }
    }
    this.areas = {};
    this._diskTimes = undefined;
  }
}

export function log(message: string): void {
  process.stderr.write(`[godot-mcp] ${message}\n`);
}
