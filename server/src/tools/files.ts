import { z } from "zod";
import { fail } from "../errors.ts";
import { pathList } from "../project/deps.ts";
import { copyFrom } from "../project/copy_from.ts";
import * as f from "../project/fileops.ts";
import { defineTool } from "./registry.ts";

const type = z
  .string()
  .optional()
  .describe("scene|script|resource|image|audio|video|font|shader|model|text or an extension");

export default defineTool({
  name: "godot_files",
  toolset: "core",
  summary:
    "Project files: list, read, write, regex search, move/rename with reference fixing, delete/restore, copy_from another project, usages.",
  actions: {
    list: {
      desc: "Files under a folder (recursive), filtered by glob and type; .import/.uid sidecars hidden.",
      params: {
        path: z.string().optional().describe("folder or glob, default res://"),
        pattern: z.string().optional().describe('glob, e.g. "*.tscn" or "ui/**/*.gd"'),
        type,
        limit: z.number().optional(),
        offset: z.number().optional(),
      },
      example: { path: "res://scenes", type: "scene" },
      run: async (a, ctx) => f.list(ctx, a),
    },
    read: {
      desc: "Text of a file (start/end: 1-based line range); images give their size only.",
      params: { path: z.string(), start: z.number().optional(), end: z.number().optional() },
      run: async (a, ctx) => f.read(ctx, a.path, a.start, a.end),
    },
    write: {
      desc: "Create or overwrite a text file (refused if it changed since you read it, or the editor holds unsaved changes to it).",
      params: { path: z.string(), text: z.string() },
      edits: true,
      run: async (a, ctx) => f.write(ctx, a.path, a.text),
    },
    search: {
      desc: "Regex search across scripts, scenes, resources, shaders and configs: file:line: excerpt.",
      params: {
        pattern: z.string(),
        path: z.string().optional().describe("folder or glob"),
        type,
        limit: z.number().optional(),
        ignore_case: z.boolean().optional(),
      },
      example: { pattern: "bet_\\d", type: "script" },
      run: async (a, ctx) => f.search(ctx, a),
    },
    move: {
      desc: "Move or rename a file or folder with its sidecars and rewrite res:// references as one change. Keeps UIDs, reopens saved scenes at their new paths (4.5+) and refuses unsaved scenes.",
      params: {
        path: z.string().optional().describe("source path (or use from)"),
        from: z.string().optional().describe("alias for path"),
        to: z.string().describe("new path, or an existing folder"),
      },
      example: { path: "res://player.gd", to: "res://actors/player.gd" },
      edits: true,
      run: async ({ path, from, to }, ctx) => {
        const source = path ?? from;
        if (source === undefined || (path !== undefined && from !== undefined))
          fail("Pass exactly one source for move, either path or from.");
        return f.move(ctx, source, to);
      },
    },
    delete: {
      desc: "Delete files (with sidecars) and folders as one change; refused while something outside them references them, unless force.",
      params: {
        path: z.string().optional(),
        paths: z.array(z.string()).optional().describe("several files/folders, checked as one set"),
        force: z.boolean().optional(),
      },
      example: { paths: ["res://ui/old_menu.tscn", "res://ui/old_icons"] },
      edits: true,
      run: async (a, ctx) => f.remove(ctx, pathList(a), a.force),
    },
    restore: {
      desc: "Bring back files the server deleted (a file with its sidecars, or a folder) from the session backups.",
      params: { path: z.string().optional(), paths: z.array(z.string()).optional() },
      edits: true,
      run: async (a, ctx) => f.restore(ctx, pathList(a)),
    },
    copy_from: {
      desc: "Copy files or folders with sidecars and uids, then import them. Refuses existing files unless overwrite. copied is on disk even if reload is partial, pending, restart_required or no_editor. Check failed_imports and failed_scripts. verbose lists all paths.",
      params: {
        from: z.string().describe("absolute folder of another Godot project"),
        paths: z.array(z.string()),
        to: z.string().optional().describe("res:// folder in this project, defaults to the same paths"),
        overwrite: z.boolean().optional(),
      },
      example: { from: "D:/games/old", paths: ["res://art/hero.png"], to: "res://art" },
      edits: true,
      long: true,
      run: async (a, ctx) => copyFrom(ctx, a),
    },
    usages: {
      desc: "Where a file (res:// or uid://) or folder is referenced, by file: count, lines, names used. Several paths answer with one entry each under usages.",
      params: { path: z.string().optional(), paths: z.array(z.string()).optional() },
      example: { path: "res://player.gd" },
      run: async (a, ctx) => f.usages(ctx, pathList(a)),
    },
  },
});
