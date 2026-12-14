import { z } from "zod";
import { layerList, node, optValues, parent, scene, values } from "./params.ts";
import { defineTool } from "./registry.ts";

export default defineTool({
  name: "godot_physics",
  toolset: "content",
  summary: "Physics bodies, collision shapes, collision layers/masks by name, navigation regions and agents (2D/3D).",
  actions: {
    path: {
      desc: "Query a running game's 2D or 3D navigation map. Reports length and whether both endpoints are reached within tolerance, including partial routes.",
      params: {
        run: z.string().optional(),
        from: z.string(),
        to: z.string(),
        mask: z.number().int().min(1).max(4294967295).optional().describe("Navigation layers bitmask, default 1"),
        tolerance: z.number().nonnegative().optional().describe("Endpoint tolerance in world units, default 0.1"),
        limit: z.number().int().min(0).max(100).optional(),
      },
      example: { from: "Vector2(12, 12)", to: "Vector2(80, 90)" },
      run: ({ run, ...p }, ctx) => ctx.runs.call(run, "physics.path", p),
    },
    get: {
      desc: "Non-default properties of a body, area, shape or navigation node, with its shapes.",
      params: { scene, node },
      editor: "physics.get",
    },
    set: {
      desc: "Set properties of a body, area or navigation region/agent.",
      params: { scene, node, values },
      example: { node: "Player/Agent", values: { radius: 12, max_speed: 200 } },
      editor: "physics.set",
      edits: true,
    },
    body: {
      desc: "Add a body or area with a CollisionShape child.",
      params: {
        scene,
        parent,
        type: z.string().describe("StaticBody2D, RigidBody3D, CharacterBody2D, Area3D, …"),
        name: z.string().optional(),
        shape: z.string().optional().describe("shape class, default RectangleShape2D/BoxShape3D"),
        values: optValues,
      },
      example: { type: "StaticBody2D", name: "Floor", shape: "RectangleShape2D", values: { size: "Vector2(400, 20)" } },
      editor: "physics.body",
      edits: true,
    },
    shape: {
      desc: "Read, replace (type) or resize (values) the shape of a CollisionShape2D/3D or a body's first one.",
      params: { scene, node, type: z.string().optional().describe("new shape class"), values: optValues },
      example: { node: "Player/Shape", type: "CapsuleShape2D", values: { radius: 8, height: 30 } },
      editor: "physics.shape",
      edits: true,
    },
    layers: {
      desc: "Collision layer/mask (and navigation layers) of every object in a scene, by layer name.",
      params: { scene },
      editor: "physics.layers",
    },
    set_layers: {
      desc: "Set collision layer and/or mask (navigation: layer) by names or numbers.",
      params: { scene, node, layer: layerList, mask: layerList },
      example: { node: "Player", layer: ["player"], mask: ["world", 3] },
      editor: "physics.set_layers",
      edits: true,
    },
  },
});
