import { existsSync, readFileSync } from "node:fs";
import { capturePath, finishCapture } from "../project/storage.ts";
import { z } from "zod";
import { editorEdit, savingScenes, sceneToSave } from "../editor/saving.ts";
import type { Ctx } from "../context.ts";
import { startEditor, stopEditor } from "../editor/launch.ts";
import { scriptClasses } from "../lsp/connect.ts";
import { conflictWarning } from "../lsp/validate.ts";
import { groupRepeats } from "../game/repeats.ts";
import { capped } from "../project/fs_helpers.ts";
import { touchStaleUidOwners } from "../project/uids.ts";
import { queue } from "./queue.ts";
import { waitTests } from "../testing/jobs.ts";
import { resultName } from "./params.ts";
import { defineTool, type RawResult } from "./registry.ts";

const scene = z.string().optional().describe("res:// scene; default the current one");

/**
 * Saves `scenes` through the editor with session backups and reports every file it wrote, also
 * resources saved along with a scene (also_saved).
 */
async function saveAndRemember(
  ctx: Ctx,
  method: string,
  args: Record<string, unknown>,
  scenes: string[],
): Promise<unknown> {
  const { close, ...params } = args;
  const result = await savingScenes(
    ctx,
    scenes,
    () => ctx.editor.call<{ saved: string[] }>(method, params),
    method === "editor.save_all" ? "all" : "single",
  );
  if (close) {
    const closed = await ctx.editor.call<string[]>(
      "editor.close_opened",
      method === "editor.save" ? { paths: result.saved } : {},
    );
    return { ...result, closed };
  }
  return result;
}

