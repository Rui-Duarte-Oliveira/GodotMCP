import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { callScope, type Ctx } from "../context.ts";
import { fail } from "../errors.ts";
import { Win32Input } from "../game/win32.ts";
import { X11Input } from "../game/x11.ts";
import { defineTool } from "./registry.ts";

const run = z.string().optional().describe("Run id (default: the newest running game)");
const state = z.enum(["tap", "press", "release"]).optional().describe("tap (default) = press then release");
const pos = z.string().optional().describe('Viewport point "Vector2(x, y)" in design-resolution pixels');
const node = z.string().optional().describe("Node whose screen center is the point (instead of pos)");
const button = z.string().optional().describe("left (default), right or middle");
const label = z
  .string()
  .optional()
  .describe("Target the visible Control showing this text (Button, Label, …) instead of pos/node");
const recording = z
  .string()
  .regex(/^[\w.-]+$/)
  .optional()
  .describe('Recording name, default "input"');
const real = z
  .boolean()
  .optional()
  .describe(
    "Send real desktop input to the game window instead of in-engine events (XTest on Linux X11, SendInput on Windows)",
  );
const seconds = z
  .number()
  .positive()
  .max(600)
  .optional()
  .describe("Hold this long, then the game releases it; the call returns at once unless wait");
const wait = z
  .boolean()
  .optional()
  .describe("With seconds: return after the game released it (seconds up to 100), so the next call sees the result");

export type DesktopInput = X11Input | Win32Input;

/** The shared real desktop input of this server, created on first real input and cleaned up on shutdown. */
export function desktop(ctx: Ctx): DesktopInput {
  if (ctx.areas.desktop) return ctx.areas.desktop;
  const input = process.platform === "win32" ? new Win32Input() : new X11Input();
  ctx.areas.desktop = input;
  ctx.cleanups.push(async () => {
    await input.releaseOwned();
    input.close();
  });
  return input;
}

/** Runs where this server blocked real input. */
function blocked(ctx: Ctx): Set<string> {
  return (ctx.areas.blockedRuns ??= new Set());
}

/**
 * When the session ends (or the server stops), unblocks the games and releases what the agent
 * holds, so a developer is never left locked out of a game the agent forgot.
 */
function letGoAtEnd(ctx: Ctx): void {
  ctx.session.onEnd("input", async () => {
    const runs = blocked(ctx);
    for (const runId of runs) await ctx.runs.call(runId, "input.block", { on: false }, 3000).catch(() => undefined);
    runs.clear();
    await ctx.areas.desktop?.releaseOwned();
    for (const run of ctx.runs.running().filter((r) => r.ready))
      await ctx.runs.call(run.id, "input.release", {}, 3000).catch(() => undefined);
  });
}

function recordingPath(ctx: Ctx, name: string): string {
  return join(ctx.project.mcpDir, "out", `${name}.json`);
}

async function stopRecording(ctx: Ctx, runId: string | undefined): Promise<unknown> {
  const name = ctx.areas.recordingName ?? "input";
  const got = (await ctx.runs.call(runId, "input.record", { op: "stop" })) as { events: unknown[]; seconds: number };
  delete ctx.areas.recordingName;
  const file = recordingPath(ctx, name);
  mkdirSync(join(ctx.project.mcpDir, "out"), { recursive: true });
  writeFileSync(file, JSON.stringify({ seconds: got.seconds, events: got.events }));
  return { saved: file, events: got.events.length, seconds: got.seconds };
}

interface Located {
  pid: number;
  x?: number;
  y?: number;
}

/** "320, 180" or "(320, 180)" means Vector2(320, 180); anything else is a literal or a node path. */
function asVector(text: string): string {
  const m = /^\(?\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\)?$/.exec(text);
  return m ? `Vector2(${m[1]}, ${m[2]})` : text;
}

async function locate(
  ctx: Ctx,
  args: Record<string, unknown>,
  key: "pos" | "to" = "pos",
  byText = true,
): Promise<Located> {
  const params: Record<string, unknown> = {};
  if (args[key] !== undefined) params.pos = asVector(String(args[key]));
  else if (key === "pos" && args.node !== undefined) params.node = args.node;
  else if (key === "pos" && byText && args.text !== undefined) params.text = args.text;
  return (await ctx.runs.call(args.run as string | undefined, "input.locate", params)) as Located;
}

async function realPoint(
  ctx: Ctx,
  args: Record<string, unknown>,
  key: "pos" | "to" = "pos",
  byText = true,
): Promise<[number, [number, number]]> {
  const at = await locate(ctx, args, key, byText);
  if (at.x === undefined || at.y === undefined)
    fail(
      key === "to"
        ? "Pass to as a Vector2 or a node path."
        : `Pass pos, node${byText ? " or text" : ""} to say where the input goes.`,
    );
  return [at.pid, [at.x, at.y]];
}

