import { z } from "zod";
import {
  dictLiteral,
  imageInfo,
  imagesIn,
  listImports,
  readDefaults,
  readImport,
  setLoop,
  reimportSelection,
  setImports,
  setProjectSettings,
  TEXTURE_SETTINGS,
} from "../content/import.ts";
import { optValues } from "./params.ts";
import { fail } from "../errors.ts";
import { toLiteral } from "../project/literal.ts";
import { defineTool } from "./registry.ts";

const path = z.string().describe("res:// asset (not the .import file)");
const page = { limit: z.number().optional(), offset: z.number().optional() };

function paginate<T>(items: T[], limit = 100, offset = 0) {
  const pageItems = items.slice(offset, offset + limit);
  return {
    total: items.length,
    items: pageItems,
    ...(offset + pageItems.length < items.length ? { next_offset: offset + pageItems.length } : {}),
  };
}

const selection = {
  path: path.optional(),
  paths: z.array(z.string()).optional(),
  pattern: z.string().optional(),
  importer: z.string().optional(),
  failed: z.boolean().optional(),
};
export default defineTool({
  name: "godot_import",
  toolset: "content",
  summary:
    "Import settings: options get/set with a real reimport, importer and texture defaults, audio loops, assets by importer, image metadata.",
  actions: {
    get: {
      desc: "Importer, resource type and import options of an asset.",
      params: { path },
      run: async ({ path: p }, ctx) => readImport(ctx, p),
    },
    set: {
      desc: "Set options by name or number across assets, or switch importer without values.",
      params: {
        ...selection,
        values: optValues,
        reimport: z.boolean().optional(),
        from_importer: z
          .string()
          .optional()
          .describe("Filter by current importer when switching. With values, importer itself filters."),
        force: z.boolean().optional(),
      },
      example: { path: "res://textures", values: { "compress/mode": "Lossless" } },
      edits: true,
      long: true,
      run: async (a, ctx) => setImports(ctx, a),
    },
    reimport: {
      desc: "Import new or existing assets by file, folder, paths, glob, importer or failed: true.",
      params: selection,
      edits: true,
      long: true,
      run: async (a, ctx) => reimportSelection(ctx, a),
    },
    defaults: {
      desc: "Read, or set (values), importer defaults for new imports (importer: texture, wav, …) and texture filter/compression settings (rendering/textures/… keys).",
      params: { importer: z.string().optional(), values: optValues },
      example: {
        importer: "texture",
        values: { "mipmaps/generate": true, "rendering/textures/canvas_textures/default_texture_filter": 0 },
      },
      edits: true,
      run: async (a, ctx) => {
        if (!a.values) return readDefaults(ctx, a.importer);
        const settings: Record<string, string> = {};
        const options: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(a.values)) {
          if (k.startsWith("rendering/")) {
            if (!TEXTURE_SETTINGS.includes(k))
              fail(`${k} is not a texture setting here; use godot_project for other settings.`);
            settings[k] = toLiteral(v);
          } else options[k] = v;
        }
        if (Object.keys(options).length) {
          if (!a.importer) fail('Pass importer (e.g. "texture") for import option defaults.');
          const current =
            (readDefaults(ctx, a.importer).importer_defaults as Record<string, Record<string, unknown>>)[a.importer] ??
            {};
          settings[`importer_defaults/${a.importer}`] = dictLiteral({ ...current, ...options });
        }
        await setProjectSettings(ctx, settings, "import defaults");
        return { changed: Object.keys(a.values), ...readDefaults(ctx, a.importer) };
      },
    },
    loop: {
      desc: "Audio loop: WAV mode forward|pingpong|backward with begin/end samples; Ogg/MP3 loop with begin = offset seconds. Reimports.",
      params: {
        path,
        value: z.boolean(),
        mode: z.string().optional(),
        begin: z.number().optional(),
        end: z.number().optional(),
      },
      example: { path: "res://audio/music.wav", value: true, mode: "forward", begin: 0, end: 44100 },
      edits: true,
      long: true,
      run: async (a, ctx) => setLoop(ctx, a),
    },
    list: {
      desc: "Imported assets by importer (texture, wav, csv_translation, scene, …), type or path substring.",
      params: {
        failed: z.boolean().optional(),
        importer: z.string().optional(),
        type: z.string().optional(),
        pattern: z.string().optional(),
        ...page,
      },
      run: async (a, ctx) => {
        const all = listImports(ctx, a);
        const counts: Record<string, number> = {};
        for (const item of all) counts[item.importer] = (counts[item.importer] ?? 0) + 1;
        return { importers: counts, ...paginate(all, a.limit, a.offset) };
      },
    },
    image: {
      desc: "Image metadata from the file header: size, format, alpha channel (a folder lists every image).",
      params: { path, ...page },
      run: async (a, ctx) => {
        const files = imagesIn(ctx, a.path);
        if (files.length === 1 && files[0] === ctx.project.normalize(a.path)) return imageInfo(ctx, a.path);
        if (!files.length) fail(`No images at ${a.path}.`);
        const result = paginate(files, a.limit ?? 50, a.offset);
        return { ...result, items: result.items.map((f) => imageInfo(ctx, f)) };
      },
    },
  },
});
