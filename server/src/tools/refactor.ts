import { z } from "zod";
import { moveMember } from "../project/move_member.ts";
import * as r from "../project/refactor.ts";
import { defineTool } from "./registry.ts";

const dry = z.boolean().optional().describe("default true: list the edits; false writes them all");

export default defineTool({
  name: "godot_refactor",
  toolset: "project",
  summary:
    "Project-wide renames (node path, signal, class_name, property), moving an enum/const between classes, and resource replacement; previews by default (dry_run).",
  actions: {
    node: {
      desc: "Rename a node and fix NodePaths, $paths/get_node in attached scripts, connections, animation tracks and instancing scenes.",
      params: { scene: z.string(), node: z.string(), to: z.string().describe("new name"), dry_run: dry },
      example: { scene: "res://main.tscn", node: "UI/HUD/Score", to: "ScoreLabel" },
      edits: true,
      run: async (a, ctx) => r.renameNode(ctx, a.scene, a.node, a.to, a.dry_run ?? true),
    },
    signal: {
      desc: "Rename a signal declared in a script: declaration, emits, connects, scene connections.",
      params: { path: z.string().describe("script declaring it"), name: z.string(), to: z.string(), dry_run: dry },
      edits: true,
      run: async (a, ctx) => r.renameSignal(ctx, a.path, a.name, a.to, a.dry_run ?? true),
    },
    class: {
      desc: "Rename a class_name in every script and resource header.",
      params: { name: z.string(), to: z.string(), dry_run: dry },
      edits: true,
      run: async (a, ctx) => r.renameClass(ctx, a.name, a.to, a.dry_run ?? true),
    },
    property: {
      desc: "Rename a script property (e.g. an @export): code, subclasses, and saved values in scenes/resources.",
      params: { path: z.string(), name: z.string(), to: z.string(), dry_run: dry },
      edits: true,
      run: async (a, ctx) => r.renameProperty(ctx, a.path, a.name, a.to, a.dry_run ?? true),
    },
    member: {
      desc: "Move a top-level enum or const to another script (to, needs a class_name) and rewrite A.Name to B.Name everywhere; retype (enums): write that type (int) where it was a type. Without to, only retypes.",
      params: {
        path: z.string().describe("script declaring it"),
        name: z.string(),
        to: z.string().optional(),
        retype: z.string().optional(),
        dry_run: dry,
      },
      example: { path: "res://ui/bonus_ui.gd", name: "BackgroundSound", to: "res://audio/sound.gd" },
      edits: true,
      run: async (a, ctx) => moveMember(ctx, a, a.dry_run ?? true),
    },
    resource: {
      desc: "Point every reference to a resource at another one (e.g. swap a font everywhere).",
      params: { path: z.string().describe("resource to replace"), to: z.string(), dry_run: dry },
      example: { path: "res://fonts/old.ttf", to: "res://fonts/new.ttf", dry_run: false },
      edits: true,
      run: async (a, ctx) => r.replaceResource(ctx, a.path, a.to, a.dry_run ?? true),
    },
  },
});
