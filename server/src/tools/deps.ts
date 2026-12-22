import { z } from "zod";
import * as d from "../project/deps.ts";
import { defineTool } from "./registry.ts";

export default defineTool({
  name: "godot_deps",
  toolset: "project",
  summary: "Dependencies: graph of a scene/resource, unused assets, missing references, what breaks on delete.",
  actions: {
    graph: {
      desc: "Files a scene/resource/script depends on, recursively (file → its references).",
      params: { path: z.string(), depth: z.number().optional() },
      example: { path: "res://main.tscn" },
      run: async (a, ctx) => d.graph(ctx, a.path, a.depth),
    },
    cycles: {
      desc: "Show circular reference chains across the project or reachable from path. Includes runtime references that may be intentional.",
      params: { path: z.string().optional(), limit: z.number().int().positive().optional() },
      run: async (a, ctx) => d.cycles(ctx, a.path, a.limit),
    },
    unused: {
      desc: "Assets nothing references by path, uid, class_name or autoload name (scenes, resources, images, audio, video, fonts, shaders, scripts); addons skipped unless path. transitive: also those used only by unused files.",
      params: {
        type: z
          .string()
          .optional()
          .describe("art (images, audio, video, fonts, shaders, SpriteFrames), a godot_files type, or an extension"),
        path: z.string().optional().describe("folder to look in"),
        exclude: z.array(z.string()).optional().describe("folders or globs to leave out"),
        ignore_referrers: z
          .array(z.string())
          .optional()
          .describe("files/folders/globs whose references do not count (a shader warm-up scene)"),
        transitive: z.boolean().optional(),
        limit: z.number().int().positive().optional().describe("Page size per list (default 100)"),
        offset: z
          .number()
          .int()
          .nonnegative()
          .optional()
          .describe("Start in both lists. Follow next_offset and named_elsewhere_next_offset until both end."),
      },
      example: { type: "art", exclude: ["res://graphics"], transitive: true },
      run: async (a, ctx) => d.unused(ctx, a),
    },
    missing: {
      desc: "References to files that do not exist: file:line → target.",
      params: { limit: z.number().optional() },
      run: async (a, ctx) => d.missing(ctx, a.limit),
    },
    impact: {
      desc: "What deleting files/folders does: direct references by file, files that then fail to load or parse (breaks), files further up that still load, and files no longer reachable from the game (orphans may still be used by tests).",
      params: { path: z.string().optional(), paths: z.array(z.string()).optional() },
      example: { path: "res://ui/old_menu" },
      run: async (a, ctx) => d.impact(ctx, d.pathList(a)),
    },
  },
});
