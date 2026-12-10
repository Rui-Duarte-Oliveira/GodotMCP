import { z } from "zod";
import { node, optValues, parent, scene, values } from "./params.ts";
import { defineTool } from "./registry.ts";

export default defineTool({
  name: "godot_particles",
  toolset: "content",
  summary:
    "GPU/CPU particles 2D/3D and their ParticleProcessMaterial: read, set, add, convert CPU<->GPU, restart/preview.",
  actions: {
    get: {
      desc: "Non-default particle and process material properties.",
      params: { scene, node },
      editor: "particles.get",
    },
    set: {
      desc: "Set properties; keys the node lacks go to its process material (gravity, initial_velocity_min, color, …).",
      params: { scene, node, values },
      example: {
        node: "Sparks",
        values: { amount: 64, lifetime: 2, gravity: "Vector3(0, -50, 0)", color: "Color(1, 0.5, 0, 1)" },
      },
      editor: "particles.set",
      edits: true,
    },
    add: {
      desc: "Add particles ready to emit (GPU: ParticleProcessMaterial; 3D: quad mesh).",
      params: {
        scene,
        parent,
        type: z.enum(["GPUParticles2D", "GPUParticles3D", "CPUParticles2D", "CPUParticles3D"]),
        name: z.string().optional(),
        values: optValues,
      },
      editor: "particles.add",
      edits: true,
    },
    convert: {
      desc: "Replace CPU particles with equivalent GPU ones, or the reverse.",
      params: { scene, node },
      editor: "particles.convert",
      edits: true,
    },
    restart: {
      desc: "Restart emission in the editor (preview only).",
      params: { scene, node },
      editor: "particles.restart",
    },
    preview: {
      desc: "Turn emitting on (and restart) or off in the editor.",
      params: { scene, node, value: z.boolean().optional() },
      editor: "particles.preview",
      edits: true,
    },
  },
});
