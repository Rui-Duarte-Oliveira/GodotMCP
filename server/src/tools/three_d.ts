import { z } from "zod";
import { asOnDisk, editorSaving } from "../editor/saving.ts";
import { node, optValues, parent, scene, values } from "./params.ts";
import { defineTool } from "./registry.ts";

export default defineTool({
  name: "godot_3d",
  toolset: "content",
  summary:
    "3D: meshes, materials, lights, Environment, cameras, CSG, GridMap/MeshLibrary, bakes (navmesh, occluders, lightmaps).",
  actions: {
    get: {
      desc: "Non-default properties of a 3D node with its mesh/material/environment expanded (GridMap: cells and items).",
      params: { scene, node },
      editor: "3d.get",
    },
    set: {
      desc: 'Set properties; "mesh:size", "material_override:albedo_color", "environment:fog_enabled" reach into resources; a class name creates one.',
      params: { scene, node, values },
      example: {
        node: "Floor",
        values: {
          mesh: "SphereMesh",
          "mesh:radius": 2,
          material_override: "StandardMaterial3D",
          "material_override:albedo_color": "Color(1, 0, 0, 1)",
        },
      },
      editor: "3d.set",
      edits: true,
    },
    create: {
      desc: "Add a 3D node with defaults (MeshInstance3D gets a BoxMesh, WorldEnvironment a sky, sun shadows), then values.",
      params: { scene, parent, type: z.string(), name: z.string().optional(), values: optValues },
      example: { type: "OmniLight3D", name: "Lamp", values: { position: "Vector3(0, 3, 0)", light_energy: 2 } },
      editor: "3d.create",
      edits: true,
    },
    gridmap: {
      desc: "Set GridMap cells [[x, y, z, item, orientation?]] (item -1 erases); library assigns a MeshLibrary.",
      params: {
        scene,
        node,
        cells: z.array(z.array(z.number())).optional(),
        library: z.string().optional().describe("res:// MeshLibrary"),
      },
      example: {
        node: "Grid",
        library: "res://tiles.tres",
        cells: [
          [0, 0, 0, 0],
          [1, 0, 0, 1, 10],
        ],
      },
      editor: "3d.gridmap",
      edits: true,
    },
    meshlib: {
      desc: "Build or update a MeshLibrary from the MeshInstance3D children of a scene (with StaticBody3D shapes).",
      params: { scene: z.string().describe("source scene"), path: z.string().describe("output .tres") },
      edits: true,
      run: async (args, ctx) =>
        editorSaving(ctx, "3d.meshlib", asOnDisk(ctx, args), { paths: [ctx.project.normalize(args.path)] }),
    },
    bake: {
      desc: "Bake a NavigationRegion2D/3D, OccluderInstance3D or LightmapGI (lightmaps need a visible editor/GPU).",
      params: { scene, node },
      edits: true,
      long: true,
      run: async (args, ctx) => editorSaving(ctx, "3d.bake", args, { timeoutMs: 600000 }),
    },
  },
});
