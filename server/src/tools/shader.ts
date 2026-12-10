import { z } from "zod";
import { existsSync } from "node:fs";
import { node, optValues, scene, values } from "./params.ts";
import { SHADER_TYPES, shaderTemplate, validateShader } from "../content/shader.ts";
import { fail } from "../errors.ts";
import { defineTool } from "./registry.ts";
import type { Ctx } from "../context.ts";

const path = z.string().optional().describe("res:// material/shader file; or pass scene+node");
const where = {
  scene,
  node: node.optional(),
  path,
  property: z.string().optional().describe("material property, default material"),
};
const stage = z.string().optional().describe("vertex|fragment|light|start|process|collide|sky|fog; default fragment");
const graph = { scene, node: node.optional(), path, property: where.property, stage };
const VS_MODES: Record<string, number> = { spatial: 0, canvas_item: 1, particles: 2, sky: 3, fog: 4 };

async function writeShader(ctx: Ctx, file: string, text: string, created: boolean) {
  await ctx.files.write(file, text);
  const res = ctx.project.normalize(file);
  if (!res.endsWith(".gdshader")) return { [created ? "created" : "changed"]: [res] };
  return { [created ? "created" : "changed"]: [res], ...(await validateShader(ctx, res)) };
}

export default defineTool({
  name: "godot_shader",
  toolset: "content",
  summary: "Shaders: .gdshader create/edit/validate, ShaderMaterial uniforms, VisualShader graph nodes.",
  actions: {
    create: {
      desc: "Create a .gdshader/.gdshaderinc (text, or a template for type) or a VisualShader .tres.",
      params: {
        path: z.string(),
        type: z.string().optional().describe(SHADER_TYPES.join("|")),
        text: z.string().optional(),
      },
      example: { path: "res://shaders/glow.gdshader", type: "canvas_item" },
      edits: true,
      run: async ({ path: file, type, text }: { path: string; type?: string; text?: string }, ctx) => {
        const res = ctx.project.normalize(file);
        if (type && !(SHADER_TYPES as readonly string[]).includes(type))
          fail(`type must be one of ${SHADER_TYPES.join(", ")}.`);
        if (existsSync(ctx.project.abs(res))) fail(`${res} already exists; change it with the edit action.`);
        if (res.endsWith(".tres")) {
          if (text) fail("A VisualShader is built with vs_add/vs_connect; leave out text.");
          await ctx.files.write(
            res,
            `[gd_resource type="VisualShader" format=3]\n\n[resource]\nmode = ${VS_MODES[type ?? "canvas_item"]}\n`,
          );
          return { created: [res] };
        }
        if (!/\.gdshader(inc)?$/.test(res)) fail("path must end in .gdshader, .gdshaderinc or .tres (VisualShader).");
        return writeShader(ctx, res, text ?? (res.endsWith("inc") ? "" : shaderTemplate(type ?? "canvas_item")), true);
      },
    },
    edit: {
      desc: "Replace a shader's text, or one exact occurrence of pattern with text; then compiles it.",
      params: {
        path: z.string(),
        text: z.string(),
        pattern: z.string().optional().describe("exact text to replace (must occur once)"),
      },
      example: {
        path: "res://shaders/wave.gdshader",
        pattern: "uniform float speed = 1.0;",
        text: "uniform float speed = 3.0;",
      },
      edits: true,
      run: async ({ path: file, text, pattern }: { path: string; text: string; pattern?: string }, ctx) => {
        const res = ctx.project.normalize(file);
        if (!/\.gdshader(inc)?$/.test(res))
          fail("edit works on .gdshader/.gdshaderinc files; VisualShaders use the vs_* actions.");
        let next = text;
        if (pattern !== undefined) {
          const current = ctx.files.read(res);
          const count = current.split(pattern).length - 1;
          if (count !== 1)
            fail(`pattern occurs ${count} times in ${res}; pass a longer exact snippet that occurs once.`);
          next = current.replace(pattern, () => text);
        }
        return writeShader(ctx, res, next, false);
      },
    },
    validate: {
      desc: "Compile a .gdshader and report the first error with its line.",
      params: { path: z.string() },
      run: async ({ path: file }: { path: string }, ctx) => validateShader(ctx, ctx.project.normalize(file)),
    },
    uniforms: {
      desc: "Uniforms of a ShaderMaterial (file, or a node's material) with values and changed defaults.",
      params: where,
      editor: "shader.uniforms",
    },
    set_uniform: {
      desc: "Set a ShaderMaterial uniform (material files are saved).",
      params: { ...where, name: z.string(), value: z.unknown() },
      example: { scene: "res://main.tscn", node: "Sprite", name: "tint", value: "Color(1, 0, 0, 1)" },
      editor: "shader.set_uniform",
      edits: true,
    },
    vs_list: {
      desc: "VisualShader nodes (id, class, position, non-default props) and connections [from, port, to, port].",
      params: graph,
      editor: "shader.vs_list",
    },
    vs_add: {
      desc: "Add a VisualShaderNode (type = class) at position; returns its id.",
      params: { ...graph, type: z.string(), position: z.string().optional(), values: optValues },
      example: {
        path: "res://shaders/graph.tres",
        type: "VisualShaderNodeFloatConstant",
        position: "Vector2(-300, 200)",
        values: { constant: 0.5 },
      },
      editor: "shader.vs_add",
      edits: true,
    },
    vs_connect: {
      desc: "Connect output port of node from to input port of node to (port indexes; node 0 is the output).",
      params: {
        ...graph,
        from: z.number(),
        from_port: z.number().optional(),
        to: z.number(),
        to_port: z.number().optional(),
      },
      example: { path: "res://shaders/graph.tres", from: 2, from_port: 0, to: 0, to_port: 0 },
      editor: "shader.vs_connect",
      edits: true,
    },
    vs_disconnect: {
      desc: "Remove a connection.",
      params: {
        ...graph,
        from: z.number(),
        from_port: z.number().optional(),
        to: z.number(),
        to_port: z.number().optional(),
      },
      editor: "shader.vs_disconnect",
      edits: true,
    },
    vs_remove: {
      desc: "Remove a node and its connections.",
      params: { ...graph, id: z.number() },
      editor: "shader.vs_remove",
      edits: true,
    },
    vs_set: {
      desc: "Set properties of a VisualShader node.",
      params: { ...graph, id: z.number(), values },
      editor: "shader.vs_set",
      edits: true,
    },
  },
});
