import { z } from "zod";
import { fail } from "../errors.ts";
import { write } from "../project/fileops.ts";
import * as s from "../project/scripts.ts";
import { defineTool } from "./registry.ts";

const list = z.array(z.string()).optional();

export default defineTool({
  name: "godot_script",
  toolset: "script",
  summary:
    "GDScript files: read with line numbers, create from a typed template, patch/write, comment out/remove functions, class_name index and uses, outline (exports/signals/methods). patch with edits: several places in one checked write.",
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
      desc: "Replace a unique exact snippet (search/replace), or lines start..end with text. edits: several search/replace edits across scripts in one write (all or nothing). Both forms type-check changed scripts after writing (ok, errors, warnings).",
      params: {
        path: z.string().optional(),
        search: z.string().optional(),
        replace: z.string().optional(),
        start: z.number().optional(),
        end: z.number().optional(),
        text: z.string().optional(),
        edits: z
          .array(z.object({ path: z.string(), search: z.string(), replace: z.string() }))
          .min(1)
          .optional()
          .describe("[{path, search, replace}, …] applied in order, instead of path; same file edits see earlier ones"),
      },
      example: {
        edits: [
          { path: "res://player.gd", search: "var lives: int = 3", replace: "var lives: int = 5" },
          { path: "res://hud.gd", search: "show_lives(3)", replace: "show_lives(5)" },
        ],
      },
      edits: true,
      run: async ({ edits, ...a }, ctx) => {
        if (edits) {
          if (Object.values(a).some((v) => v !== undefined))
            fail("Pass edits alone, or path with search/replace or start/end/text, not both.");
          return s.patchFiles(ctx, edits);
        }
        if (a.path === undefined) fail("Pass path (with search/replace or start/end/text), or edits.");
        return s.patch(ctx, { ...a, path: a.path });
      },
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
