import { z } from "zod";
import { defineTool } from "./registry.ts";

const scene = z.string().optional().describe("res:// scene; default the current one");
const node = z.string().describe("Control path relative to the scene root");
const flags = z.string().optional().describe('fill, expand, shrink_center, shrink_end, shrink_begin or "fill|expand"');

export default defineTool({
  name: "godot_ui",
  toolset: "scene",
  summary: "Control layout: anchor presets, sizing, theme overrides, focus neighbours, off-screen/overlap audit.",
  actions: {
    preset: {
      desc: "Apply an anchor/offset layout preset like the editor's Anchors menu (not inside Containers).",
      params: {
        node,
        preset: z.string().describe("top_left … full_rect, e.g. center, bottom_wide, full_rect"),
        mode: z.string().optional().describe("minsize, keep_width, keep_height or keep_size (default)"),
        margin: z.number().optional(),
        scene,
      },
      example: { node: "UI/HUD/PlayButton", preset: "center_bottom", margin: 40 },
      editor: "ui.preset",
      edits: true,
    },
    sizing: {
      desc: "Container sizing: size flags, stretch ratio, minimum size.",
      params: {
        node,
        horizontal: flags,
        vertical: flags,
        stretch: z.number().optional(),
        min_size: z.string().optional().describe("Vector2 literal"),
        scene,
      },
      example: { node: "UI/Menu/Play", horizontal: "fill|expand", min_size: "Vector2(0, 64)" },
      editor: "ui.sizing",
      edits: true,
    },
    theme: {
      desc: "Add or (value null) remove a theme override on a Control.",
      params: {
        node,
        kind: z.enum(["color", "constant", "font", "font_size", "stylebox", "icon"]),
        name: z.string().describe("theme item, e.g. font_color, separation, normal"),
        value: z.unknown().optional().describe("literal or res:// path; omit or null to remove"),
        scene,
      },
      example: { node: "UI/HUD/Score", kind: "color", name: "font_color", value: "Color(1, 0.8, 0, 1)" },
      editor: "ui.theme",
      edits: true,
    },
    focus: {
      desc: 'Set focus neighbours ("" clears); auto: true fills unset ones from the layout.',
      params: {
        node,
        neighbors: z
          .record(z.string(), z.string())
          .optional()
          .describe("{left, right, top, bottom, next, previous}: scene paths"),
        auto: z.boolean().optional(),
        scene,
      },
      example: { node: "UI/Menu/Play", neighbors: { bottom: "UI/Menu/Quit" } },
      editor: "ui.focus",
      edits: true,
    },
    focus_list: {
      desc: "Focusable Controls under node with their neighbours and suggestions for unset ones.",
      params: { node: z.string().optional(), scene },
      editor: "ui.focus_list",
    },
    audit: {
      desc: "Lay the scene out at a window size (project stretch applied) and report off-screen Controls, partially overlapping siblings and buttons completely `covered` by a Control that takes the mouse.",
      params: {
        size: z.string().optional().describe("WIDTHxHEIGHT, default the project viewport size"),
        node: z.string().optional(),
        scene,
      },
      example: { size: "1920x3240" },
      editor: "ui.audit",
    },
  },
});
