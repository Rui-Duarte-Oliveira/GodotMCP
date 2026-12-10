import { z } from "zod";
import { naturalSort, parseAtlasJson, type AtlasFrame } from "../content/atlas.ts";
import { findUnusedSprites } from "../content/unused.ts";
import type { Ctx } from "../context.ts";
import { fail } from "../errors.ts";
import { ext, globMatch, globRegex, TYPES, walk } from "../project/scan.ts";
import { editorSave } from "./resource.ts";
import { defineTool } from "./registry.ts";

const path = z.string().describe("res:// SpriteFrames .tres");
const sheet = z.string().describe("res:// sprite sheet image");
const json = z.string().describe("res:// TexturePacker/Aseprite JSON");
const pattern = z.string().optional().describe('frame name glob, e.g. "walk_*"');

/** Frames listed in an atlas JSON, filtered by a name glob and naturally sorted. */
function atlasFrames(ctx: Ctx, jsonPath: string, glob?: string): AtlasFrame[] {
  const frames = parseAtlasJson(ctx.files.read(jsonPath), jsonPath);
  const re = glob ? globRegex(glob) : undefined;
  const picked = naturalSort(re ? frames.filter((f) => globMatch(f.name, re)) : frames, (f) => f.name);
  if (!picked.length) fail(`No frames in ${jsonPath}${glob ? ` match "${glob}"` : ""}.`);
  return picked;
}

function folderImages(ctx: Ctx, folder: string, glob?: string): string[] {
  const re = glob ? globRegex(glob) : undefined;
  const dir = ctx.project.normalize(folder).replace(/\/$/, "");
  const files = walk(ctx.project, dir).filter(
    (f) => TYPES.image!.includes(ext(f)) && f.slice(0, f.lastIndexOf("/")) === dir && (!re || globMatch(f, re)),
  );
  if (!files.length) fail(`No images in ${dir}${glob ? ` match "${glob}"` : ""}.`);
  return naturalSort(files, (f) => f);
}

export default defineTool({
  name: "godot_sprites",
  toolset: "content",
  summary:
    "SpriteFrames from a folder, sprite-sheet grid or atlas JSON; AtlasTexture batches; unused frames/atlas textures.",
  actions: {
    read: {
      desc: "Animations of a SpriteFrames (frames, fps, loop; verbose: textures).",
      params: { path },
      editor: "sprites.read",
    },
    frames: {
      desc: "Add/replace one animation in a SpriteFrames (created if missing) from folder images, a sheet grid (hframes, vframes, region, frames) or sheet + json frames.",
      params: {
        path,
        animation: z.string().optional().describe('default "default"'),
        fps: z.number().optional(),
        loop: z.boolean().optional(),
        folder: z.string().optional().describe("res:// folder of frame images"),
        pattern,
        sheet: sheet.optional(),
        hframes: z.number().optional(),
        vframes: z.number().optional(),
        region: z.string().optional().describe("Rect2 of the grid in the sheet"),
        frames: z.array(z.number()).optional().describe("grid cell indices to use"),
        json: json.optional(),
      },
      example: {
        path: "res://hero/hero_frames.tres",
        animation: "walk",
        sheet: "res://hero/hero.png",
        hframes: 4,
        vframes: 2,
        frames: [0, 1, 2, 3],
        fps: 8,
      },
      edits: true,
      run: async (args, ctx) => {
        const { folder, pattern: glob, json: jsonPath, ...rest } = args;
        const params: Record<string, unknown> = { ...rest };
        if (folder) params.textures = folderImages(ctx, folder, glob);
        else if (jsonPath) {
          if (!args.sheet) fail("Pass sheet: the atlas image the json describes.");
          params.cells = atlasFrames(ctx, jsonPath, glob);
        } else if (!args.sheet) fail("Pass folder, sheet (+ hframes/vframes), or sheet + json.");
        return editorSave(ctx, [args.path], "sprites.frames", params);
      },
    },
    atlas: {
      desc: "Create/update one AtlasTexture .tres per frame of a sheet from json (or regions {name: Rect2}) in folder to.",
      params: {
        sheet,
        json: json.optional(),
        regions: z.record(z.string(), z.string()).optional().describe('{name: "Rect2(x, y, w, h)"}'),
        to: z.string().optional().describe("res:// output folder (default: the sheet's)"),
        pattern,
      },
      example: { sheet: "res://ui/icons.png", json: "res://ui/icons.json" },
      edits: true,
      run: async (args, ctx) => {
        const frames: AtlasFrame[] = args.json
          ? atlasFrames(ctx, args.json, args.pattern)
          : Object.entries((args.regions ?? {}) as Record<string, string>).map(([name, region]) => ({
              name,
              region,
              margin: "Rect2(0, 0, 0, 0)",
            }));
        if (!frames.length) fail("Pass json: the atlas JSON, or regions: {name: Rect2}.");
        const sheetPath = ctx.project.normalize(args.sheet);
        const folder = (
          args.to ? ctx.project.normalize(args.to) : sheetPath.slice(0, sheetPath.lastIndexOf("/"))
        ).replace(/\/$/, "");
        const items = frames.map((f) => ({ ...f, path: `${folder}/${f.name}.tres` }));
        const result = (await editorSave(
          ctx,
          items.map((i) => i.path),
          "sprites.atlas",
          { sheet: sheetPath, items },
        )) as Record<string, unknown>;
        return { ...result, folder };
      },
    },
    unused: {
      desc: "AtlasTexture files nothing references and SpriteFrames animations never named in scripts or scenes.",
      params: { folder: z.string().optional().describe("res:// folder to check (default all)") },
      run: async ({ folder }, ctx) =>
        findUnusedSprites(ctx, folder ? ctx.project.normalize(folder).replace(/\/$/, "") : "res://"),
    },
  },
});
