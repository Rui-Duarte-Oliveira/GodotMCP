import { z } from "zod";
import { checkGdextensions, checkTemplates, readPresets, runExport } from "../export/export.ts";
import { defineTool } from "./registry.ts";

const build = {
  preset: z.string().optional().describe("Preset name; default the only (or only Linux) preset"),
  output: z.string().optional().describe("File path relative to export_dir (default build/<preset>/<game>.<ext>)"),
  timeout: z.number().int().min(10).max(3600).optional().describe("Seconds (default 600)"),
};

export default defineTool({
  name: "godot_export",
  toolset: "build",
  summary: "Export: presets, release/debug/pack/patch builds, export templates and GDExtension checks.",
  actions: {
    presets: {
      desc: "List export presets from export_presets.cfg.",
      params: {},
      run: async (_args, ctx) => ({
        presets: readPresets(ctx.project.root).map((p) => ({
          name: p.name,
          platform: p.platform,
          runnable: p.runnable,
          ...(p.exportPath ? { export_path: p.exportPath } : {}),
          ...(p.options["binary_format/architecture"] ? { arch: p.options["binary_format/architecture"] } : {}),
        })),
        export_dir: ctx.config.export_dir,
      }),
    },
    release: {
      desc: "Export a release build with the real exporter (project export plugins run; their output is in `log`).",
      params: build,
      example: { preset: "Linux" },
      run: async (args, ctx) => runExport(ctx, "release", args),
    },
    debug: {
      desc: "Export a debug build.",
      params: build,
      run: async (args, ctx) => runExport(ctx, "debug", args),
    },
    pack: {
      desc: "Export only the project data as .pck or .zip.",
      params: build,
      run: async (args, ctx) => runExport(ctx, "pack", args),
    },
    patch: {
      desc: "Export a patch pack with only the files changed since the base packs.",
      params: {
        ...build,
        patches: z
          .array(z.string())
          .optional()
          .describe("Base .pck files relative to export_dir; default the preset's"),
      },
      example: { preset: "Linux", patches: ["linux/game.pck"] },
      run: async (args, ctx) => runExport(ctx, "patch", args),
    },
    templates: {
      desc: "Are the export templates each preset needs installed for this engine version?",
      params: {},
      run: async (_args, ctx) => checkTemplates(ctx.project.root, ctx.godotVersion()),
    },
    gdextensions: {
      desc: "Check each .gdextension: library files exist and every preset's platform/arch has a library.",
      params: {},
      run: async (_args, ctx) => checkGdextensions(ctx.project.root),
    },
  },
});