export default defineTool({
  name: "godot_editor",
  toolset: "core",
  summary: "Drive the Godot editor.",
  actions: {
    start: {
      desc: "Start an editor for the project with the addon enabled (visible unless headless), or connect to the running one (already_running). New assets are imported headless first.",
      params: { headless: z.boolean().optional() },
      long: true,
      run: async ({ headless }, ctx) => startEditor(ctx, { headless: headless ?? false }),
    },
    stop: {
      desc: "Close the project's editor like its close button and wait until it is gone. Use save for scenes, resources and project scripts. Discard applies to scenes and resources only. Resolve script conflicts and an unsaved_action in the editor first. Refused while a script check of this server uses the editor; agree with agents on other servers. force stops a running game and kills an editor that does not answer, or that agreed to quit and hangs (never one that refuses or shows a dialog), or ends a headless import instead.",
      params: { save: z.boolean().optional(), discard: z.boolean().optional(), force: z.boolean().optional() },
      example: { save: true },
      run: async (a, ctx) => {
        const { headless: _h, ...out } = await stopEditor(ctx, a);
        return out;
      },
    },
    restart: {
      desc: "Stop and start the editor again (same headless mode unless given): clears stale script classes, autoloads and language-server state. Takes stop's save/discard/force and is refused for the same reasons.",
      params: {
        save: z.boolean().optional(),
        discard: z.boolean().optional(),
        force: z.boolean().optional(),
        headless: z.boolean().optional(),
      },
      example: { save: true },
      long: true,
      run: async (a, ctx) => {
        const stopped = await stopEditor(ctx, a);
        const started = await startEditor(ctx, { headless: a.headless ?? stopped.headless ?? false });
        return {
          restarted: true,
          pid: started.pid,
          ...(stopped.pid ? { old_pid: stopped.pid } : {}),
          ...(stopped.saved ? { saved: stopped.saved } : {}),
          ...(stopped.killed ? { killed: true } : {}),
          ...(stopped.note ? { note: stopped.note } : {}),
        };
      },
    },
    wait: {
      desc: "Wait up to 45 s for the last long editor call, or collect a named godot_test run with result_name. Repeat while running.",
      params: { result_name: resultName.optional() },
      run: ({ result_name }, ctx) => (result_name ? waitTests(ctx, result_name) : queue.wait()),
    },
    connect: {
      desc: "Connect to the editor that has this project open.",
      params: {},
      run: async (_args, ctx) => {
        await ctx.editor.connect();
        return { connected: true, pid: ctx.editor.info?.pid, version: ctx.editor.info?.godot_version };
      },
    },
    state: {
      params: {},
      desc: "Number of open scenes (verbose: their paths too), dirty scenes, unsaved_scripts, unsaved_resources, unsaved_action (a resource change made outside MCP), changed_on_disk, missing scene files, current scene, screen, selection and playing scene.",
      run: async ({ verbose }, ctx) => {
        const { open, ...state } = await ctx.editor.call<{ open: string[] } & Record<string, unknown>>("editor.state");
        const missing = open.filter((path) => path.startsWith("res://") && !existsSync(ctx.project.abs(path)));
        return {
          open_count: open.length,
          ...(verbose ? { open } : {}),
          ...state,
          ...(missing.length ? { missing } : {}),
        };
      },
    },
    dialog: {
      desc: "List open dialogs, or press a listed button by id. Use title to disambiguate. Destructive actions require discard: true.",
      params: { button: z.string().optional(), title: z.string().optional(), discard: z.boolean().optional() },
      edits: true,
      run: (args, ctx) => editorEdit(ctx, "editor.dialog", args),
    },
    open: {
      desc: "Open a scene, or switch to its tab if it is open.",
      params: {
        scene: z.string(),
        reload: z.boolean().optional().describe("Reload from disk, discarding dirty edits only with discard: true"),
        discard: z.boolean().optional(),
      },
      editor: "editor.open",
    },
    close: {
      desc: "Close a scene tab (Godot 4.5+). Unsaved changes need discard: true.",
      params: { scene, discard: z.boolean().optional() },
      editor: "editor.close",
    },
    save: {
      desc: "Save a scene open in the editor; lists other files written with it (also_saved). close: true closes it again if the agent opened it (4.5+).",
      params: { scene, overwrite: z.boolean().optional(), close: z.boolean().optional() },
      edits: true,
      run: async (args, ctx) => {
        const path = await sceneToSave(ctx, args.scene);
        return saveAndRemember(ctx, "editor.save", { ...args, scene: path }, [path]);
      },
    },
    save_all: {
      desc: "Save every open scene; lists other files written with them (also_saved). close: true closes the scenes the agent opened (4.5+).",
      params: { overwrite: z.boolean().optional(), close: z.boolean().optional() },
      edits: true,
      run: async (args, ctx) =>
        saveAndRemember(ctx, "editor.save_all", args, await ctx.editor.call<string[]>("files.may_save")),
    },
    select: {
      desc: "Select nodes in the scene tree (replaces the selection).",
      params: { nodes: z.array(z.string()), scene },
      example: { nodes: ["Player", "UI/HUD"] },
      editor: "editor.select",
    },
    inspect: {
      desc: "Show a node or resource in the inspector and return its non-default properties (verbose: all).",
      params: {
        node: z.string().optional(),
        path: z.string().optional().describe("res:// resource instead of a node"),
        scene,
      },
      example: { node: "Player" },
      editor: "editor.inspect",
    },
    screen: {
      desc: "Switch the main screen: 2D, 3D, Script, Game (4.5+), AssetLib.",
      params: { name: z.string() },
      editor: "editor.screen",
    },
    script: {
      desc: "Open a script in the script editor at a line.",
      params: { path: z.string(), line: z.number().optional() },
      example: { path: "res://player.gd", line: 12 },
      editor: "editor.script",
    },
    camera: {
      desc: "Get or move the editor view. 2D: zoom (1 = 100%), center (Vector2) or node. 3D: node to select and focus, view top/bottom/left/right/front/rear or orthogonal/perspective. Returns the resulting zoom/center or camera transform.",
      params: {
        target: z.enum(["window", "2d", "3d"]).optional().describe("2d or 3d; default the current main screen"),
        zoom: z.number().optional(),
        center: z.string().optional(),
        node: z.string().optional(),
        view: z.string().optional(),
        scene,
      },
      example: { target: "3d", node: "Player", view: "perspective" },
      editor: "editor.camera",
    },
    undo: {
      params: {},
      desc: "Undo the newest action of the current scene (or global history); returns its name.",
      editor: "editor.undo",
    },
    redo: { params: {}, desc: "Redo the next action; returns its name.", editor: "editor.redo" },
    rescan: {
      desc: "Rescan the filesystem: register new classes and wait until new or changed assets are imported (load() works right after). Lists what was imported, reloaded (shaders), changed on disk without being loaded, and failed_scripts that do not compile; conflicts: scripts changed both on disk and in the script editor. A changed script the editor has loaded needs restart instead.",
      params: {},
      long: true,
      run: async (_a, ctx) => {
        await touchStaleUidOwners(ctx);
        const result = await ctx.editor.call<Record<string, unknown>>(
          "editor.rescan",
          { classes: scriptClasses(ctx) },
          Infinity,
        );
        // Changed outside the server since the editor connected or the last rescan, and not loaded.
        const listed = new Set(
          [result.reloaded, result.imported, result.conflicts, result.failed_scripts].flatMap((list) =>
            Array.isArray(list) ? list : [],
          ),
        );
        const changed = ctx.diskTimes
          .changed()
          .map((abs) => ctx.project.res(abs))
          .filter((path) => !listed.has(path));
        const conflicts = Array.isArray(result.conflicts) ? (result.conflicts as string[]) : [];
        return {
          ...result,
          ...(changed.length ? { changed: capped(changed, 50) } : {}),
          ...(conflicts.length ? { warning: conflictWarning(conflicts) } : {}),
        };
      },
    },
    screenshot: {
      desc: "PNG of the editor window (includes rulers and 2D axes) or its 2D/3D viewport (visible editor only), saved under .godot/mcp/out and fitted to max_size (default 1280, 0 = full).",
      params: { target: z.enum(["window", "2d", "3d"]).optional(), max_size: z.number().optional() },
      run: async (args, ctx) => {
        const output = capturePath(ctx, "editor", ".png");
        const shot = await ctx.editor.call<{
          path: string;
          width: number;
          height: number;
          source: string;
          note?: string;
        }>("editor.screenshot", { ...args, output: ctx.project.res(output) });
        if (existsSync(output)) finishCapture(output);
        const raw: RawResult = {
          content: [
            { type: "image", data: readFileSync(shot.path).toString("base64"), mimeType: "image/png" },
            {
              type: "text",
              text: JSON.stringify({
                path: ctx.project.res(shot.path),
                size: `${shot.width}x${shot.height}`,
                source: shot.source,
                ...(shot.note ? { note: shot.note } : {}),
              }),
            },
          ],
        };
        return raw;
      },
    },
    output: {
      desc: "Output panel lines after cursor `since`; returns the next cursor.",
      params: { since: z.number().optional(), limit: z.number().optional() },
      editor: "editor.output",
    },
    errors: {
      desc: "Errors and warnings logged by the editor after cursor `since` (Godot 4.5+); identical ones fold into one {text, count, per_second}.",
      params: { since: z.number().optional(), limit: z.number().optional() },
      run: async (args, ctx) => {
        const { times, ...result } = await ctx.editor.call<
          { lines: unknown[]; times?: number[] } & Record<string, unknown>
        >("editor.errors", args);
        return { ...result, lines: groupRepeats(result.lines.map((value, i) => ({ value, t: times?.[i] }))) };
      },
    },
  },
});