/** Forwards to the runtime helper, or performs the action with real desktop input when `real` is set. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- args are the action's zod-validated params
type Args = Record<string, any>;

function game(method: string, realRun?: (args: Args, ctx: Ctx) => Promise<unknown>) {
  return async (args: Args, ctx: Ctx) => {
    letGoAtEnd(ctx);
    const { run: runId, real: _real, verbose: _v, wait: waitForRelease, ...params } = args;
    if (waitForRelease && !params.seconds) fail("wait goes with seconds; add seconds to hold it that long.");
    if (waitForRelease && params.seconds > 100) {
      fail("wait keeps the call open for the whole hold; use seconds up to 100, or leave wait out.");
    }
    if (args.real && realRun) {
      const target = ctx.runs.get(runId);
      if (blocked(ctx).has(target.id))
        fail("Real input is blocked for this game; omit real or call godot_input block with on: false.");
      if (target.background) fail("A background run cannot take desktop input; omit real: true.");
      return { ...((await realRun(args, ctx)) as object), real: true };
    }
    if (waitForRelease) return ctx.runs.holdInput(runId, params, params.seconds, callScope.getStore()?.signal);
    return ctx.runs.call(runId, method, params);
  };
}

export default defineTool({
  name: "godot_input",
  toolset: "game",
  summary:
    "Game input: actions, keys, mouse, touch, wheel, Unicode text, click by text, record/replay; real: desktop input.",
  actions: {
    mouse: {
      desc: "Move, click (tap), double-click, press or release a mouse button at pos, on a node's center or on the Control showing `text`.",
      params: {
        run,
        pos,
        node,
        button,
        text: label,
        state: z
          .enum(["tap", "press", "release", "move", "double"])
          .optional()
          .describe("tap (default) = click; double = double-click"),
        real,
      },
      example: { text: "Play" },
      run: game("input.mouse", async (args, ctx) => {
        const [pid, at] = await realPoint(ctx, args);
        const double = args.state === "double";
        await desktop(ctx).mouse(pid, at, args.button ?? "left", double ? "tap" : (args.state ?? "tap"), double);
        return args.state === "move" ? { moved: at } : { clicked: at, button: args.button ?? "left" };
      }),
    },
    action: {
      desc: "Press, release or tap an InputMap action. pressed shows the final state (false after a tap). seconds holds it that long, then the game releases it even if the server goes away. Session end releases held actions.",
      params: {
        run,
        name: z.string().describe("InputMap action, e.g. play"),
        state,
        strength: z.number().optional().describe("0..1, default 1"),
        seconds,
        wait,
      },
      example: { name: "move_forward", seconds: 2.5, wait: true },
      run: game("input.action"),
    },
    key: {
      desc: "Press, release or tap a key or combo by Godot key name; seconds holds it that long with in-engine input only (omit real).",
      params: { run, key: z.string().describe('"Space", "Enter", "A", "F5", "Ctrl+S"'), state, seconds, wait, real },
      example: { key: "Ctrl+S" },
      run: game("input.key", async (args, ctx) => {
        if (args.seconds) fail("seconds works with in-engine input; omit real: true to hold a key.");
        const at = await locate(ctx, { run: args.run });
        await desktop(ctx).key(at.pid, args.key, args.state ?? "tap");
        return { key: args.key, state: args.state ?? "tap" };
      }),
    },
    drag: {
      desc: "Drag with a mouse button held from pos/node to `to` (a Vector2 or a node path).",
      params: {
        run,
        pos,
        node,
        text: label,
        to: z.string().describe('"Vector2(x, y)" or a node path'),
        button,
        steps: z.number().optional().describe("Motion steps, default 10"),
        real,
      },
      example: { pos: "Vector2(100, 100)", to: "Vector2(300, 100)" },
      run: game("input.drag", async (args, ctx) => {
        const [pid, from] = await realPoint(ctx, args);
        const [, to] = await realPoint(ctx, args, "to");
        await desktop(ctx).drag(pid, from, to, args.button ?? "left", args.steps ?? 10);
        return { dragged: [from, to] };
      }),
    },
    touch: {
      desc: "Touch tap/press/release at pos, node or text; drag when `to` is given; several fingers at once with fingers: [[pos, to?], …].",
      params: {
        run,
        pos,
        node,
        text: label,
        to: z.string().optional().describe("Drag end point"),
        fingers: z
          .array(z.array(z.string()))
          .optional()
          .describe('Multi-touch: [["Vector2(…)", "Vector2(…)" (optional drag end)], …]'),
        state,
        steps: z.number().optional(),
      },
      example: {
        fingers: [
          ["Vector2(100, 200)", "Vector2(50, 200)"],
          ["Vector2(200, 200)", "Vector2(250, 200)"],
        ],
      },
      run: game("input.touch"),
    },
    wheel: {
      desc: "Scroll the mouse wheel at a point by dy notches (> 0 down, < 0 up).",
      params: { run, pos, node, text: label, dy: z.number(), real },
      example: { pos: "Vector2(320, 180)", dy: 3 },
      run: game("input.wheel", async (args, ctx) => {
        const [pid, at] = await realPoint(ctx, args);
        await desktop(ctx).wheel(pid, at, 0, args.dy);
        return { scrolled: args.dy };
      }),
    },
    text: {
      desc: "Type text (any Unicode) into the focused control, or into `node` after focusing it.",
      params: {
        run,
        text: z.string().describe("Text to type (for text); the shown text to target (other actions)"),
        node,
        real,
      },
      example: { node: "UI/Name", text: "Olá 世界" },
      run: game("input.text", async (args, ctx) => {
        if (args.node) {
          const [pid, at] = await realPoint(ctx, args, "pos", false);
          await desktop(ctx).mouse(pid, at, "left", "tap");
        }
        const located = await locate(ctx, { run: args.run });
        await desktop(ctx).text(located.pid, args.text, () => ctx.runs.call(args.run, "input.settle", {}, 10000));
        return { typed: [...args.text].length };
      }),
    },
    find: {
      desc: "List on-screen Controls, including icon-only and disabled buttons. Optionally filter by shown text.",
      params: {
        run,
        text: z.string().min(1).optional(),
        offset: z.number().int().nonnegative().optional(),
        limit: z.number().int().min(1).max(100).optional(),
      },
      example: { text: "Play" },
      run: ({ run, ...args }, ctx) => ctx.runs.call(run, "input.find", args),
    },
    record: {
      desc: "Record the input the game window receives (real or injected) for `seconds`, or until stop; saved as .godot/mcp/out/<name>.json.",
      params: {
        run,
        name: recording,
        seconds: z.number().optional().describe("Record this long and save; omit to record until stop"),
      },
      example: { name: "spin", seconds: 5 },
      run: async (args, ctx) => {
        await ctx.runs.call(args.run, "input.record", { op: "start" });
        ctx.areas.recordingName = args.name ?? "input";
        if (!args.seconds) return { recording: args.name ?? "input" };
        await sleep(args.seconds * 1000);
        return stopRecording(ctx, args.run);
      },
    },
    stop: {
      desc: "Stop a recording started without seconds and save it.",
      params: { run },
      run: (args, ctx) => stopRecording(ctx, args.run),
    },
    replay: {
      desc: "Replay a saved recording with its original timing; anything it leaves pressed is released at the end.",
      params: { run, name: recording },
      example: { name: "spin" },
      run: async (args, ctx) => {
        const file = recordingPath(ctx, args.name ?? "input");
        if (!existsSync(file))
          fail(
            `No recording ${file}; record one with godot_input {action: "record", name: "${args.name ?? "input"}"}.`,
          );
        const saved = JSON.parse(readFileSync(file, "utf8")) as { seconds: number; events: unknown[] };
        letGoAtEnd(ctx);
        return ctx.runs.call(args.run, "input.replay", { events: saved.events }, saved.seconds * 1000 + 30000);
      },
    },
    block: {
      desc: "Keep all desktop input (including real: true) out of the game (on: true, default): out of its nodes, and released at once in polled Input (is_action_pressed, is_key_pressed). A blocked press still counts for is_action_just_pressed/just_released for one frame, and the pointer position follows the real mouse. on: false lets it in again; so does the session's end. Captures note real input that got through.",
      params: { run, on: z.boolean().optional() },
      run: async (args, ctx) => {
        const runId = ctx.runs.get(args.run).id;
        letGoAtEnd(ctx);
        const result = await ctx.runs.call(runId, "input.block", { on: args.on ?? true });
        blocked(ctx).add(runId);
        if (args.on === false) blocked(ctx).delete(runId);
        return result;
      },
    },
    release: {
      desc: "Release everything this server is holding: pressed actions, keys, buttons, touches and real keys/buttons.",
      params: { run },
      run: async (args, ctx) => {
        const out: Record<string, unknown> = {};
        const input = ctx.areas.desktop;
        if (input) out.real_released = await input.releaseOwned();
        // Releasing is safe for any run, so it never refuses on a failed start or picks just one.
        if (args.run) Object.assign(out, await ctx.runs.call(args.run, "input.release", {}));
        else
          for (const run of ctx.runs.running().filter((r) => r.ready))
            Object.assign(out, await ctx.runs.call(run.id, "input.release", {}));
        return out;
      },
    },
  },
});
