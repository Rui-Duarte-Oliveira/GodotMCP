import { readFileSync } from "node:fs";
import { z } from "zod";
import { type Ctx, warnOutdated } from "../context.ts";
import { fail } from "../errors.ts";
import { execHeadless } from "../exec/headless.ts";
import { precheckSnippet } from "../exec/precheck.ts";
import { checkCancelled } from "./queue.ts";
import { stripAnsi } from "../godot-text.ts";
import { resourceTimes, writtenSince } from "../project/mtimes.ts";
import { defineTool } from "./registry.ts";

/** "res://x.tscn (12 nodes)": a scene saved with fewer nodes than intended (no owner) shows at once. */
function describeChange(ctx: Ctx, abs: string): string {
  const res = ctx.project.res(abs);
  if (!abs.endsWith(".tscn")) return res;
  const nodes = (readFileSync(abs, "utf8").match(/^\[node /gm) ?? []).length;
  return `${res} (${nodes} node${nodes === 1 ? "" : "s"})`;
}

function plainOutput(result: Record<string, unknown>): Record<string, unknown> {
  return typeof result.output === "string" ? { ...result, output: stripAnsi(result.output) } : result;
}

function typingHint(error: Error): never {
  if (!/Cannot infer the type/.test(error.message)) throw error;
  fail(
    `${error.message.replace(/\.$/, "")}; declare the type instead: var tree: SceneTree = Engine.get_main_loop() as SceneTree.`,
  );
}

function placeholderHint(text: string): void {
  if (!/placeholder/i.test(text)) return;
  const name = /base '\w+ \((\w+)\)'/.exec(text)?.[1];
  fail(
    `${name ?? "The script"} is not a @tool script, so the editor only holds a placeholder of it; run this with target: "headless" (or in a running game).`,
  );
}

function bindingsHint(error: Error, bindings: string): never {
  const m = /^(.*"(?:get_tree|get_node|get_parent|get_viewport|add_child)\(\)" not found in base self)/.exec(
    error.message,
  );
  if (!m) typingHint(error);
  fail(`${m[1]}; a snippet is not a node; use the bindings ${bindings}.`);
}

function scriptPath(ctx: Ctx, file: string): string {
  try {
    return ctx.project.normalize(file);
  } catch {
    fail(
      `${file} is outside the project; pass the script's text as code, or save it under user:// and pass that path as file.`,
    );
  }
}

export default defineTool({
  name: "godot_exec",
  toolset: "core",
  summary:
    "Run GDScript or a file's run() in the editor (@tool, default), a running game or a fresh headless Godot. Returns the value and output.",
  actions: {
    run: {
      desc: 'Pass a run() body with top-level func helpers, a single expression or a script file. Editor bindings are editor, scene and tree. Games expose tree, scene and root. Headless runs load autoloads and expose tree, root and args. Type Variant results explicitly, e.g. `var hud: Control = scene.get_node("UI/HUD") as Control`. Arrays and dictionaries return as JSON. Editor runs list resources and scenes changed during execution, including outside edits. Headless runs bypass the edit queue. Do not let them write while anything else changes the project. Game snippets and commands run in order per game. Headless runs list files changed during execution. Their ResourceSaver saves keep the UIDs in .tres and .tscn files, but drop UIDs from .res and .scn files; save those in the editor.',
      params: {
        code: z.string().optional().describe("GDScript statements or one expression"),
        file: z
          .string()
          .optional()
          .describe(
            "res:// or user:// script to run instead of code: its run() (declare var editor/scene/tree to get them)",
          ),
        target: z
          .enum(["editor", "game", "headless"])
          .optional()
          .describe("default editor; headless: a fresh headless Godot of the project per call"),
        args: z
          .array(z.string())
          .optional()
          .describe("headless: user arguments (after --), read with OS.get_cmdline_user_args()"),
        env: z
          .record(z.string(), z.string())
          .optional()
          .describe("headless: environment variables; exec.log records their names only"),
        run: z.string().optional().describe("run id for target game; default the newest run"),
        timeout: z.number().min(1).max(600).optional().describe("Seconds to wait (default 60)"),
      },
      example: { code: 'var player: Node2D = scene.get_node("Player") as Node2D\nreturn player.position' },
      edits: true,
      execution: "editor",
      run: async ({ code, file, target = "editor", run, args, env, timeout = 60 }, ctx) => {
        if ((code === undefined) === (file === undefined))
          fail("Pass code (GDScript statements) or file (a res:// script with func run()), not both.");
        if (target !== "headless" && (args || env)) fail('args and env apply to target: "headless".');
        const runId = target === "game" ? run : undefined;
        const params = file !== undefined ? { file: scriptPath(ctx, file) } : { code };
        // Environment values can be secrets: only their names are logged.
        const names = Object.keys(env ?? {});
        let extra = "";
        if (args?.length) extra += `args: ${JSON.stringify(args)}\n`;
        if (names.length) extra += `env: ${names.join(", ")}\n`;
        ctx.appendLog(
          "exec.log",
          `--- ${new Date().toISOString()} ${target}${runId ? ` ${runId}` : ""}\n${extra}${code ?? `file: ${params.file}`}\n`,
        );
        const ms = timeout * 1000;
        if (target === "headless")
          return execHeadless(ctx, { ...params, args, env, timeoutMs: ms }).catch((e: Error) =>
            bindingsHint(e, "tree, root and args"),
          );
        if (target === "game")
          return ctx.runs
            .call(runId, "exec", params, ms)
            .then((r) => plainOutput(r as Record<string, unknown>))
            .catch((e: Error) => bindingsHint(e, "tree, root and scene"));
        if (code !== undefined) {
          const variant = await precheckSnippet(ctx, code).catch(typingHint);
          if (variant !== undefined) Object.assign(params, { variant });
        }
        checkCancelled();
        const before = resourceTimes(ctx.project);
        const result = await ctx.editor
          .call<Record<string, unknown>>("exec.run", params, ms)
          .then(plainOutput)
          .catch((e: Error) => {
            placeholderHint(e.message);
            return typingHint(e);
          });
        if (Array.isArray(result.errors)) placeholderHint(result.errors.join("\n"));
        const modified = writtenSince(ctx.project, before);
        if (!modified.length) return result;
        // Timestamps cannot identify the writer. Keep the hashes from the last read.
        const paths = modified.map((abs) => ctx.project.res(abs));
        // The editor's resource cache still holds the old copies; a later load() would return them.
        const changed = await ctx.editor
          .call<{ conflicts?: string[]; outdated?: string[] }>("files.changed", { paths, refresh_cache: true })
          .catch(() => ({ conflicts: [], outdated: [] }));
        warnOutdated(changed.outdated);
        const out: Record<string, unknown> = {
          ...result,
          changed: modified.slice(0, 20).map((abs) => describeChange(ctx, abs)),
        };
        if (changed.conflicts?.length)
          out.warning = `${changed.conflicts.join(", ")} ${changed.conflicts.length === 1 ? "is" : "are"} open in the editor with unsaved changes; saving there would overwrite what changed on disk.`;
        return out;
      },
    },
  },
});
