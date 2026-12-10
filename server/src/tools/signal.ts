import { z } from "zod";
import { graphQuery } from "../scene/signals.ts";
import { defineTool } from "./registry.ts";

const scene = z.string().optional().describe("res:// scene; default the scene open in the editor");
const ends = {
  scene,
  node: z.string().describe("Emitting node path"),
  name: z.string().describe("Signal name"),
  target: z.string().describe("Receiving node path"),
  method: z.string().describe("Method on the target"),
};
const page = {
  limit: z.number().optional(),
  offset: z.number().optional(),
};

export default defineTool({
  name: "godot_signal",
  toolset: "scene",
  summary:
    "Signals: connect/disconnect (saved with the scene, undoable), list a scene's connections, project-wide graph (declared, emitted, connected).",
  actions: {
    connect: {
      desc: "Connect node's signal to target's method; saved with the scene.",
      params: ends,
      example: { node: "UI/HUD/PlayButton", name: "pressed", target: ".", method: "spin" },
      editor: "signal.connect",
      edits: true,
    },
    disconnect: {
      desc: "Remove a connection.",
      params: ends,
      editor: "signal.disconnect",
      edits: true,
    },
    list: {
      desc: 'Connections the scene file saves (ends inside instances too) as "from:signal -> to:method"; node limits to connections touching it, deep to its subtree.',
      params: {
        scene,
        node: z.string().optional(),
        deep: z.boolean().optional().describe("With node: also connections touching its descendants"),
        ...page,
      },
      editor: "signal.list",
    },
    graph: {
      desc: "Project-wide: per signal, where declared and how often emitted/connected (scenes and code). name: locations for one signal; only: unconnected|unemitted.",
      params: {
        name: z.string().optional(),
        pattern: z.string().optional().describe("Glob on signal names"),
        only: z.enum(["unconnected", "unemitted"]).optional(),
        ...page,
      },
      example: { only: "unconnected" },
      run: async (args, ctx) => graphQuery(ctx.project.root, args),
    },
  },
});
