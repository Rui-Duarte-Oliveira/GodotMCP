import { z } from "zod";
import type { Ctx } from "../context.ts";
import { fail } from "../errors.ts";
import { syncEditorRuns } from "../game/launch.ts";
import { defineTool } from "./registry.ts";

const run = z.string().optional();
const node = z
  .string()
  .optional()
  .describe("Node path relative to the current scene, or absolute (/root/GameState); default the scene root");

/** Forwards to the runtime helper of the run; the run id itself is not passed on. */
async function game(ctx: Ctx, method: string, args: Record<string, unknown>, timeoutMs = 60000): Promise<unknown> {
  const { run: id, verbose: _v, timeout: _t, ...params } = args;
  if (!id && !ctx.runs.running().length) await syncEditorRuns(ctx);
  return ctx.runs.call(id as string | undefined, method, params, timeoutMs);
}

const seconds = (a: { timeout?: number }, fallback: number) => (a.timeout ?? fallback) * 1000;

/** A name filter as a regular expression; globs like "*Button" are accepted too, since agents often write them. */
function nameRegex(pattern: string): string {
  try {
    new RegExp(pattern);
    return pattern;
  } catch {
    if (!/[*?]/.test(pattern))
      fail(
        `pattern ${JSON.stringify(pattern)} is not a valid regular expression; pass e.g. "Gallery" or "^Enemy\\d$".`,
      );
    return `^${pattern
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replaceAll("*", ".*")
      .replaceAll("?", ".")}$`;
  }
}

