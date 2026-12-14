import { z } from "zod";
import { defineTool, type Action } from "./registry.ts";

const scene = z.string().optional().describe("res:// scene (default: current)");
const node = z.string().describe("TileMapLayer path in the scene");
const layer = { scene, node };
const cells = z.array(z.unknown()).describe('["Vector2i(0, 0)", [1, 0], …]');
const rect = z.string().describe('"Rect2i(x, y, w, h)" in cells');
const tileRef = {
  source: z.number().optional().describe("TileSet source id (default 0)"),
  tile: z.string().optional().describe('atlas coords "Vector2i(0, 0)"'),
  alt: z.number().optional(),
};
const tileset = {
  path: z.string().optional().describe("res:// TileSet"),
  scene,
  node: z.string().optional().describe("TileMapLayer whose tile_set to edit"),
};

function edit(
  desc: string,
  method: string,
  params: Record<string, z.ZodType>,
  example?: Record<string, unknown>,
): Action {
  return { desc, params, editor: `tilemap.${method}`, edits: true, ...(example ? { example } : {}) };
}

export default defineTool({
  name: "godot_tilemap",
  toolset: "content",
  summary: "TileMapLayer cells and patterns; TileSet sources, terrains, physics/navigation layers.",
  actions: {
    get: {
      desc: "Used cells [x, y, source, atlas_x, atlas_y, alt], optionally inside rect (paginated).",
      params: { ...layer, rect: rect.optional(), limit: z.number().optional(), offset: z.number().optional() },
      editor: "tilemap.get",
    },
    set: edit(
      "Set cells to one tile, or paint mixed tiles using the [x, y, source, atlas_x, atlas_y, alt] rows from get.",
      "set",
      { ...layer, cells, ...tileRef },
      { node: "Ground", cells: ["Vector2i(0, 0)", [1, 0]], source: 0, tile: "Vector2i(2, 0)" },
    ),
    erase: edit("Erase cells, or every cell inside rect.", "erase", {
      ...layer,
      cells: cells.optional(),
      rect: rect.optional(),
    }),
    fill: edit("Fill a rect with one tile.", "fill", { ...layer, rect, ...tileRef }),
    pattern: edit("Paint at coords the cells copied from rect of this layer, or TileSet pattern index.", "pattern", {
      ...layer,
      coords: z.string(),
      rect: rect.optional(),
      index: z.number().optional(),
    }),
    terrain: edit("Paint cells with a terrain, connecting neighbours (set_cells_terrain_connect).", "terrain", {
      ...layer,
      cells,
      terrain_set: z.number().optional(),
      terrain: z.number(),
    }),
    tileset: {
      desc: "TileSet summary (sources, layers, terrains); with source its tiles; with source + tile its tile data.",
      params: { ...tileset, ...tileRef },
      editor: "tilemap.tileset",
    },
    add_source: edit(
      "Add an atlas source from texture with tiles in every non-empty cell (size: region size).",
      "add_source",
      {
        ...tileset,
        texture: z.string(),
        size: z.string().optional().describe('"Vector2i(16, 16)"'),
        source: z.number().optional(),
      },
    ),
    add_tiles: edit("Create tiles at atlas coords cells (size in cells).", "add_tiles", {
      ...tileset,
      source: z.number().optional(),
      cells,
      size: z.string().optional(),
    }),
    add_layer: edit(
      "Add a physics, navigation, custom_data (value: type) or terrain_set (value: mode) layer, or a terrain (terrain_set, name, color).",
      "add_layer",
      {
        ...tileset,
        kind: z.string().describe("physics|navigation|terrain_set|terrain|custom_data"),
        name: z.string().optional(),
        value: z.string().optional(),
        terrain_set: z.number().optional(),
        color: z.string().optional(),
      },
    ),
    tile: edit(
      'Set tile data: terrain_set, terrain, "terrains_peering_bit/right_side", custom_data_0, "physics_layer_0/polygon" (points), "navigation_layer_0/polygon" (points)…',
      "tile",
      { ...tileset, ...tileRef, values: z.record(z.string(), z.unknown()) },
      {
        path: "res://level/tiles.tres",
        source: 0,
        tile: "Vector2i(1, 0)",
        values: { "physics_layer_0/polygon": "PackedVector2Array(-8, -8, 8, -8, 8, 8, -8, 8)" },
      },
    ),
  },
});
