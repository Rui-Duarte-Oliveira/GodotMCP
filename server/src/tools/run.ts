import { z } from "zod";
import { startRun, stopRun, syncEditorRuns, waitRun } from "../game/launch.ts";
import { defineTool } from "./registry.ts";

export default defineTool({
  name: "godot_run",
  toolset: "game",
  summary:
    "Run the game from the editor or as a process (args, exported builds, many instances): start, stop, list, wait.",
  actions: {
    start: {
      desc: "Start the main scene or `scene`; mode editor (play in the open editor) or process (default: editor if one is open). Returns once the runtime helper answers; fails at once without the McpRuntime autoload. embedded: true when the editor's Game view holds the window (it sets the size; mode process gives a resizable window). If it fails, game calls without run refuse until a start succeeds.",
      params: {
        scene: z.string().optional(),
        mode: z.enum(["editor", "process"]).optional(),
        args: z
          .array(z.string())
          .optional()
          .describe("Extra game arguments (after --), added to run_args from godot-mcp.json"),
        build: z
          .string()
          .optional()
          .describe("Exported Linux binary or .pck to run instead of the project (process mode)"),
        headless: z.boolean().optional().describe("Process run without a window"),
        timeout: z.number().optional().describe("Seconds to wait for the game to be ready (default 60)"),
        replace: z.boolean().optional().describe("Stop the running game(s) first"),
      },
      example: { mode: "process", args: ["--server=http://localhost:8080"] },
      run: async (a, ctx) => startRun(ctx, { ...a, timeoutMs: (a.timeout ?? 60) * 1000 }),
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
            state: r.exitCode !== undefined ? `exited (${r.exitCode ?? "stopped"})` : r.ready ? "ready" : "starting",
          })),
        };
      },
    },
    wait: {
      desc: 'Wait until a run is ready, has exited (returns its last output lines), printed a line matching `pattern`, or `condition` is true. condition: an Expression on the current scene (get_node("World/Weather").sync >= 0.999; autoloads by name); GDScript syntax (casts, ^"…") also works there with scene/tree/root. Clients usually give up on a call after ~120 s; wait at most ~100 s and repeat.',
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