export default defineTool({
  name: "godot_game",
  toolset: "game",
  summary: "Inspect and drive the running game.",
  actions: {
    visibility: {
      desc: "Check a live 2D or 3D node for hidden parents, transparency, clipping, viewport layers and camera culling. Does not detect occlusion by other objects.",
      params: { run, node },
      run: (a, ctx) => game(ctx, "game.visibility", a),
    },
    tree: {
      desc: 'Live nodes as "path (Class)", depth-first and paged; filter by type, group or name pattern (a filter searches the whole tree unless depth is given; default depth 4).',
      params: {
        run,
        node,
        depth: z.number().optional(),
        type: z.string().optional(),
        group: z.string().optional(),
        pattern: z.string().optional().describe('Regex or glob on node names, e.g. "Enemy\\d" or "*Button"'),
        limit: z.number().optional(),
        offset: z.number().optional(),
      },
      example: { node: ".", depth: 2 },
      run: (a, ctx) => game(ctx, "game.tree", a.pattern ? { ...a, pattern: nameRegex(a.pattern) } : a),
    },
    get: {
      desc: 'A property value ("position", "position:x"), or without property the node\'s non-default properties.',
      params: { run, node, property: z.string().optional() },
      run: (a, ctx) => game(ctx, "game.get", a),
    },
    set: {
      desc: "Set a property in the running game; value as a GDScript literal or JSON.",
      params: { run, node, property: z.string(), value: z.unknown() },
      example: { node: "Player", property: "position", value: "Vector2(100, 50)" },
      run: (a, ctx) => game(ctx, "game.set", a),
    },
    call: {
      desc: "Call a method and return its result (awaits coroutines).",
      params: { run, node, method: z.string(), args: z.array(z.unknown()).optional() },
      example: { node: ".", method: "spin" },
      run: (a, ctx) => game(ctx, "game.call", a),
    },
    emit: {
      desc: "Emit a signal on a node.",
      params: { run, node, signal: z.string(), args: z.array(z.unknown()).optional() },
      run: (a, ctx) => game(ctx, "game.emit", a),
    },
    pause: {
      desc: "Pause (paused: true, default) or resume (false) the scene tree and/or set Engine.time_scale.",
      params: { run, paused: z.boolean().optional(), time_scale: z.number().optional() },
      run: (a, ctx) =>
        game(ctx, "game.pause", a.time_scale === undefined && a.paused === undefined ? { ...a, paused: true } : a),
    },
    step: {
      desc: "Advance N frames (default 1) and leave the tree paused.",
      params: { run, frames: z.number().optional() },
      run: (a, ctx) => game(ctx, "game.step", a),
    },
    watch: {
      desc: "Sample a property or expression every frame for N frames (default 60): first/last/min/max and the changes.",
      params: {
        run,
        node,
        property: z.string().optional(),
        expression: z.string().optional(),
        frames: z.number().optional(),
      },
      example: { node: "Player", property: "position:y", frames: 120 },
      run: (a, ctx) => game(ctx, "game.watch", a, 120000),
    },
    wait: {
      desc: 'Wait for a node\'s signal (returns its args) or until condition is true (the same evaluator as godot_scenario: scene, tree, root and autoloads by name, scene methods like get_node() bare; casts and ^"…" work); or, with seconds alone, that many real seconds, also while paused ({waited, frames}). Keep timeout under ~100 s (clients stop waiting at ~120 s).',
      params: {
        run,
        node,
        signal: z.string().optional(),
        condition: z.string().optional(),
        timeout: z.number().optional().describe("Seconds (default 10)"),
        seconds: z.number().optional().describe("Without signal or condition: real seconds to wait, at most 100"),
      },
      example: { node: ".", signal: "spun", timeout: 5 },
      run: (a, ctx) => {
        if (a.seconds === undefined)
          return game(ctx, "game.wait", { ...a, timeout_ms: seconds(a, 10) }, seconds(a, 10) + 5000);
        if (a.signal || a.condition) fail("Pass seconds alone, or signal or condition with timeout.");
        return game(ctx, "game.wait_seconds", { run: a.run, seconds: a.seconds }, a.seconds * 1000 + 5000);
      },
    },
    signals: {
      desc: "Record signals emitted by node (comma-separated paths; descendants up to depth) over frames or timeout seconds: [{t, node, signal, args}].",
      params: {
        run,
        node,
        depth: z.number().optional().describe("Also watch descendants this many levels down (default 0)"),
        signal: z.string().optional().describe("Only these signal names (comma-separated)"),
        frames: z.number().optional().describe("Frames to record (default 60)"),
        timeout: z.number().optional().describe("Seconds to record instead of frames"),
        limit: z.number().optional().describe("Most emissions to keep (default 100)"),
      },
      example: { node: ".", depth: 3, timeout: 2 },
      run: (a, ctx) =>
        game(
          ctx,
          "game.signals",
          { ...a, ...(a.timeout !== undefined ? { seconds: a.timeout } : {}) },
          a.timeout !== undefined ? seconds(a, 0) + 15000 : 15000 + (a.frames ?? 60) * 100,
        ),
    },
    near: {
      desc: "Nodes nearest to point or node (global position; 2D: Node2D/Control centers, 3D: Node3D), sorted by distance.",
      params: {
        run,
        node,
        point: z.string().optional().describe('Vector2/Vector3 literal, e.g. "Vector2(320, 180)"; instead of node'),
        type: z.string().optional().describe("Class, script class or group"),
        radius: z.number().optional(),
        limit: z.number().optional().describe("Default 10"),
      },
      example: { point: "Vector2(320, 180)", type: "actors", radius: 200 },
      run: (a, ctx) => game(ctx, "game.near", a),
    },
    reload: {
      desc: "Hot-reload changed scripts, shaders and resources since startup or the last reload, or the given paths. Existing instances keep their property values even when exported defaults change. Scenes apply to new instances.",
      params: { run, paths: z.array(z.string()).optional() },
      example: { paths: ["res://world/weather.gd", "res://world/fog.gdshader"] },
      run: (a, ctx) => game(ctx, "game.reload", a, 120000),
    },
    locale: {
      desc: "Switch the game's locale (TranslationServer.set_locale), or read it without locale.",
      params: { run, locale: z.string().optional() },
      run: (a, ctx) => game(ctx, "game.locale", a),
    },
  },
});
