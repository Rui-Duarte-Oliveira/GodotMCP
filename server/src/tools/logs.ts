import { z } from "zod";
import { versionAtLeast } from "../config.ts";
import { fail } from "../errors.ts";
import { listLogFiles, readLogFile, readRunLines } from "../game/output.ts";
import { syncEditorRuns } from "../game/launch.ts";
import { defineTool } from "./registry.ts";

const filters = {
  level: z.enum(["info", "warning", "error"]).optional().describe("Minimum level"),
  pattern: z.string().optional().describe("Regular expression lines must match"),
  since: z.number().optional().describe("Cursor from the previous call: return only newer lines"),
  limit: z.number().int().positive().optional().describe("Maximum entries per page (default 100)"),
};

export default defineTool({
  name: "godot_logs",
  toolset: "game",
  summary:
    "Game output: stdout/stderr, push_error/push_warning with script stack, user:// log files; filter, since-cursor.",
  actions: {
    read: {
      desc: "Output of a run (default the newest, also after exit). Repeats with different stacks stay separate. Limit counts distinct entries per page. Returns the last lines by default. Pass the cursor as since for new lines.",
      params: { run: z.string().optional(), ...filters },
      example: { level: "warning", since: 42 },
      run: async (a, ctx) => {
        if (!a.run && !ctx.runs.running().length) await syncEditorRuns(ctx);
        const run = a.run ? ctx.runs.get(a.run) : (ctx.runs.running().at(-1) ?? [...ctx.runs.all.values()].at(-1));
        if (!run) fail('No game has run in this session; start one with godot_run {action: "start"}.');
        const out = readRunLines(run, { ...a, limit: a.limit ?? 100 });
        const version = ctx.editor.info?.godot_version ?? "";
        if (run.kind === "editor" && run.lines.length === 0) {
          out.note =
            version && !versionAtLeast(version.replace(/[^\d.].*$/, ""), "4.5.0")
              ? 'Output of games started from the editor needs Godot 4.5+; start with mode: "process" to capture output.'
              : "No output from this game yet; the editor's Output panel (godot_editor output) and errors (godot_editor errors) show the editor's side.";
        }
        return { run: run.id, ...out };
      },
    },
    files: {
      desc: "Log files (.log/.txt) under user://, newest first.",
      params: { limit: z.number().optional() },
      run: async (a, ctx) => listLogFiles(ctx, a.limit ?? 50),
    },
    file: {
      desc: "Lines of a log file (e.g. user://logs/godot.log): the last ones, or after the byte cursor `since`.",
      params: { path: z.string(), ...filters },
      example: { path: "user://logs/godot.log", pattern: "ERROR" },
      run: async (a, ctx) => readLogFile(ctx, a.path, { ...a, limit: a.limit ?? 100 }),
    },
  },
});
