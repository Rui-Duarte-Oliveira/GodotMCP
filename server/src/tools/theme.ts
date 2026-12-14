import { z } from "zod";
import { defineTool } from "./registry.ts";

const scene = z.string().optional().describe("res:// scene (default: current)");
const target = {
  path: z.string().optional().describe("res:// Theme/StyleBox/LabelSettings/Font"),
  scene,
  node: z.string().optional().describe("node holding the resource (with property)"),
  property: z.string().optional().describe('e.g. "theme", "label_settings"'),
};
const type = z.string().describe('theme type, e.g. "Button"');

export default defineTool({
  name: "godot_theme",
  toolset: "content",
  summary: "Theme items, StyleBox/LabelSettings/Font properties, apply to Controls, theme overrides in a scene.",
  actions: {
    read: {
      desc: "Theme items per type (filter: type); other resources: non-default properties.",
      params: { ...target, type: type.optional() },
      editor: "theme.read",
    },
    create: {
      desc: "Create and save a Theme, StyleBoxFlat/Texture/Line, LabelSettings, SystemFont, FontVariation… with values.",
      params: { path: z.string(), type: z.string(), values: z.record(z.string(), z.unknown()).optional() },
      example: {
        path: "res://ui/panel.tres",
        type: "StyleBoxFlat",
        values: { bg_color: "Color(0.1, 0.1, 0.2, 1)", corner_radius_top_left: 8 },
      },
      editor: "resource.create",
      edits: true,
    },
    set: {
      desc: 'Set a theme item (kind color|constant|font|font_size|icon|stylebox, null clears), or kind "variation" with the base type as value. Save a theme file with godot_resource save.',
      params: { ...target, type, kind: z.string(), name: z.string().optional(), value: z.unknown() },
      example: {
        path: "res://ui/theme.tres",
        type: "Button",
        kind: "stylebox",
        name: "hover",
        value: { type: "StyleBoxFlat", bg_color: "Color(0.3, 0.3, 0.6, 1)" },
      },
      editor: "theme.set",
      edits: true,
    },
    edit: {
      desc: "Set properties of a StyleBox/LabelSettings/Font, or (type + name) of a stylebox/font/icon inside a Theme.",
      params: {
        ...target,
        type: type.optional(),
        name: z.string().optional(),
        values: z.record(z.string(), z.unknown()),
      },
      editor: "theme.edit",
      edits: true,
    },
    apply: {
      desc: "Apply a Theme or LabelSettings (path) to a node, or with name a StyleBox/Font/Texture override.",
      params: { scene, node: z.string(), path: z.string(), name: z.string().optional() },
      editor: "theme.apply",
      edits: true,
    },
    overrides: {
      desc: "Nodes in a scene with theme overrides, a theme, type variation or label settings.",
      params: { scene },
      editor: "theme.overrides",
    },
  },
});
