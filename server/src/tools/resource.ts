import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { editorEdit, savingAlong } from "../editor/saving.ts";
import { resourceScript } from "../content/scaffold.ts";
import { fail } from "../errors.ts";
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
    '{property: value}; {"type": "StyleBoxFlat", …} or "StyleBoxFlat.new()" makes a sub-resource; with property naming an empty slot, values with "type" create the resource there',
  );

/** Saves through the editor with the session backup and change check of every write. */
export async function editorSave(
  ctx: Ctx,
  paths: string[],
  method: string,
  params: Record<string, unknown>,
): Promise<unknown> {
  const files = paths.map((p) => ctx.project.normalize(p));
  return ctx.files.viaEditor(files, () => ctx.editor.call(method, params));
}

const HEADLESS = "addons/godot_mcp/core/headless.gd";

/**
 * resource.create with no editor running: one headless Godot runs the editor's own create code
 * (core/headless.gd), so values are still checked by Godot.
 */
async function createHeadless(
  ctx: Ctx,
  args: { path: string; type: string; values?: Record<string, unknown> },
): Promise<unknown> {
  if (!existsSync(join(ctx.project.root, HEADLESS)))
    fail("The godot_mcp addon is not in this project; install it with `godot-mcp install`, or start the editor.");
  const path = ctx.project.normalize(args.path);
  mkdirSync(ctx.project.mcpDir, { recursive: true });
  const params = join(ctx.project.mcpDir, `create-${randomBytes(4).toString("hex")}.json`);
  writeFileSync(params, JSON.stringify({ ...args, path }));
  const run = await ctx.files
    .viaEditor([path], () =>
      runToEnd(ctx.godotBin(), ["--headless", "--path", ctx.project.root, "-s", `res://${HEADLESS}`, "--", params], {
        cwd: ctx.project.root,
        env: { ...process.env, GODOT_MCP_WORKER: "1" },
        timeoutMs: 120000,
      }),
    )
    .finally(() => rmSync(params, { force: true }));
  const line = /^@@MCP-RESULT (.*)$/m.exec(run.stdout)?.[1];
  if (!line)
    fail(
      `Godot did not finish creating ${path} (exit ${run.code}): ${run.stderr.trim().split("\n").at(-1) ?? "no output"}`,
    );
  const result = JSON.parse(line) as { _error?: string };
  if (result._error) fail(result._error);
  return result;
}

export default defineTool({
  name: "godot_resource",
  toolset: "content",
  summary: "Resources (.tres): read/create/edit/save, duplicate, scaffold a custom Resource class, diff.",
  actions: {
    read: {
      desc: "Type, script class and non-default properties; built-in sub-resources summarized (verbose: all).",
      params: target,
      example: { path: "res://resources/sword.tres" },
      editor: "resource.read",
    },
    create: {
      desc: "Create and save a resource of a built-in class or class_name with initial values (undo deletes the file). Without an editor, a headless Godot creates it.",
      params: { path, type: z.string().describe("class, e.g. StyleBoxFlat or Item"), values: values.optional() },
      example: { path: "res://items/axe.tres", type: "Item", values: { title: "Axe", price: 12 } },
      editor: "resource.create",
      edits: true,
      run: async (args, ctx) =>
        ctx.editor.connected || ctx.editor.readInfo()
          ? editorEdit(ctx, "resource.create", args)
          : createHeadless(ctx, args),
    },
    edit: {
      desc: "Set properties live in the editor (one undo step); save with action save.",
      params: { ...target, values },
      example: { path: "res://resources/sword.tres", values: { price: 40, tint: "Color(1, 0, 0, 1)" } },
      editor: "resource.edit",
      edits: true,
    },
    save: {
      desc: "Save a resource file to disk; a scene path saves that open scene with its built-in resources. Lists other files Godot wrote with it (also_saved).",
      params: { path },
      edits: true,
      run: async (args, ctx) =>
        savingAlong(ctx, [ctx.project.normalize(args.path)], () =>
          ctx.editor.call<Record<string, unknown>>("resource.save", args),
        ),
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
        if (!file.endsWith(".gd"))
          fail(`Scaffold writes a .gd script; use a path like res://data/${args.name.toLowerCase()}.gd.`);
        if (existsSync(ctx.project.abs(file))) fail(`${file} already exists; edit it with godot_script.`);
        await ctx.files.write(file, resourceScript(args.name, args.type ?? "Resource", args.fields, args.text));
        return { created: file, class: args.name };
      },
    },
    diff: {
      desc: "Property differences between path and to (live editor state), sub-resources included.",
      params: { ...target, to: z.string() },
      editor: "resource.diff",
    },
  },
});
