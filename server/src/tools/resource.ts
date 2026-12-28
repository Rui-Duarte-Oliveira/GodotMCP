import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { capturePath, finishCapture } from "../project/storage.ts";
import { z } from "zod";
import { asOnDisk, editorEdit, saveFiles } from "../editor/saving.ts";
import { resourceScript } from "../content/scaffold.ts";
import { fail } from "../errors.ts";
import { parseGodotJson } from "../godot-text.ts";
import { pathList } from "../project/deps.ts";
import type { Ctx } from "../context.ts";
import { runToEnd } from "../procs.ts";
import { defineTool } from "./registry.ts";

const path = z.string().describe("res:// resource file");
const target = {
  path: path.optional(),
  scene: z.string().optional().describe("res:// scene for node (default: current)"),
  node: z.string().optional().describe("node holding the resource (with property)"),
  property: z.string().optional().describe("property holding the (sub-)resource"),
};
const values = z
  .record(z.string(), z.unknown())
  .describe(
    '{property: value}; {"type": "StyleBoxFlat", …} or "StyleBoxFlat.new()" makes a sub-resource; with property naming an empty slot, values with "type" create the resource there; keys of a typed dictionary are read as its key type, e.g. "1" or "preload(\\"res://a.tres\\")"',
  );

/** Saves through the editor with the session backup and change check of every write. */
export async function editorSave(
  ctx: Ctx,
  paths: string[],
  method: string,
  params: Record<string, unknown>,
): Promise<unknown> {
  const files = paths.map((p) => ctx.project.normalize(p));
  return ctx.files.viaEditor(files, () => ctx.editor.call(method, asOnDisk(ctx, params)));
}

const HEADLESS = "addons/godot_mcp/core/headless.gd";

/**
 * resource.create with no editor running: one headless Godot runs the editor's own create code
 * (core/headless.gd), so values are still checked by Godot.
 */
async function createHeadless(
  ctx: Ctx,
  args: { path: string; type: string; values?: Record<string, unknown>; replace?: boolean; verbose?: boolean },
): Promise<unknown> {
  if (!existsSync(join(ctx.project.root, HEADLESS)))
    fail("The godot_mcp addon is not in this project; install it with `godot-mcp install`, or start the editor.");
  const path = ctx.project.normalize(args.path);
  mkdirSync(ctx.project.mcpDir, { recursive: true });
  const params = join(ctx.project.mcpDir, `create-${randomBytes(4).toString("hex")}.json`);
  writeFileSync(params, JSON.stringify({ ...args, path }));
  return ctx.files
    .viaEditor([path], async () => {
      const run = await runToEnd(
        ctx.godotBin(),
        ["--headless", "--path", ctx.project.root, "-s", `res://${HEADLESS}`, "--", params],
        {
          cwd: ctx.project.root,
          env: { ...process.env, GODOT_MCP_WORKER: "1" },
          timeoutMs: 120000,
        },
      );
      const line = /^@@MCP-RESULT ([^\r\n]*)/m.exec(run.stdout)?.[1];
      if (!line)
        fail(
          `Godot did not finish creating ${path} (exit ${run.code}): ${run.stderr.trim().split("\n").at(-1) ?? "no output"}`,
        );
      const result = parseGodotJson(line) as { _error?: string };
      if (result._error) fail(result._error);
      return result;
    })
    .finally(() => rmSync(params, { force: true }));
}

