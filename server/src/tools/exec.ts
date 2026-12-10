import { readFileSync } from "node:fs";
import { z } from "zod";
import type { Ctx } from "../context.ts";
import { fail } from "../errors.ts";
import { syncEditorRuns } from "../game/launch.ts";
import { resourceTimes, writtenSince } from "../project/mtimes.ts";
import { defineTool } from "./registry.ts";

/** "res://x.tscn (12 nodes)": a scene saved with fewer nodes than intended (no owner) shows at once. */
function describeSaved(ctx: Ctx, abs: string): string {
  const res = ctx.project.res(abs);
  if (!abs.endsWith(".tscn")) return res;
  const nodes = (readFileSync(abs, "utf8").match(/^\[node /gm) ?? []).length;
  return `${res} (${nodes} node${nodes === 1 ? "" : "s"})`;
}

/** Snippets compile with static typing: `:=` on a Variant (get_main_loop(), get_node()) cannot infer a type. */
function typingHint(error: Error): never {
  if (!/Cannot infer the type/.test(error.message)) throw error;
  fail(
    `${error.message.replace(/\.$/, "")}; declare the type instead: var tree: SceneTree = Engine.get_main_loop() as SceneTree.`,
  );
}

export default defineTool({
  name: "godot_exec",
  toolset: "core",
  summary:
    "Run a GDScript snippet or a script file's run() in the editor (@tool) or the running game; returns its value and output.",
  actions: {
    run: {
      desc: 'Run code as the body of run() (top-level `func` blocks become helpers). A one-line expression returns its value. Typed bindings: editor `editor`, `scene`, `tree`; game `tree`, `scene`, `root`. Static typing applies: `:=` cannot infer from a Variant (get_node(), get_main_loop()); write `var hud: Control = scene.get_node("UI/HUD") as Control`. Or file: a script\'s run(), fresh from disk. Arrays/dictionaries come back as JSON; editor snippets list scenes/resources they saved.',
      params: {
        code: z.string().optional().describe("GDScript statements or one expression"),
        file: z
          .string()
          .optional()
          .describe("res:// script to run instead of code: its run() (declare var editor/scene/tree to get them)"),
        target: z.enum(["editor", "game"]).optional().describe("default editor"),
        run: z.string().optional().describe("run id for target game; default the newest run"),
        timeout: z.number().min(1).max(600).optional().describe("Seconds to wait (default 60)"),
      },
      example: { code: 'var player: Node2D = scene.get_node("Player") as Node2D\nreturn player.position' },
      edits: true,
      run: async (
        {
          code,
          file,
          target,
          run,
          timeout,
        }: { code?: string; file?: string; target?: "editor" | "game"; run?: string; timeout?: number },
        ctx,
      ) => {
        if (!ctx.config.allow_exec) fail("godot_exec is disabled by allow_exec: false in godot-mcp.json.");
        if ((code === undefined) === (file === undefined))
          fail("Pass code (GDScript statements) or file (a res:// script with func run()), not both.");
        const where = target ?? "editor";
        if (where === "game") await syncEditorRuns(ctx);
        const runId = where === "game" ? ctx.runs.get(run).id : undefined;
        const params = file !== undefined ? { file: ctx.project.normalize(file) } : { code };
        ctx.appendLog(
          "exec.log",
          `--- ${new Date().toISOString()} ${where}${runId ? ` ${runId}` : ""}\n${code ?? `file: ${params.file}`}\n`,
        );
        const ms = (timeout ?? 60) * 1000;
        if (where === "game") return ctx.runs.call(runId, "exec", params, ms).catch(typingHint);
        const before = resourceTimes(ctx.project);
        const result = await ctx.editor.call<Record<string, unknown>>("exec.run", params, ms).catch(typingHint);
        const saved = writtenSince(ctx.project, before);
        if (!saved.length) return result;
        const paths = saved.map((abs) => ctx.project.res(abs));
        for (const path of paths) ctx.files.remember(path);
        // The editor's resource cache still holds the old copies; a later load() would return them.
        const changed = await ctx.editor
          .call<{ conflicts?: string[] }>("files.changed", { paths, refresh_cache: true })
          .catch(() => ({ conflicts: [] }));
        const out: Record<string, unknown> = {
          ...result,
          saved: saved.slice(0, 20).map((abs) => describeSaved(ctx, abs)),
        };
        if (changed.conflicts?.length)
          out.warning = `${changed.conflicts.join(", ")} ${changed.conflicts.length === 1 ? "is" : "are"} open in the editor with unsaved changes; saving there would overwrite what the snippet wrote.`;
        return out;
      },
    },
  },
});
