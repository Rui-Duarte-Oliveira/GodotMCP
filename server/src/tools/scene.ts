import { existsSync } from "node:fs";
import { z } from "zod";
import type { Ctx } from "../context.ts";
import { sceneOrCurrent, sceneToSave, savingScenes } from "../editor/saving.ts";
import { fail } from "../errors.ts";
import { inheritedSceneText, newSceneText, nodeNameFor } from "../scene/create.ts";
import { diffScenes, findNodes } from "../scene/query.ts";
import { defineTool } from "./registry.ts";

const scene = z.string().optional().describe("res:// scene; default the scene open in the editor");
const node = z.string().optional().describe("Start at this node (path relative to the scene root)");
const page = {
  limit: z.number().optional().describe("Max rows (default 100)"),
  offset: z.number().optional().describe("Rows to skip; use next_offset from the last page"),
};
const filters = {
  type: z.string().optional().describe("Class or class_name; subclasses match"),
  name: z.string().optional().describe("Node name: substring or glob like Btn*"),
  group: z.string().optional(),
  script: z.string().optional().describe("Script path substring or class_name"),
};

/** res:// path for a new scene file; refuses to overwrite. */
function newScenePath(ctx: Ctx, path: string): string {
  const res = ctx.project.normalize(path);
  if (!/\.tscn$/.test(res)) fail(`${res} must end in .tscn.`);
  if (existsSync(ctx.project.abs(res))) fail(`${res} already exists; pick another path or delete it first.`);
  return res;
}

export default defineTool({
  name: "godot_scene",
  toolset: "scene",
  summary:
    "Scenes: read tree (filters, pages), create, save/save-as, instantiate, inherit, diff, find nodes across scenes. Save once at the end; also_saved lists other files Godot wrote.",
  actions: {
    read: {
      desc: "Nodes of a scene in tree order (path, type; script/groups/instance only if set). Filters combine; paginated.",
      params: { scene, node, ...filters, ...page },
      example: { scene: "res://main.tscn", type: "Control", limit: 50 },
      editor: "scene.read",
    },
    create: {
      desc: "Create a new scene file with one root node (type, optional script) and open it.",
      params: {
        path: z.string().describe("res:// path of the new .tscn"),
        type: z.string().optional().describe("Root node class or class_name (default Node2D)"),
        name: z.string().optional().describe("Root node name (default from the file name)"),
        script: z.string().optional().describe("res:// script to attach to the root"),
      },
      example: { path: "res://ui/menu.tscn", type: "Control" },
      edits: true,
      run: async (args: { path: string; type?: string; name?: string; script?: string }, ctx) => {
        const path = newScenePath(ctx, args.path);
        const info = await ctx.editor.call<{ type: string; script?: string }>("scene.resolve_type", {
          type: args.type ?? "Node2D",
          ...(args.script ? { script: args.script } : {}),
        });
        await ctx.files.write(path, newSceneText(args.name ?? nodeNameFor(path), info.type, info.script));
        await ctx.editor.call("scene.open", { scene: path });
        return { created: path };
      },
    },
    save: {
      desc: "Save the open scene. Godot can also write unsaved scripts and resources, listed in also_saved.",
      params: { scene, overwrite: z.boolean().optional() },
      edits: true,
      run: async (args, ctx) => {
        const path = await sceneToSave(ctx, args.scene);
        return savingScenes(ctx, [path], () =>
          ctx.editor.call<{ saved: string }>("scene.save", { ...args, scene: path }),
        );
      },
    },
    save_as: {
      desc: "Save the scene to a new file and edit it there. Godot can also write unsaved scripts and resources, listed in also_saved.",
      params: { scene, path: z.string().describe("res:// path of the new .tscn") },
      edits: true,
      run: async (args: { scene?: string; path: string }, ctx) => {
        const path = newScenePath(ctx, args.path);
        return savingScenes(ctx, [path], () => ctx.editor.call<{ saved: string }>("scene.save_as", { ...args, path }));
      },
    },
    instantiate: {
      desc: "Add an instance of another scene as a child (undoable; save explicitly).",
      params: {
        scene,
        path: z.string().describe("res:// scene to instance"),
        parent: z.string().optional().describe("Parent node path (default the root)"),
        name: z.string().optional(),
        index: z.number().optional().describe("Position among the parent's children"),
      },
      example: { path: "res://scenes/enemy.tscn", parent: "Enemies", name: "Enemy1" },
      editor: "scene.instantiate",
      edits: true,
    },
    inherit: {
      desc: "Create a scene that inherits `scene` (like New Inherited Scene) at `path`.",
      params: {
        scene: z.string().describe("res:// base scene"),
        path: z.string().describe("res:// path of the new .tscn"),
        name: z.string().optional().describe("Root name (default the base root's name)"),
      },
      example: { scene: "res://scenes/enemy.tscn", path: "res://scenes/boss.tscn" },
      edits: true,
      run: async (args: { scene: string; path: string; name?: string }, ctx) => {
        const base = ctx.project.normalize(args.scene);
        if (!existsSync(ctx.project.abs(base))) fail(`Scene ${base} does not exist.`);
        const path = newScenePath(ctx, args.path);
        const baseText = base.endsWith(".tscn") ? ctx.files.read(base) : undefined;
        await ctx.files.write(path, inheritedSceneText(base, baseText, args.name));
        if (ctx.editor.connected) await ctx.editor.call("scene.open", { scene: path });
        return { created: path, inherits: base };
      },
    },
    diff: {
      desc: "Differences between two saved scene files: nodes added/removed, changed properties, connections.",
      params: { scene, path: z.string().describe("res:// scene to compare with") },
      example: { scene: "res://levels/a.tscn", path: "res://levels/b.tscn" },
      run: async (args: { scene?: string; path: string }, ctx) => {
        const a = await sceneOrCurrent(ctx, args.scene);
        const b = ctx.project.normalize(args.path);
        return { from: a, to: b, ...diffScenes(ctx.files.read(a), ctx.files.read(b)) };
      },
    },
    find: {
      desc: "Find nodes in every .tscn of the project by type (as written, or class_name), name, group, script, property value or instanced scene (path).",
      params: {
        ...filters,
        type: z.string().optional().describe("Type as written in the .tscn, or a class_name"),
        property: z.string().optional().describe("Nodes that set this property"),
        value: z.unknown().optional().describe("…to this value (GDScript literal or JSON)"),
        path: z.string().optional().describe("Nodes that instance this res:// scene"),
        ...page,
      },
      example: { property: "text", value: "Play" },
      run: async (args, ctx) =>
        findNodes(ctx.project.root, { ...args, ...(args.path ? { path: ctx.project.normalize(args.path) } : {}) }),
    },
  },
});