export default defineTool({
  name: "godot_resource",
  toolset: "content",
  summary:
    'Resources (.tres). create saves, edit saves with save: true, save takes paths. Values accept GDScript literals like Color(1, 0, 0) and [preload("res://item.tres")].',
  actions: {
    preview: {
      desc: "Render a texture, mesh, material or scene as a PNG in the editor. Meshes, materials and scenes require a visible editor.",
      params: { path, max_size: z.number().int().min(64).max(2048).optional() },
      run: async (a, ctx) => {
        const output = capturePath(ctx, "resource", ".png");
        const shot = await ctx.editor.call<{ path: string; width: number; height: number }>("resource.preview", {
          ...a,
          output: ctx.project.res(output),
          path: ctx.project.normalize(a.path),
        });
        if (existsSync(output)) finishCapture(output);
        return {
          content: [
            { type: "image", mimeType: "image/png", data: readFileSync(ctx.project.abs(shot.path)).toString("base64") },
            { type: "text", text: JSON.stringify(shot) },
          ],
        };
      },
    },
    read: {
      desc: "Live type, script class and non-default properties (verbose: all). A matching file read acknowledges disk changes. Reload a whole resource from disk with reload: true.",
      params: {
        ...target,
        reload: z.boolean().optional(),
        discard: z.boolean().optional().describe("Allow reloading over unsaved resource edits"),
      },
      example: { path: "res://resources/sword.tres" },
      run: async (args, ctx) => {
        if (args.path && !args.path.startsWith("uid://")) args.path = ctx.project.normalize(args.path);
        const { _read, ...result } = await ctx.editor.call<
          { _read?: [string, string | null] } & Record<string, unknown>
        >("resource.read", args);
        if (_read) ctx.files.readInEditor(..._read);
        return result;
      },
    },
    create: {
      desc: "Create and save a resource of a built-in class or class_name with initial values (undo deletes the file; replace: rewrite an existing file, keeping its uid; verbose: values set). Without an editor, a headless Godot creates it.",
      params: {
        path,
        type: z.string().describe("class, e.g. StyleBoxFlat or Item"),
        values: values.optional(),
        replace: z.boolean().optional().describe("rewrite an existing file in place (backed up, uid kept)"),
      },
      example: { path: "res://items/axe.tres", type: "Item", values: { title: "Axe", price: 12 } },
      editor: "resource.create",
      edits: true,
      run: async (args, ctx) =>
        ctx.editor.running ? editorEdit(ctx, "resource.create", args) : createHeadless(ctx, args),
    },
    edit: {
      desc: 'Set properties live in one undo step. Checks the script and inherited exports first. Save unsaved script edits before retrying. save: true saves after the edit or after all ops succeed. For an existing Curve2D point use values: {"point_0/position":"Vector2(12, 24)"}.',
      params: { ...target, values, save: z.boolean().optional().describe("save the edited file afterwards") },
      example: { path: "res://resources/sword.tres", values: { price: 40, tint: "Color(1, 0, 0, 1)" }, save: true },
      editor: "resource.edit",
      edits: true,
    },
    save: {
      desc: "Save resource files (path or paths) to disk; a scene path saves that open scene with its built-in resources. Lists other files Godot wrote with them (also_saved).",
      params: {
        path: path.optional(),
        overwrite: z.boolean().optional().describe("Allow overwriting the named scenes or resources changed on disk"),
        paths: z.array(z.string()).optional().describe("several files at once"),
      },
      edits: true,
      run: async (args, ctx) => saveFiles(ctx, pathList(args), args.overwrite),
    },
    duplicate: {
      desc: "Copy a resource to a new file (deep: also copy sub-resources).",
      params: { ...target, to: z.string().describe("res:// destination"), deep: z.boolean().optional() },
      edits: true,
      run: async (args, ctx) => editorSave(ctx, [args.to], "resource.duplicate", args),
    },
    scaffold: {
      desc: "Write a custom Resource class script with typed @export fields and groups.",
      params: {
        path,
        name: z.string().describe("class_name"),
        type: z.string().optional().describe("base class (default Resource)"),
        fields: z.array(z.string()).describe('"name: Type = default", "Group/name: Type"'),
        text: z.string().optional().describe("doc comment"),
      },
      example: {
        path: "res://data/weapon_data.gd",
        name: "WeaponData",
        fields: ["title: String", "Stats/damage: int = 10", "Stats/speed: float = 1.5"],
      },
      edits: true,
      run: async (args, ctx) => {
        const file = ctx.project.normalize(args.path);
        if (!/\.gd$/i.test(file))
          fail(`Scaffold writes a .gd script; use a path like res://data/${args.name.toLowerCase()}.gd.`);
        if (existsSync(ctx.project.abs(file))) fail(`${file} already exists; edit it with godot_script.`);
        await ctx.files.write(file, resourceScript(args.name, args.type ?? "Resource", args.fields, args.text));
        return { created: file, class: args.name };
      },
    },
    diff: {
      desc: "Resource property differences (use godot_scene diff for saved scenes) between path and to (live editor state), sub-resources included; without to, the file on disk vs its unsaved state.",
      params: { ...target, to: z.string().optional() },
      editor: "resource.diff",
    },
  },
});
