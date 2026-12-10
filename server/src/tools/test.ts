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
  summary: "Tests (GUT, GdUnit4 or built-in runner): discover, run all/file/test, structured results.",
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
      desc: "Run all tests, one file (`path`) or one test (`name`) once, headless; failures carry message and file:line.",
      params: {
        path: z.string().optional().describe("Test script (res://)"),
        name: z.string().optional().describe("Test function name"),
        framework,
        timeout: z.number().int().min(5).max(3600).optional().describe("Seconds for the whole run (default 300)"),
      },
      example: { path: "res://tests/test_player.gd", name: "test_jump" },
      run: async ({ framework: wanted, ...args }, ctx) =>
        runTests(ctx, detectFramework(ctx.project.root, wanted as Framework | undefined), args),
    },
  },
});
