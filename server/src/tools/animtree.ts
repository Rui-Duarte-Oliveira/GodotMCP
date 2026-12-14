import { z } from "zod";
import { defineTool } from "./registry.ts";

const tree = {
  scene: z.string().optional().describe("res:// scene (default: current)"),
  node: z.string().optional().describe("AnimationTree path in the scene"),
  path: z.string().optional().describe("a .tres whose root is the graph (instead of node); save with godot_resource"),
};
const graph = {
  ...tree,
  parent: z.string().optional().describe('nested graph path, "" = tree root, "Move/Blend"'),
};

export default defineTool({
  name: "godot_animtree",
  toolset: "content",
  summary:
    "AnimationTree state machines, blend trees and blend spaces, in a scene's tree (node) or a .tres (path): states/nodes/points, transitions/connections, parameters.",
  actions: {
    read: {
      desc: "States and transitions, or nodes and connections, of the graph at parent.",
      params: graph,
      editor: "animtree.read",
    },
    root: {
      desc: "Set a new tree root (StateMachine, BlendTree, BlendSpace1D/2D).",
      params: { ...tree, type: z.string() },
      editor: "animtree.root",
      edits: true,
    },
    add: {
      desc: "Add a state or blend node (type Animation, StateMachine, BlendTree, Blend2, OneShot, TimeScale…); in a blend space, a point at position.",
      params: {
        ...graph,
        name: z.string().optional(),
        type: z.string().optional(),
        animation: z.string().optional(),
        position: z
          .union([z.string(), z.number()])
          .optional()
          .describe("graph position Vector2; blend point: a number (1D) or Vector2 (2D)"),
      },
      example: { node: "Tree", name: "run", type: "Animation", animation: "run" },
      editor: "animtree.add",
      edits: true,
    },
    remove: {
      desc: "Remove a state or node with its transitions/connections, or a blend point (its animation or index).",
      params: { ...graph, name: z.string() },
      editor: "animtree.remove",
      edits: true,
    },
    connect: {
      desc: "State machine: add/update transition from→to (switch, advance, condition, expression, xfade). Blend tree: from's output into to's input port.",
      params: {
        ...graph,
        from: z.string(),
        to: z.string(),
        port: z.number().optional(),
        switch: z.string().describe("immediate|sync|at_end").optional(),
        advance: z.string().describe("disabled|enabled|auto").optional(),
        condition: z.string().optional(),
        expression: z.string().optional(),
        xfade: z.number().optional(),
      },
      example: { node: "Tree", from: "idle", to: "run", advance: "auto", condition: "moving", xfade: 0.2 },
      editor: "animtree.connect",
      edits: true,
    },
    disconnect: {
      desc: "Remove transition from→to, or the connection into to's input port.",
      params: { ...graph, from: z.string().optional(), to: z.string(), port: z.number().optional() },
      editor: "animtree.disconnect",
      edits: true,
    },
    params: {
      desc: "Tree parameters (conditions, blend amounts, playback) with values.",
      params: tree,
      editor: "animtree.params",
    },
    set_param: {
      desc: 'Set a parameter, e.g. property "conditions/moving", value true.',
      params: { ...tree, property: z.string(), value: z.unknown() },
      editor: "animtree.set_param",
      edits: true,
    },
  },
});
