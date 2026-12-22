/** Pure analysis of per-frame samples and object snapshots taken by the runtime's perf handler. */

export interface Frames {
  capped?: boolean;
  frame_ms: number[];
  /** From the start of the process step to the draw: scripts and node processing. */
  process_ms: number[];
  /** Draw submission (where pipelines compile); 0 when the frame did not draw. */
  render_ms: number[];
  /** Pipeline compilation counter after each frame (cumulative), and before the first. */
  compiles: number[];
  compile_start: number;
  compile_kinds: Record<string, number>;
  renderer: string;
  display: string;
}

const round = (n: number, step = 0.01) => Math.round(n / step) * step;
const r2 = (n: number) => Number(round(n).toFixed(2));

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!;
}

function sortedTimes(f: Frames) {
  return [...f.frame_ms].sort((a, b) => a - b);
}

export function frameStats(f: Frames, sorted = sortedTimes(f)): Record<string, unknown> {
  const sum = (a: number[]) => a.reduce((s, x) => s + x, 0);
  const avg = (a: number[]) => (a.length ? sum(a) / a.length : 0);
  const total = sum(f.frame_ms);
  const slow = Math.ceil(sorted.length / 100);
  const slowMean = sorted.length >= 100 ? avg(sorted.slice(-slow)) : 0;
  return {
    frames: f.frame_ms.length,
    ...(f.capped ? { capped: true } : {}),
    ...(slowMean > 0 ? { fps_1pct_low: r2(1000 / slowMean), slow_frames: slow } : {}),
    seconds: r2(total / 1000),
    fps: total > 0 ? r2((f.frame_ms.length * 1000) / total) : 0,
    frame_ms: {
      avg: r2(avg(f.frame_ms)),
      p50: r2(percentile(sorted, 50)),
      p95: r2(percentile(sorted, 95)),
      p99: r2(percentile(sorted, 99)),
      max: r2(sorted.at(-1) ?? 0),
    },
    process_ms: { avg: r2(avg(f.process_ms)), max: r2(Math.max(0, ...f.process_ms)) },
    render_ms: { avg: r2(avg(f.render_ms)), max: r2(Math.max(0, ...f.render_ms)) },
  };
}

/** Compilations during each frame. Counters are cumulative; a drop means the engine reset them. */
export function compileDeltas(f: Frames): number[] {
  let prev = f.compile_start;
  return f.compiles.map((c) => {
    const d = c >= prev ? c - prev : c;
    prev = c;
    return d;
  });
}

export interface Spike {
  at_ms: number;
  frame_ms: number;
  process_ms: number;
  render_ms: number;
  compiles?: number;
}

/** Frames slower than the threshold (default: twice the median frame, at least median + 8 ms). */
export function findSpikes(f: Frames, thresholdMs?: number) {
  const sorted = sortedTimes(f);
  const median = percentile(sorted, 50);
  const threshold = thresholdMs ?? r2(Math.max(median * 2, median + 8));
  const deltas = compileDeltas(f);
  const spikes: Spike[] = [];
  const frames: number[] = [];
  let at = 0;
  f.frame_ms.forEach((ms, i) => {
    at += ms;
    if (ms <= threshold) return;
    frames.push(i);
    spikes.push({
      at_ms: Math.round(at - ms),
      frame_ms: r2(ms),
      process_ms: r2(f.process_ms[i] ?? 0),
      render_ms: r2(f.render_ms[i] ?? 0),
      ...(deltas[i] ? { compiles: deltas[i] } : {}),
    });
  });
  return { threshold_ms: threshold, spikes, frames, deltas, stats: frameStats(f, sorted) };
}

/** Spikes that coincide with pipeline compilations (this frame or the one before). */
export function stutterReport(f: Frames, thresholdMs?: number): Record<string, unknown> {
  const { threshold_ms, spikes, frames, deltas, stats } = findSpikes(f, thresholdMs);
  const total = deltas.reduce((s, d) => s + d, 0);
  const stutters = spikes
    .map((s, k) => ({ ...s, compiles: (deltas[frames[k]!] ?? 0) + (deltas[frames[k]! - 1] ?? 0) }))
    .filter((s) => s.compiles > 0);
  const compileFrames = deltas.filter((d) => d > 0).length;
  const kinds = Object.fromEntries(Object.entries(f.compile_kinds).filter(([, n]) => n > 0));
  let verdict: string;
  if (f.display === "headless")
    verdict = "Headless runs do not render, so no pipelines compile; run with a window to measure shader stutter.";
  else if (total === 0)
    verdict = `No pipeline compilations during the sample (${f.renderer}); ${spikes.length} spikes have other causes.`;
  else
    verdict = `${stutters.length} of ${spikes.length} spikes coincide with pipeline compilations (${total} compilations in ${compileFrames} frames).`;
  return {
    ...stats,
    renderer: f.renderer,
    threshold_ms,
    spikes: spikes.length,
    compilations: total,
    ...(Object.keys(kinds).length ? { compile_kinds: kinds } : {}),
    stutters: stutters.slice(0, 20),
    verdict,
  };
}

export interface ObjectSnapshot {
  totals: Record<string, number>;
  memory_bytes?: Record<string, number | null>;
  tree: Record<string, number>;
  orphans?: Record<string, number>;
}

function countDiff(a: Record<string, number> = {}, b: Record<string, number> = {}): Record<string, number> {
  const out: Record<string, number> = {};
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const d = (b[key] ?? 0) - (a[key] ?? 0);
    if (d !== 0) out[key] = d;
  }
  return Object.fromEntries(Object.entries(out).sort((x, y) => Math.abs(y[1]) - Math.abs(x[1])));
}

export function top(counts: Record<string, number>, n: number): Record<string, number> {
  return Object.fromEntries(
    Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, n),
  );
}

function first(counts: Record<string, number>, n: number): Record<string, number> {
  return Object.fromEntries(Object.entries(counts).slice(0, n));
}

/** What grew between two snapshots: totals, tree nodes and orphan nodes by class. */
export function diffSnapshots(a: ObjectSnapshot, b: ObjectSnapshot, limit = 20): Record<string, unknown> {
  const totals = countDiff(a.totals, b.totals);
  const tree = countDiff(a.tree, b.tree);
  const orphans = a.orphans && b.orphans ? countDiff(a.orphans, b.orphans) : undefined;
  const complete = ["objects", "nodes", "orphan_nodes"].every((k) => k in a.totals && k in b.totals);
  const nonNode = (totals.objects ?? 0) - (totals.nodes ?? 0) - (totals.orphan_nodes ?? 0);
  const memory: Record<string, number | null> = {};
  for (const key of new Set([...Object.keys(a.memory_bytes ?? {}), ...Object.keys(b.memory_bytes ?? {})])) {
    const before = a.memory_bytes?.[key],
      after = b.memory_bytes?.[key];
    memory[key] = before == null || after == null ? null : after - before;
  }
  const leaks: string[] = [];
  if ((totals.orphan_nodes ?? 0) > 0) leaks.push(`${totals.orphan_nodes} more orphan nodes (outside the tree)`);
  if (complete && nonNode > 0) leaks.push(`${nonNode} more non-node objects (resources, RefCounted, Objects)`);
  return {
    totals,
    ...(Object.keys(memory).length ? { memory_bytes: memory } : {}),
    ...(Object.keys(tree).length ? { tree: first(tree, limit) } : {}),
    ...(orphans && Object.keys(orphans).length ? { orphans: first(orphans, limit) } : {}),
    ...(leaks.length ? { suspects: leaks } : {}),
  };
}
