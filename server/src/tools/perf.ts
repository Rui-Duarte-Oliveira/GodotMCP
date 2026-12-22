import { z } from "zod";
import type { Ctx } from "../context.ts";
import { fail } from "../errors.ts";
import {
  diffSnapshots,
  findSpikes,
  frameStats,
  stutterReport,
  top,
  type Frames,
  type ObjectSnapshot,
} from "../perf/analyze.ts";
import { defineTool } from "./registry.ts";

const run = z.string().optional().describe("Run id (default the newest running game)");
const seconds = z.number().min(0.1).max(120).optional().describe("Seconds to sample (default 5)");
const threshold = z
  .number()
  .min(1)
  .optional()
  .describe("Spike threshold in ms (default 2x the median frame, at least median + 8)");

/** Limit the connection total without evicting a named baseline. */
const MAX_SNAPSHOTS = 128;

const code = z
  .string()
  .optional()
  .describe("Game snippet (as godot_exec) run once in the first sampled frame, to measure the hitch it causes");

function checkSnippet(ctx: Ctx, runId: string | undefined, snippet: string | undefined): void {
  if (snippet === undefined) return;
  ctx.assertNotPaused();
  if (!ctx.config.allow_exec) fail("code runs through godot_exec, which allow_exec: false in godot-mcp.json disables.");
  ctx.appendLog("exec.log", `--- ${new Date().toISOString()} perf ${ctx.runs.get(runId).id}\n${snippet}\n`);
}

async function sample(
  ctx: Ctx,
  runId: string | undefined,
  params: { seconds?: number; frames?: number; code?: string },
): Promise<Frames & { exec?: Record<string, unknown> }> {
  const wait = (params.seconds ?? 0) * 1000 + (params.frames ?? 0) * 100 + (params.code !== undefined ? 90000 : 60000);
  const f = (await ctx.runs.call(runId, "perf.frames", params, wait)) as Frames & {
    exec?: Record<string, unknown>;
    _error?: string;
  };
  if (f._error) fail(f._error);
  if (typeof f.exec?._error === "string") fail(f.exec._error);
  return f;
}

/** What the snippet returned, printed and raised, when it says anything. */
function execPart(f: { exec?: Record<string, unknown> }): Record<string, unknown> {
  if (!f.exec) return {};
  const { note: _note, ...rest } = f.exec;
  return rest.value === null && Object.keys(rest).length === 1 ? {} : { exec: rest };
}

