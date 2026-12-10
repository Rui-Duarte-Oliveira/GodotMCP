import { readFileSync } from "node:fs";
import { z } from "zod";
import { savingScenes, sceneOrCurrent } from "../editor/saving.ts";
import type { Ctx } from "../context.ts";
import { startEditor, stopEditor } from "../editor/launch.ts";
import { capped } from "../project/fs_helpers.ts";
import { touchStaleUidOwners } from "../project/uids.ts";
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
  const result = await savingScenes(ctx, scenes, () =>
    ctx.editor.call<{ saved: string[]; closed?: string[] }>(method, args),
  );
  // The editor wrote these for the agent; later server writes should not see them as foreign.
  for (const path of result.saved) ctx.files.remember(path);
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
      run: async ({ headless }: { headless?: boolean }, ctx) => startEditor(ctx, { headless: headless ?? false }),
    },
    stop: {
      desc: "Close the project's editor like its close button and wait until it is gone. Unsaved scenes need save or discard; force kills an editor that does not answer or quit.",
      params: { save: z.boolean().optional(), discard: z.boolean().optional(), force: z.boolean().optional() },
      example: { save: true },
      run: async (a: { save?: boolean; discard?: boolean; force?: boolean }, ctx) => {
        const { headless: _h, ...out } = await stopEditor(ctx, a);
        return out;
      },
    },
    restart: {
      desc: "Stop and start the editor again (same headless mode unless given): clears stale script classes, autoloads and language-server state. Takes stop's save/discard/force.",
      params: {
        save: z.boolean().optional(),
        discard: z.boolean().optional(),
        force: z.boolean().optional(),
        headless: z.boolean().optional(),
      },
      example: { save: true },
      run: async (a: { save?: boolean; discard?: boolean; force?: boolean; headless?: boolean }, ctx) => {
        const stopped = await stopEditor(ctx, a);
        const started = await startEditor(ctx, { headless: a.headless ?? stopped.headless ?? false });
        return {
          restarted: true,
          pid: started.pid,
          ...(stopped.pid ? { old_pid: stopped.pid } : {}),
          ...(stopped.saved ? { saved: stopped.saved } : {}),
        };
      },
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
      desc: "Open and unsaved scenes, current scene, main screen, selection, playing scene.",
      editor: "editor.state",
    },
    open: {
      desc: "Open a scene, or switch to its tab if it is open.",
      params: { scene: z.string() },
      editor: "editor.open",
    },
    close: {
      desc: "Close a scene tab (Godot 4.5+). Unsaved changes need discard: true.",
      params: { scene, discard: z.boolean().optional() },
      editor: "editor.close",
    },
    save: {
      desc: "Save a scene open in the editor; lists other files written with it (also_saved). close: true closes it again if the agent opened it (4.5+).",
      params: { scene, close: z.boolean().optional() },
      edits: true,
      run: async (args: Record<string, unknown>, ctx) =>
        saveAndRemember(ctx, "editor.save", args, [await sceneOrCurrent(ctx, args.scene as string | undefined)]),
    },
    save_all: {
      desc: "Save every open scene; lists other files written with them (also_saved). close: true closes the scenes the agent opened (4.5+).",
      params: { close: z.boolean().optional() },
      edits: true,
      run: async (args: Record<string, unknown>, ctx) =>
        saveAndRemember(ctx, "editor.save_all", args, await ctx.unsavedScenes()),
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
      desc: "Get or move the editor view. 2D: zoom (1 = 100%), center (Vector2) or node. 3D: node to focus, view top/bottom/left/right/front/rear or orthogonal/perspective. Returns the resulting zoom/center or camera transform.",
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
      desc: "Rescan the filesystem: reload scripts changed on disk, then wait until new or changed assets are imported (load() works right after). Lists what was imported, reloaded, changed on disk without being loaded, and failed.",
      params: {},
      run: async (_a, ctx) => {
        await touchStaleUidOwners(ctx);
        const result = await ctx.editor.call<Record<string, unknown>>("editor.rescan", {}, 310000);
        // Changed outside the server since the editor connected or the last rescan, and not loaded.
        const listed = new Set([result.reloaded, result.imported].flatMap((list) => (Array.isArray(list) ? list : [])));
        const changed = ctx.diskTimes
          .changed()
          .map((abs) => ctx.project.res(abs))
          .filter((path) => !listed.has(path));
        if (!changed.length) return result;
        return { ...result, changed: capped(changed, 50) };
      },
    },
    screenshot: {
      desc: "PNG of the editor window or its 2D/3D viewport (visible editor only), saved under .godot/mcp/out and fitted to max_size (default 1280, 0 = full).",
      params: { target: z.enum(["window", "2d", "3d"]).optional(), max_size: z.number().optional() },
      run: async (args: Record<string, unknown>, ctx) => {
        const shot = await ctx.editor.call<{ path: string; width: number; height: number; source: string }>(
          "editor.screenshot",
          args,
        );
        const raw: RawResult = {
          content: [
            { type: "image", data: readFileSync(shot.path).toString("base64"), mimeType: "image/png" },
            {
              type: "text",
              text: JSON.stringify({
                path: ctx.project.res(shot.path),
                size: `${shot.width}x${shot.height}`,
                source: shot.source,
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
      desc: "Errors and warnings logged by the editor after cursor `since` (Godot 4.5+).",
      params: { since: z.number().optional(), limit: z.number().optional() },
      editor: "editor.errors",
    },
  },
});
