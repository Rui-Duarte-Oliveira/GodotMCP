import { z } from "zod";
import { pathList } from "../project/deps.ts";
import * as f from "../project/fileops.ts";
import { defineTool } from "./registry.ts";

const type = z.string().optional().describe("scene|script|resource|image|audio|font|shader|model|text or an extension");

export default defineTool({
  name: "godot_files",
  toolset: "core",
  summary: "Project files: list, read, write, regex search, move/rename with reference fixing, delete/restore, usages.",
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
      desc: "Create or overwrite a text file (refused if it changed since you read it, or is an open scene with unsaved edits).",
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
      desc: "Move/rename a file or folder with its .uid/.import sidecars and rewrite res:// references everywhere (uids stay), as one change: checked first, put back if a step fails.",
      params: { path: z.string(), to: z.string().describe("new path, or an existing folder") },
      example: { path: "res://player.gd", to: "res://actors/player.gd" },
      edits: true,
      run: async (a, ctx) => f.move(ctx, a.path, a.to),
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
    usages: {
      desc: "Where a file (res:// or uid://) or folder is referenced, by file: count, lines, names used.",
      params: { path: z.string() },
      run: async (a, ctx) => f.usages(ctx, a.path),
    },
  },
});
