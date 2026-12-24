import { z } from "zod";
import { detectFramework, discover, type Framework } from "../testing/discover.ts";
import { runTests } from "../testing/run.ts";
import { defineTool } from "./registry.ts";

const framework = z
  .enum(["gut", "gdunit", "builtin"])
  .optional()
  .describe("Default: detected (GUT, then GdUnit4, then the built-in runner)");

export default defineTool({
  name: "godot_test",
  toolset: "debug",
  summary:
    "Discover and run tests by folder, file or name with GUT, GdUnit4 or the built-in runner. repeat finds flaky tests. verbose lists every test.",
  actions: {
    discover: {
      desc: "Test files and test functions of the detected framework.",
      params: { framework, limit: z.number().int().min(1).optional(), offset: z.number().int().min(0).optional() },
      run: async ({ framework: wanted, limit, offset }, ctx) => {
        const fw = detectFramework(ctx.project.root, wanted as Framework | undefined);
        const files = discover(ctx.project.root, fw);
        const start = offset ?? 0;
        const page = files.slice(start, start + (limit ?? 50));
        return {
          framework: fw,
          tests: files.reduce((n, f) => n + f.tests.length, 0),
          files: page,
          ...(start + page.length < files.length ? { next_offset: start + page.length } : {}),
        };
      },
    },
    run: {
      desc: "Run all tests, a file or folder (`path`) or one test (`name`) headless. Failures include the message, file:line and printed output. Long string diffs mark [-expected only-] {+actual only+}. repeat lists passed_per_run and flaky tests. Each run uses temporary user data. verbose shows every test with ms.",
      params: {
        path: z.string().optional().describe("Test script or folder (res://)"),
        name: z.string().optional().describe("Test function name"),
        framework,
        timeout: z.number().int().min(5).max(3600).optional().describe("Seconds per run (default 300)"),
        repeat: z.number().int().min(1).max(20).optional().describe("Run the selection N times (1-20)"),
      },
      example: { path: "res://tests/test_player.gd", name: "test_jump" },
      run: async ({ framework: wanted, ...args }, ctx) =>
        runTests(ctx, detectFramework(ctx.project.root, wanted as Framework | undefined), args),
    },
  },
});
