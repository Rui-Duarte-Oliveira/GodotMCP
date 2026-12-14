import { z } from "zod";
import {
  attach,
  clearBreakpoints,
  cont,
  evaluate,
  launch,
  listBreakpoints,
  pause,
  setBreakpoint,
  stack,
  step,
  stop,
  vars,
  wait,
} from "../dap/debugger.ts";
import { defineTool } from "./registry.ts";

const timeout = z.number().min(0.1).optional().describe("seconds to wait (default 30)");
const ms = (t?: number) => Math.round((t ?? 30) * 1000);

export default defineTool({
  name: "godot_debug",
  toolset: "debug",
  summary:
    "Debugger (DAP, needs the editor): breakpoints, wait for a break or script error with stack + locals, eval, step.",
  actions: {
    launch: {
      desc: "Run the main scene (or scene) from the editor under the debugger; breakpoints set before apply.",
      params: { scene: z.string().optional().describe('res:// scene, "main" (default) or "current"') },
      run: async ({ scene }: { scene?: string }, ctx) => launch(ctx, scene),
    },
    attach: {
      desc: "Debug the game already started from the editor.",
      params: {},
      run: async (_a, ctx) => attach(ctx),
    },
    set_break: {
      desc: "Set a breakpoint at path:line, optionally only when condition (GDScript expression) is true. Before attach, active is false and the breakpoint is queued.",
      params: { path: z.string(), line: z.number().min(1), condition: z.string().optional() },
      example: { path: "res://main.gd", line: 14, condition: "frame_count > 3" },
      run: async (a: { path: string; line: number; condition?: string }, ctx) =>
        setBreakpoint(ctx, a.path, a.line, a.condition),
    },
    clear_break: {
      desc: "Remove the breakpoint at path:line, all in path, or all.",
      params: { path: z.string().optional(), line: z.number().min(1).optional() },
      run: async (a: { path?: string; line?: number }, ctx) => clearBreakpoints(ctx, a.path, a.line),
    },
    breakpoints: {
      desc: "List breakpoints.",
      params: {},
      run: async (_a, ctx) => listBreakpoints(ctx),
    },
    wait: {
      desc: "Wait for the next breakpoint, script error or pause: {reason, error, file, line, stack, locals}.",
      params: { timeout },
      run: async ({ timeout: t }: { timeout?: number }, ctx) => wait(ctx, ms(t)),
    },
    stack: {
      desc: "Call stack of the stopped game.",
      params: { limit: z.number().min(1).optional() },
      run: async ({ limit }: { limit?: number }, ctx) => stack(ctx, limit),
    },
    variables: {
      desc: "Variables of a frame's scope (default frame 0 locals), or expand a ref from an earlier result.",
      params: {
        frame: z.number().min(0).optional(),
        scope: z.enum(["locals", "members", "globals"]).optional(),
        ref: z.number().min(1).optional(),
      },
      run: async (a: { frame?: number; scope?: string; ref?: number }, ctx) => vars(ctx, a),
    },
    eval: {
      desc: "Evaluate a GDScript expression in a frame of the stopped game.",
      params: { text: z.string().describe("expression"), frame: z.number().min(0).optional() },
      example: { text: "frame_count * 2" },
      run: async ({ text, frame }: { text: string; frame?: number }, ctx) => evaluate(ctx, text, frame),
    },
    step: {
      desc: "Step over (default), in or out, then describe the new stop.",
      params: { mode: z.enum(["over", "in", "out"]).optional(), timeout },
      run: async ({ mode, timeout: t }: { mode?: "over" | "in" | "out"; timeout?: number }, ctx) =>
        step(ctx, mode ?? "over", ms(t)),
    },
    pause: {
      desc: "Pause the running game and describe where it stopped.",
      params: { timeout },
      run: async ({ timeout: t }: { timeout?: number }, ctx) => pause(ctx, ms(t)),
    },
    continue: {
      desc: "Resume the stopped game.",
      params: {},
      run: async (_a, ctx) => cont(ctx),
    },
    stop: {
      desc: "End debugging and stop the game, or detach:true to leave it running.",
      params: { detach: z.boolean().optional() },
      run: async ({ detach }: { detach?: boolean }, ctx) => stop(ctx, detach ?? false),
    },
  },
});