export default defineTool({
  name: "godot_perf",
  toolset: "debug",
  summary:
    "Performance of a running game: monitors, frame-time profile, object snapshots and leak diff, frame spikes, shader stutter.",
  actions: {
    monitors: {
      desc: "Monitor summary with draw calls, primitives and objects by pass. process_max_ms (includes rendering) and physics_max_ms are peaks from Godot’s last one-second interval. Use profile for per-frame timing. frames gives min/avg/max over N samples after settle frames.",
      params: {
        run,
        names: z
          .array(z.string())
          .optional()
          .describe(
            'Summary names, raw Godot monitors (time_fps in fps, time_process and time_physics_process in seconds, memory in bytes), "custom:<name>" or "all"',
          ),
        frames: z
          .number()
          .int()
          .min(1)
          .max(3600)
          .optional()
          .describe("Sample this many frames: {min, avg, max} per number (default 1)"),
        settle: z.number().int().min(0).max(3600).optional().describe("Frames to wait before sampling"),
      },
      example: { names: ["draw_calls", "passes"], settle: 20, frames: 10 },
      run: async ({ run: id, names, frames, settle }, ctx) => {
        const target = ctx.runs.get(id);
        const wait = ((frames ?? 1) + (settle ?? 0)) * 100 + 60000;
        const out: Record<string, unknown> = {
          run: target.id,
          ...((await ctx.runs.call(
            target.id,
            "perf.monitors",
            { ...(names ? { names } : {}), ...(frames ? { frames } : {}), ...(settle ? { settle } : {}) },
            wait,
          )) as object),
        };
        const age = (Date.now() - target.startedAt) / 1000;
        if (age < 10)
          out.note = `The game started ${Math.round(age)} s ago; its first seconds include loading and shader compilation, so these numbers are not representative yet.`;
        return out;
      },
    },
    profile: {
      desc: "Wall time between frames, process and draw submission in ms. fps_1pct_low = 1000 / mean ms of slowest 1% rounded up (100+ frames). capped at 20,000 frames; games run from the editor also get the costliest script functions. code: a snippet run in the first frame.",
      params: {
        run,
        code,
        frames: z.number().int().min(1).max(5000).optional().describe("Default 120"),
        seconds,
        limit: z.number().int().min(1).max(100).optional().describe("Functions listed (default 15)"),
      },
      run: async ({ run: id, frames, seconds: secs, limit, code: snippet }, ctx) => {
        if (frames !== undefined && secs !== undefined) fail("Pass frames or seconds, not both.");
        checkSnippet(ctx, id, snippet);
        const target = ctx.runs.get(id);
        // The editor's profiler counts frames; about 60 a second when a time is asked for.
        const n = frames ?? (secs !== undefined ? Math.max(1, Math.round(secs * 60)) : 120);
        const scripts =
          target.kind === "editor"
            ? ctx.editor.call<{ frames: number; functions: unknown[] }>(
                "perf.functions",
                { session: target.debugSession ?? -1, frames: n, limit: limit ?? 15 },
                n * 100 + 30000,
              )
            : undefined;
        const [f, s] = await Promise.all([
          sample(ctx, target.id, { ...(secs !== undefined ? { seconds: secs } : { frames: n }), code: snippet }),
          scripts,
        ]);
        return {
          run: target.id,
          ...frameStats(f),
          ...execPart(f),
          ...(s
            ? { functions: s.functions, ...(s.frames !== f.frame_ms.length ? { script_frames: s.frames } : {}) }
            : { note: "Script function costs need a game started from the editor (godot_run mode: editor)." }),
        };
      },
    },
    snapshot: {
      desc: "Object counts and memory bytes (null if unavailable). Up to 128 snapshots per connection. Reuse a name to replace it or clear a run.",
      params: { run, name: z.string().min(1).optional().describe('Default "s1", "s2", ...') },
      run: async ({ run: id, name }, ctx) => {
        const runId = ctx.runs.get(id).id;
        const snap = (await ctx.runs.call(runId, "perf.objects", {})) as ObjectSnapshot;
        const all = (ctx.areas.perf ??= new Map<string, Map<string, ObjectSnapshot>>());
        const store = all.get(runId) ?? new Map<string, ObjectSnapshot>();
        let n = store.size + 1;
        while (store.has(`s${n}`)) n++;
        const label = name ?? `s${n}`;
        const count = [...all.values()].reduce((sum, m) => sum + m.size, 0);
        if (!store.has(label) && count >= MAX_SNAPSHOTS)
          fail("Snapshot limit reached; reuse a name or clear a run with godot_perf clear.");
        store.set(label, snap);
        all.set(runId, store);
        return {
          run: runId,
          name: label,
          totals: snap.totals,
          memory_bytes: snap.memory_bytes,
          tree: top(snap.tree, 10),
          ...(snap.orphans ? { orphans: top(snap.orphans, 10) } : {}),
        };
      },
    },
    orphans: {
      desc: "Current examples of nodes outside the tree, including pooled nodes (debug runs on 4.6+).",
      params: { run, limit: z.number().int().min(1).max(20).optional() },
      run: async ({ run: id, limit }, ctx) => ctx.runs.call(id, "perf.orphans", { limit: limit ?? 5 }),
    },
    clear: {
      desc: "Forget all saved performance snapshots for a run, including after exit.",
      params: { run },
      run: async ({ run: id }, ctx) => {
        const run = ctx.runs.get(id).id;
        const cleared = ctx.areas.perf?.get(run)?.size ?? 0;
        ctx.areas.perf?.delete(run);
        return { run, cleared };
      },
    },
    diff: {
      desc: "What grew between snapshot `from` and `to` (default: a fresh one now): counts, signed memory_bytes and possible leaks. Pass run and both names after exit.",
      params: { run, from: z.string(), to: z.string().optional(), limit: z.number().int().min(1).max(200).optional() },
      example: { from: "before" },
      run: async ({ run: id, from, to, limit }, ctx) => {
        const runId = ctx.runs.get(id).id;
        const store = ctx.areas.perf?.get(runId);
        const a = store?.get(from);
        if (!store || !a)
          fail(
            `No snapshot "${from}" for run ${runId}; take one with godot_perf {action: "snapshot", name: "${from}"}.`,
          );
        const b = to ? store.get(to) : ((await ctx.runs.call(runId, "perf.objects", {})) as ObjectSnapshot);
        if (!b) fail(`No snapshot "${to}" for run ${runId}; snapshots: ${[...store.keys()].join(", ")}.`);
        return { run: runId, from, to: to ?? "now", ...diffSnapshots(a, b, limit ?? 20) };
      },
    },
    spikes: {
      desc: "Sample every frame for N seconds and list frames slower than the threshold with their time offset. code: a snippet run in the first frame; verbose: every frame time.",
      params: {
        run,
        code,
        seconds,
        threshold_ms: threshold,
        limit: z.number().int().min(1).max(200).optional().describe("Spikes listed (default 20, the worst)"),
      },
      run: async ({ run: id, seconds: s, threshold_ms, limit, code: snippet, verbose }, ctx) => {
        checkSnippet(ctx, id, snippet);
        const f = await sample(ctx, id, { seconds: s ?? 5, code: snippet });
        const { threshold_ms: used, spikes, stats } = findSpikes(f, threshold_ms);
        const worst = [...spikes]
          .sort((a, b) => b.frame_ms - a.frame_ms)
          .slice(0, limit ?? 20)
          .sort((a, b) => a.at_ms - b.at_ms);
        return {
          run: ctx.runs.get(id).id,
          frames: stats.frames,
          ...(f.capped ? { capped: true } : {}),
          seconds: stats.seconds,
          frame_ms: stats.frame_ms,
          threshold_ms: used,
          count: spikes.length,
          spikes: worst,
          ...execPart(f),
          ...(verbose ? { frame_times: f.frame_ms } : {}),
        };
      },
    },
    stutter: {
      desc: "Shader-compile stutter: spikes that coincide with render pipeline compilations (Forward+/Mobile, windowed runs).",
      params: { run, seconds, threshold_ms: threshold },
      run: async ({ run: id, seconds: s, threshold_ms }, ctx) => {
        const f = await sample(ctx, id, { seconds: s ?? 5 });
        return { run: ctx.runs.get(id).id, ...stutterReport(f, threshold_ms) };
      },
    },
  },
});
