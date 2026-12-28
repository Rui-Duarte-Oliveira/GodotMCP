import { z } from "zod";
import { detectFramework, discover, selectedPaths, type Framework } from "../testing/discover.ts";
import { runTests } from "../testing/run.ts";
import { defineTool } from "./registry.ts";

const framework = z
  .enum(["gut", "gdunit", "builtin"])
  .optional()
  .describe("Default: detected (GUT, then GdUnit4, then the built-in runner)");

const path = z
  .union([z.string(), z.array(z.string()).min(1)])
  .optional()
  .describe("Test script or folder (res://), or a list of them");

export default defineTool({
  name: "godot_test",
  toolset: "debug",
  summary:
    "Discover and run tests by folder, file or name with GUT, GdUnit4 or the built-in runner. repeat finds flaky tests. verbose lists every test.",
  actions: {
    discover: {
      desc: "Test files of the detected framework with their number of tests. path or verbose adds the test names.",
      params: {
        path,
        framework,
        limit: z.number().int().min(1).optional().describe("Files listed (default 50)"),
        offset: z.number().int().min(0).optional(),
      },
      run: async ({ path, framework: wanted, limit, offset, verbose }, ctx) => {
        const fw = detectFramework(ctx.project.root, wanted as Framework | undefined);
        const files = discover(ctx.project.root, fw, selectedPaths(ctx.project, fw, path));
        const start = offset ?? 0;
        const page = files.slice(start, start + (limit ?? 50));
        return {
          framework: fw,
          tests: files.reduce((n, f) => n + f.tests.length, 0),
          files: page.map((f) => ({
            path: f.path,
            tests: f.tests.length,
            ...(path || verbose ? { names: f.tests } : {}),
          })),
          ...(start + page.length < files.length ? { next_offset: start + page.length } : {}),
        };
      },
    },
    run: {
      desc: "Run all tests, files or folders (`path`, one or a list) or one test (`name`) headless, with one start of Godot. warning and notes name listed paths where nothing ran. Failures include the message, file:line and printed output. Long string diffs mark [-expected only-] {+actual only+}. repeat lists passed_per_run and flaky tests. Each run uses temporary user data. verbose shows every test with ms.",
      params: {
        path,
        name: z.string().optional().describe("Test function name"),
        framework,
        timeout: z.number().int().min(5).max(3600).optional().describe("Seconds per run (default 300)"),
        repeat: z.number().int().min(1).max(20).optional().describe("Run the selection N times (1-20)"),
      },
      example: { path: ["res://tests/test_player.gd", "res://tests/ui"], name: "test_jump" },
      run: async ({ framework: wanted, path, ...args }, ctx) => {
        const fw = detectFramework(ctx.project.root, wanted as Framework | undefined);
        return runTests(ctx, fw, { ...args, paths: selectedPaths(ctx.project, fw, path) });
      },
    },
  },
});
