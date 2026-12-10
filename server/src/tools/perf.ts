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

/** Snapshots per run id, by name. */
function snapshots(ctx: Ctx, runId: string): Map<string, ObjectSnapshot> {
  const all = (ctx.areas.perf ??= new Map<string, Map<string, ObjectSnapshot>>());
  let mine = all.get(runId);
  if (!mine) all.set(runId, (mine = new Map()));
  return mine;
}

async function sample(
  ctx: Ctx,
  runId: string | undefined,
  params: { seconds?: number; frames?: number },
): Promise<Frames> {
  const wait = (params.seconds ?? 0) * 1000 + 60000;
  return (await ctx.runs.call(runId, "perf.frames", params, wait)) as Frames;
}

export default defineTool({
  name: "godot_perf",
  toolset: "debug",
  summary:
    "Performance of a running game: monitors, frame-time profile, object snapshots and leak diff, frame spikes, shader stutter.",
  actions: {
    monitors: {
      desc: 'Performance monitors: a compact summary (draw calls, primitives and objects also split by pass: visible, shadow, canvas), or `names` (summary names, "time_fps", "custom:<name>", "all"). frames: N gives min/avg/max over N frames (one frame can catch a shadow redraw); settle skips frames first (after a camera move).',
      params: {
        run,
        names: z.array(z.string()).optional(),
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
      desc: "Frame time over N frames split into process (scripts, nodes) and render (draw, pipeline compiles); games run from the editor also get the costliest script functions.",
      params: {
        run,
        frames: z.number().int().min(1).max(5000).optional().describe("Default 120"),
        limit: z.number().int().min(1).max(100).optional().describe("Functions listed (default 15)"),
      },
      run: async ({ run: id, frames, limit }, ctx) => {
        const target = ctx.runs.get(id);
        const n = frames ?? 120;
        const scripts =
          target.kind === "editor"
            ? ctx.editor.call<{ frames: number; functions: unknown[] }>(
                "perf.functions",
                { session: target.debugSession ?? -1, frames: n, limit: limit ?? 15 },
                n * 100 + 30000,
              )
            : undefined;
        const [f, s] = await Promise.all([sample(ctx, target.id, { frames: n }), scripts]);
        return {
          run: target.id,
          ...frameStats(f),
          ...(s
            ? { functions: s.functions }
            : { note: "Script function costs need a game started from the editor (godot_run mode: editor)." }),
        };
      },
    },
    snapshot: {
      desc: "Count objects now: totals, tree nodes and orphan nodes (4.6+) by class; stored under `name` for diff.",
      params: { run, name: z.string().optional().describe('Default "s1", "s2", ...') },
      run: async ({ run: id, name }, ctx) => {
        const runId = ctx.runs.get(id).id;
        const store = snapshots(ctx, runId);
        const label = name ?? `s${store.size + 1}`;
        const snap = (await ctx.runs.call(runId, "perf.objects", {})) as ObjectSnapshot;
        store.set(label, snap);
        return {
          run: runId,
          name: label,
          totals: snap.totals,
          tree: top(snap.tree, 10),
          ...(snap.orphans ? { orphans: top(snap.orphans, 10) } : {}),
        };
      },
    },
    diff: {
      desc: "What grew between snapshot `from` and `to` (default: a fresh one now): totals, classes, orphan nodes, leak suspects.",
      params: { run, from: z.string(), to: z.string().optional(), limit: z.number().int().min(1).max(200).optional() },
      example: { from: "before" },
      run: async ({ run: id, from, to, limit }, ctx) => {
        const runId = ctx.runs.get(id).id;
        const store = snapshots(ctx, runId);
        const a = store.get(from);
        if (!a)
          fail(
            `No snapshot "${from}" for run ${runId}; take one with godot_perf {action: "snapshot", name: "${from}"}.`,
          );
        const b = to ? store.get(to) : ((await ctx.runs.call(runId, "perf.objects", {})) as ObjectSnapshot);
        if (!b) fail(`No snapshot "${to}" for run ${runId}; snapshots: ${[...store.keys()].join(", ")}.`);
        return { run: runId, from, to: to ?? "now", ...diffSnapshots(a, b, limit ?? 20) };
      },
    },
    spikes: {
      desc: "Sample every frame for N seconds and list frames slower than the threshold with their time offset.",
      params: {
        run,
        seconds,
        threshold_ms: threshold,
        limit: z.number().int().min(1).max(200).optional().describe("Spikes listed (default 20, the worst)"),
      },
      run: async ({ run: id, seconds: s, threshold_ms, limit }, ctx) => {
        const f = await sample(ctx, id, { seconds: s ?? 5 });
        const { threshold_ms: used, spikes } = findSpikes(f, threshold_ms);
        const worst = [...spikes]
          .sort((a, b) => b.frame_ms - a.frame_ms)
          .slice(0, limit ?? 20)
          .sort((a, b) => a.at_ms - b.at_ms);
        const stats = frameStats(f);
        return {
          run: ctx.runs.get(id).id,
          frames: stats.frames,
          seconds: stats.seconds,
          frame_ms: stats.frame_ms,
          threshold_ms: used,
          count: spikes.length,
          spikes: worst,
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
