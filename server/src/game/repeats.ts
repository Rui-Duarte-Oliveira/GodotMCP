/** A log entry as returned to the agent (a line, or {error, stack} …) with its time in ms, if known. */
export interface Timed {
  value: unknown;
  t?: number;
}

/**
 * Folds identical entries (same text and location) into the first of them, with `count` and, when
 * their times span more than 0 ms, `per_second`. A text entry becomes {text, count}. Order is kept.
 */
export function groupRepeats(entries: Timed[]): unknown[] {
  const groups = Map.groupBy(entries, (entry) => JSON.stringify(entry.value));
  const out: unknown[] = [];
  for (const group of groups.values()) {
    const first = group[0]!;
    if (group.length === 1) {
      out.push(first.value);
      continue;
    }
    const base = typeof first.value === "object" && first.value !== null ? first.value : { text: first.value };
    const times = group.map((e) => e.t).filter((t): t is number => t !== undefined);
    const span = times.length === group.length ? Math.max(...times) - Math.min(...times) : 0;
    out.push({
      ...base,
      count: group.length,
      ...(span > 0 ? { per_second: Math.round(((group.length - 1) * 10000) / span) / 10 } : {}),
    });
  }
  return out;
}
