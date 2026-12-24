import { z } from "zod";
import * as s from "../project/settings.ts";
import { switchProject } from "./queue.ts";
import { defineTool } from "./registry.ts";

const value = z.unknown().describe("JSON value or GDScript literal text; null erases");

export default defineTool({
  name: "godot_project",
  toolset: "core",
  summary:
    "Project config: open/create, info, settings, input actions, autoloads, plugins, export presets, feature tags.",
  actions: {
    open: {
      desc: "Switch to another project folder.",
      params: { path: z.string().describe("folder with project.godot") },
      // Work still running would go on in the new project, so both switches wait for it.
      long: true,
      run: async ({ path }, ctx) => switchProject(() => s.openProject(ctx, path)),
    },
    create: {
      desc: "Create a new project folder with the addon installed, and switch to it.",
      params: {
        path: z.string().describe("new or empty folder"),
        name: z.string().optional(),
        renderer: z.string().optional().describe("forward_plus | mobile | gl_compatibility"),
        main_scene: z.string().optional().describe("root node type of res://main.tscn, e.g. Node2D"),
      },
      example: { path: "/home/me/games/new_game", renderer: "gl_compatibility", main_scene: "Node2D" },
      long: true,
      run: async (a, ctx) => switchProject(() => s.createProject(ctx, a.path, a.name, a.renderer, a.main_scene)),
    },
    info: {
      desc: "Name, main scene, engine version, renderer, autoloads, plugins, counts.",
      params: {},
      run: async (_a, ctx) => s.info(ctx),
    },
    get: {
      desc: "One setting's value (live from the editor when it runs, including defaults).",
      params: { key: z.string().describe('e.g. "display/window/size/viewport_width"') },
      run: async ({ key }, ctx) => s.getSetting(ctx, key),
    },
    set: {
      desc: "Set (or with value null erase) a setting.",
      params: { key: z.string(), value },
      example: { key: "display/window/size/viewport_width", value: 1920 },
      edits: true,
      run: async ({ key, value: v }, ctx) => s.setSetting(ctx, key, v ?? null),
    },
    settings: {
      desc: "Settings stored in project.godot, optionally under a section or prefix.",
      params: { section: z.string().optional().describe('e.g. "display" or "rendering/renderer"') },
      run: async (a, ctx) => s.listSettings(ctx, a.section, 200, 0),
    },
    inputs: {
      desc: "Input actions with their events as text, or one action with name.",
      params: { name: z.string().optional() },
      run: async ({ name }, ctx) => s.listInputs(ctx, name),
    },
    input_add: {
      desc: 'Create an action or add events. "Key H" uses the physical key position, "Key H (logical)" the letter. Also accepts "Key Space", "Key Ctrl+S", "Joy Button 0", "Joy Axis 1-", "Mouse Left".',
      params: { name: z.string(), events: z.array(z.string()).optional(), deadzone: z.number().optional() },
      example: { name: "bet_1", events: ["Key F1", "Joy Button 0"] },
      edits: true,
      run: async (a, ctx) => s.addInput(ctx, a.name, a.events ?? [], a.deadzone),
    },
    input_remove: {
      desc: "Remove an action, or only the given events from it.",
      params: { name: z.string(), events: z.array(z.string()).optional() },
      edits: true,
      run: async (a, ctx) => s.removeInput(ctx, a.name, a.events),
    },
    autoloads: {
      desc: "Autoloads in order: name → path.",
      params: {},
      run: async (_a, ctx) => s.listAutoloads(ctx),
    },
    autoload_add: {
      desc: "Add or update an autoload (singleton: false registers it without a global name).",
      params: { name: z.string(), path: z.string(), singleton: z.boolean().optional() },
      example: { name: "GameState", path: "res://autoload/game_state.gd" },
      edits: true,
      run: async (a, ctx) => s.addAutoload(ctx, a.name, a.path, a.singleton ?? true),
    },
    autoload_remove: {
      desc: "Remove an autoload.",
      params: { name: z.string() },
      edits: true,
      run: async ({ name }, ctx) => s.removeAutoload(ctx, name),
    },
    plugins: {
      desc: "Editor plugins under res://addons and whether each is enabled.",
      params: {},
      run: async (_a, ctx) => s.listPlugins(ctx),
    },
    plugin: {
      desc: "Enable or disable an editor plugin by folder name.",
      params: { name: z.string().describe("addons folder name or plugin.cfg path"), enabled: z.boolean() },
      edits: true,
      run: async (a, ctx) => s.setPlugin(ctx, a.name, a.enabled),
    },
    install_addon: {
      desc: "Enable the godot_mcp editor plugin and its McpRuntime autoload (games need it) in project.godot, copying the addon if its folder is missing; nothing else changes.",
      edits: true,
      params: {},
      run: async (_a, ctx) => s.installAddonKeys(ctx),
    },
    presets: {
      desc: "Export presets from export_presets.cfg.",
      params: {},
      run: async (_a, ctx) => ({ presets: s.listPresets(ctx) }),
    },
    preset_edit: {
      desc: "Set a preset key or option (export_path, custom_features, binary_format/embed_pck…); platform creates a new preset.",
      params: {
        preset: z.string(),
        key: z.string().optional(),
        value: value.optional(),
        platform: z.string().optional(),
      },
      example: { preset: "Linux", key: "export_path", value: "build/game.x86_64" },
      edits: true,
      run: async (a, ctx) => s.editPreset(ctx, a.preset, a.key, a.value ?? null, a.platform),
    },
    features: {
      desc: "Feature tags: project features, setting overrides (.mobile, .web…) and preset custom features.",
      params: {},
      run: async (_a, ctx) => s.features(ctx),
    },
  },
});
