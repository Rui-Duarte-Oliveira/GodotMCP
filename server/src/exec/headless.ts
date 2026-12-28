import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { callScope, type Ctx, warnOutdated } from "../context.ts";
import { fail } from "../errors.ts";
import { parseGodotJson, stripAnsi } from "../godot-text.ts";
import { runToEnd, stopChild } from "../procs.ts";
import { capped } from "../project/fs_helpers.ts";
import { sourceChangedSince, sourceTimes } from "../project/mtimes.ts";
import { parseBuiltinLog } from "../testing/run.ts";

const ENTRY = "addons/godot_mcp/core/headless_exec.gd";
/** About 8 KB of printed output in the reply; the whole of it goes to a log file beyond that. */
const MAX_OUTPUT = 8000;
/** An ERROR/WARNING block on stderr: the header line and its indented detail lines. */
const ERROR_LINE = /^(?:(?:USER )?(?:SCRIPT )?(?:ERROR|WARNING)):|^\s+(?:at:|GDScript backtrace|\[\d+\])/;

interface HeadlessArgs {
  code?: string;
  file?: string;
  args?: string[];
  env?: Record<string, string>;
  timeoutMs: number;
}

export async function execHeadless(ctx: Ctx, a: HeadlessArgs): Promise<Record<string, unknown>> {
  if (!existsSync(join(ctx.project.root, ENTRY)))
    fail("The godot_mcp addon in this project predates target headless; update it with godot_project install_addon.");
  const id = randomBytes(4).toString("hex");
  const bin = ctx.godotBin();
  const before = sourceTimes(ctx.project);
  mkdirSync(ctx.project.mcpDir, { recursive: true });
  const params = join(ctx.project.mcpDir, `exec-${id}.json`);
  writeFileSync(params, JSON.stringify({ id, file: a.file, code: a.code }), { flag: "wx" });
  const signal = callScope.getStore()?.signal;
  let cancel: (() => void) | undefined;
  const run = await runToEnd(
    bin,
    ["--headless", "--path", ctx.project.root, "-s", `res://${ENTRY}`, "--", ...(a.args ?? [])],
    {
      cwd: ctx.project.root,
      env: { ...process.env, ...a.env, GODOT_MCP_WORKER: "1", GODOT_MCP_EXEC: params },
      timeoutMs: a.timeoutMs,
      onSpawn: (child) => {
        cancel = () => void stopChild(child);
        if (signal?.aborted) cancel();
        else signal?.addEventListener("abort", cancel, { once: true });
      },
    },
  ).finally(() => {
    if (cancel) signal?.removeEventListener("abort", cancel);
    rmSync(params, { force: true });
  });
  if (signal?.aborted) fail("The headless call was cancelled; check for partial writes before retrying.");
  if (run.timedOut)
    fail(
      `The snippet did not finish within ${Math.round(a.timeoutMs / 1000)} s; raise timeout or check for a loop waiting on input.`,
    );
  // The project's own output may include a result marker from another run.
  const marker = new RegExp("@@MCP-RESULT " + id + " ([^\\r\\n]*)").exec(run.stdout);
  const result = marker ? (parseGodotJson(marker[1]!) as Record<string, unknown>) : undefined;
  if (typeof result?._error === "string") fail(result._error);

  const out: Record<string, unknown> = {};
  if (Array.isArray(result?.uids_restored)) out.uids_restored = capped(result.uids_restored, 20);
  if (result?.uids_lost) {
    out.uids_lost = result.uids_lost;
    out.warning =
      "The files in uids_lost no longer have their UID, which Godot before 4.6 cannot put back into a binary file. Restore them from version control, and save them in the editor or as .tres/.tscn.";
  }
  if (result && "value" in result) out.value = result.value;
  const printed = stripAnsi(
    [
      ...(marker ? run.stdout.replace(marker[0], "") : run.stdout)
        .split("\n")
        .filter((l, i) => !(i === 0 && /^Godot Engine v\d/.test(l))),
      ...run.stderr.split("\n").filter((l) => !ERROR_LINE.test(l)),
    ].join("\n"),
  ).trim();
  if (printed) {
    out.output = printed.length > MAX_OUTPUT ? `${printed.slice(0, MAX_OUTPUT)}…` : `${printed}\n`;
    if (printed.length > MAX_OUTPUT) {
      const log = join(ctx.project.mcpDir, "out", `exec-${id}.log`);
      mkdirSync(join(ctx.project.mcpDir, "out"), { recursive: true });
      writeFileSync(log, `${run.stdout}\n${run.stderr}`);
      out.log = ctx.project.res(log);
    }
  }
  // The snippet's own errors come mapped to its lines (Godot 4.5+); otherwise read them off stderr.
  const errors = Array.isArray(result?.errors) ? result.errors : stderrErrors(run.stderr);
  if (errors.length) out.errors = errors;
  if (result?.errors_omitted) out.errors_omitted = result.errors_omitted;
  if (run.code !== 0) out.exit_code = run.code;

  // Concurrent edits can belong to the developer. Keep the hashes from the last read.
  const changed = sourceChangedSince(ctx.project, before).map((abs) => ctx.project.res(abs));
  if (changed.length) {
    out.changed = capped(changed, 20);
    if (changed.some((path) => /\.(res|scn)$/i.test(path)))
      out.warning = `${out.warning ? out.warning + " " : ""}A headless save drops the UIDs that a binary file stores for the files it uses. It loads them by path until you save it in the editor.`;
    if (ctx.editor.connected) {
      const reply = await ctx.editor
        .call<{ conflicts?: string[]; outdated?: string[] }>("files.changed", { paths: changed, refresh_cache: true })
        .catch(() => ({ conflicts: [], outdated: [] }));
      warnOutdated(reply.outdated);
      if (reply.conflicts?.length)
        out.warning = `${out.warning ? out.warning + " " : ""}${reply.conflicts.join(", ")} ${reply.conflicts.length === 1 ? "is" : "are"} open in the editor with unsaved changes; saving there would overwrite what changed on disk.`;
    }
  }
  return out;
}

/** Error lines Godot printed, read with the built-in test runner's parser (as one test's errors). */
function stderrErrors(stderr: string): string[] {
  const [parsed] = parseBuiltinLog(`MCP_TEST BEGIN exec\n${stderr}\nMCP_TEST END exec 0`).results;
  if (!parsed?.message) return [];
  return [parsed.at ? `${parsed.message} (${parsed.at})` : parsed.message];
}
