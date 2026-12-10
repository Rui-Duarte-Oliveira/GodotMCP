import { z } from "zod";
import { write } from "../project/fileops.ts";
import * as s from "../project/scripts.ts";
import { defineTool } from "./registry.ts";

const list = z.array(z.string()).optional();

export default defineTool({
  name: "godot_script",
  toolset: "script",
  summary:
    "GDScript files: read with line numbers, create from a typed template, patch/write, comment out/remove functions, class_name index and uses, outline (exports/signals/methods).",
  actions: {
    read: {
      desc: "Script text with line numbers; start/end for a range.",
      params: { path: z.string(), start: z.number().optional(), end: z.number().optional() },
      run: async (a, ctx) => s.read(ctx, a.path, a.start, a.end),
    },
    create: {
      desc: "New script in style-guide order with static types (or your own text).",
      params: {
        path: z.string(),
        extends: z.string().optional().describe("default Node"),
        class_name: z.string().optional(),
        tool: z.boolean().optional(),
        signals: list.describe('e.g. ["hit(damage: int)"]'),
        exports: list.describe('e.g. ["speed: float = 200.0"]'),
        methods: list.describe('e.g. ["take_damage(damage: int) -> void"]'),
        ready: z.boolean().optional().describe("add _ready (default true)"),
        text: z.string().optional().describe("full text instead of the template"),
      },
      example: {
        path: "res://actors/enemy.gd",
        extends: "CharacterBody2D",
        class_name: "Enemy",
        signals: ["died"],
        exports: ["speed: float = 120.0"],
      },
      edits: true,
      run: async (a, ctx) => s.create(ctx, a.path, a),
    },
    patch: {
      desc: "Replace a unique exact snippet (search/replace), or lines start..end with text.",
      params: {
        path: z.string(),
        search: z.string().optional(),
        replace: z.string().optional(),
        start: z.number().optional(),
        end: z.number().optional(),
        text: z.string().optional(),
      },
      example: {
        path: "res://player.gd",
        search: "@export var speed: float = 200.0",
        replace: "@export var speed: float = 260.0",
      },
      edits: true,
      run: async (a, ctx) => s.patch(ctx, a),
    },
    write: {
      desc: "Replace the whole script.",
      params: { path: z.string(), text: z.string() },
      edits: true,
      run: async (a, ctx) => write(ctx, a.path, a.text),
    },
    comment_out: {
      desc: 'Comment out functions by name with their ## docs. stub: keep the signature with this body ("auto": one that parses for the return type) so callers still parse.',
      params: { path: z.string(), functions: z.array(z.string()), stub: z.string().optional() },
      example: { path: "res://reporter.gd", functions: ["send_bonus", "send_jackpot"], stub: "auto" },
      edits: true,
      run: async (a, ctx) => s.editFunctions(ctx, a, "comment_out"),
    },
    remove: {
      desc: "Remove functions by name with their ## docs and annotations (stub: keep the signature with that body).",
      params: { path: z.string(), functions: z.array(z.string()), stub: z.string().optional() },
      edits: true,
      run: async (a, ctx) => s.editFunctions(ctx, a, "remove"),
    },
    uses: {
      desc: "Code using class_names (not comments/strings), by file: names, or every class declared under folder path (also one the server deleted); unused lists names nothing uses.",
      params: { names: list, path: z.string().optional(), limit: z.number().optional() },
      example: { path: "res://bonus/old" },
      run: async (a, ctx) => s.classUses(ctx, a),
    },
    classes: {
      desc: "class_name index of the project: Name → path < base.",
      params: { pattern: z.string().optional().describe("regex on the name"), limit: z.number().optional() },
      run: async (a, ctx) => s.classes(ctx, a.pattern, a.limit),
    },
    outline: {
      desc: "extends, class_name, signals, exports and methods with their types.",
      params: { path: z.string() },
      run: async (a, ctx) => s.scriptOutline(ctx, a.path),
    },
  },
});
