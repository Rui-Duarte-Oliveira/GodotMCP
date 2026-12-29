import { z } from "zod";
import { startRun, stopRun, syncEditorRuns, waitRun } from "../game/launch.ts";
import { ending } from "../game/runs.ts";
import { inProject } from "./queue.ts";
import { defineTool } from "./registry.ts";

export default defineTool({
  name: "godot_run",
  toolset: "game",
  summary: "Run a game, exported build or standalone script. A script returns its exit code and output.",
  actions: {
    start: {
      desc: "Start the main scene or `scene` and wait for McpRuntime. ready means connected. Check startup_errors and first_error for problems already logged. Defaults to an open editor unless process options are set. An embedded game uses the Game view size. Choose process mode to resize it. After a failed start, specify a run ID until a start succeeds. Use until_exit for command-line scenes.",
      params: {
        scene: z.string().optional(),
        script: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Project .gd file extending SceneTree or MainLoop. Uses --script in a separate process, headless by default, and waits for exit. No McpRuntime needed. Requires allow_exec.",
          ),
        mode: z.enum(["editor", "process"]).optional(),
        args: z
          .array(z.string())
          .optional()
          .describe(
            "Extra game arguments (after --), added to run_args from godot-mcp.json. Engine options such as --resolution have no effect here",
          ),
        build: z
          .string()
          .optional()
          .describe(
            "Exported binary (.exe on Windows, .app on macOS) or .pck to run instead of the project (process mode)",
          ),
        background: z
          .boolean()
          .optional()
          .describe(
            "Rendered, muted process run offscreen with no focus. Uses a temporary feature-specific override.cfg during launch. Use synthetic input.",
          ),
        headless: z.boolean().optional().describe("Process run without a window"),
        env: z
          .record(z.string(), z.string())
          .optional()
          .describe("Environment variables of a process run; never logged or listed"),
        until_exit: z
          .boolean()
          .optional()
          .describe(
            "Process run: wait until it exits and return exit_code, seconds, output (up to 100 lines including early errors, repeats folded), lines",
          ),
        timeout: z
          .number()
          .optional()
          .describe("Seconds to wait for the game to be ready (default 60), or to exit with until_exit (default 300)"),
        replace: z.boolean().optional().describe("Stop the running game(s) first"),
      },
      example: {
        mode: "process",
        headless: true,
        scene: "res://host/headless_runner.tscn",
        args: ["--ticks=300"],
        until_exit: true,
      },
      run: async ({ until_exit, ...a }, ctx) => {
        const timeoutMs = (a.timeout ?? (until_exit || a.script ? 300 : 60)) * 1000;
        const start = () => startRun(ctx, { ...a, untilExit: until_exit, timeoutMs });
        return a.script ? inProject(start) : start();
      },
    },
    stop: {
      desc: "Stop a run (default the newest) or all runs; waits until the game is gone.",
      params: { run: z.string().optional(), all: z.boolean().optional() },
      run: async (a, ctx) => {
        await syncEditorRuns(ctx);
        ctx.runs.lastStartError = undefined;
        if (a.all) {
          const stopped = [];
          for (const run of ctx.runs.running()) stopped.push((await stopRun(ctx, run)).run);
          return { stopped };
        }
        return stopRun(ctx, ctx.runs.get(a.run));
      },
    },
    list: {
      desc: "Runs of this session (running and exited), including games started from the editor with F5.",
      params: {},
      run: async (_a, ctx) => {
        await syncEditorRuns(ctx);
        ctx.runs.lastStartError = undefined;
        return {
          runs: [...ctx.runs.all.values()].map((r) => ({
            run: r.id,
            mode: r.kind,
            ...(r.target ? { target: r.target } : {}),
            ...(r.child?.pid ? { pid: r.child.pid } : {}),
            state: r.exitCode !== undefined ? ending(r) : r.ready ? "ready" : "starting",
          })),
        };
      },
    },
    wait: {
      desc: 'Wait until a run is ready, has exited (returns exit_code and its last output lines), printed a line matching `pattern`, or `condition` is true. condition: an Expression on the current scene (get_node("World/Weather").sync >= 0.999; autoloads by name); GDScript syntax (casts, ^"…") also works there with scene/tree/root. Clients usually give up on a call after ~120 s; wait at most ~100 s and repeat.',
      params: {
        run: z.string().optional(),
        for: z
          .enum(["ready", "exit", "log", "condition"])
          .optional()
          .describe("Default: log with pattern, condition with condition, else exit"),
        pattern: z.string().optional(),
        condition: z.string().optional(),
        since: z.number().optional().describe("Only match log lines after this godot_logs cursor"),
        timeout: z.number().optional().describe("Seconds (default 30)"),
      },
      example: { for: "condition", condition: "GameState.score >= 10", timeout: 20 },
      run: async (a, ctx) =>
        waitRun(ctx, ctx.runs.get(a.run), {
          ...a,
          for: a.for ?? (a.pattern ? "log" : a.condition ? "condition" : "exit"),
          timeoutMs: (a.timeout ?? 30) * 1000,
        }),
    },
  },
});
