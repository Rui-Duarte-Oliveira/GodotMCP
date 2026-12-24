import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { Ctx } from "../context.ts";
import { fail } from "../errors.ts";
import { stripAnsi } from "../godot-text.ts";
import type { spawnTracked } from "../procs.ts";
import { regex } from "./launch.ts";
import { groupRepeats } from "./repeats.ts";
import type { LogLine, Run } from "./runs.ts";

const HEADER = /^(?:(SCRIPT |USER )?(ERROR|WARNING)):\s?(.*)$/;
/** Indented lines after an ERROR/WARNING header: "   at: …", "   GDScript backtrace …", "   [0] f (res://x.gd:7)". */
const DETAIL = /^\s+(?:at:\s*(.*)|GDScript backtrace.*|\[\d+\]\s*(.*))$/;

/** Splits a process's stdout/stderr into lines; Godot's ERROR/WARNING blocks become one entry with a stack. */
export function attachOutput(ctx: Ctx, run: Run, child: ReturnType<typeof spawnTracked>): void {
  for (const [name, stream] of [
    ["out", child.stdout],
    ["err", child.stderr],
  ] as const) {
    let buffer = "";
    let open: LogLine | undefined;
    const consume = (data: string) => {
      buffer += data;
      const parts = buffer.split("\n");
      buffer = parts.pop() ?? "";
      for (const raw of parts) {
        const text = stripAnsi(raw.replace(/\r$/, ""));
        const detail = open ? DETAIL.exec(text) : null;
        if (open && detail) {
          const frame = detail[2] ?? detail[1];
          if (frame && !(detail[1] && /^(push_error|push_warning) \(core\//.test(detail[1]))) {
            open.stack = [...(open.stack ?? []), frame];
          }
          continue;
        }
        const header = HEADER.exec(text);
        if (header) {
          open = ctx.runs.push(run, {
            stream: name,
            level: header[2] === "ERROR" ? "error" : "warning",
            text: header[3] ?? "",
          });
          continue;
        }
        open = undefined;
        if (text === "" && name === "out") continue;
        if (run.nextLine === 1 && /^Godot Engine v\d/.test(text)) continue;
        ctx.runs.push(run, { stream: name, level: name === "err" ? "error" : "info", text });
      }
    };
    stream?.setEncoding("utf8").on("data", consume);
    child.outputDone.then(() => {
      if (buffer) consume("\n");
    });
  }
}

/** Preserve the first failure even when more than a page of output follows it. */
export function exitOutput(run: Run, limit: number, prefixes = false): string[] {
  const prefix = { error: "ERROR: ", warning: "WARNING: ", info: "" } as const;
  const lines: string[] = [];
  const errors = new Map<string, { index: number; count: number }>();
  for (const line of run.lines) {
    const text = prefixes ? prefix[line.level ?? "info"] + line.text : line.text.slice(0, 200);
    if (line.level === "error") {
      const key = JSON.stringify([line.text, line.stack]);
      const seen = errors.get(key);
      if (seen) {
        lines[seen.index] = `${text} (x${++seen.count})`;
        continue;
      }
      errors.set(key, { index: lines.length, count: 1 });
    }
    lines.push(text);
  }
  if (lines.length > limit && errors.size) {
    const causes: string[] = [];
    let tail = lines.length - limit;
    for (const { index } of errors.values()) {
      if (index >= tail || causes.length === Math.min(5, limit)) break;
      causes.push(lines[index]!);
      // Each retained error displaces one more line, possibly the next error.
      tail++;
    }
    return causes.concat(lines.slice(tail));
  }
  return lines.slice(-limit);
}

export interface ReadOptions {
  since?: number;
  level?: "info" | "warning" | "error";
  pattern?: string;
  limit: number;
}

const LEVELS = { info: 0, warning: 1, error: 2 } as const;

/**
 * Lines of a run's output: after `since`, or the last `limit` distinct entries. Errors keep their stack.
 * Identical lines in the page fold into one entry with count and per_second.
 */
export function readRunLines(run: Run, opts: ReadOptions): Record<string, unknown> {
  const re = opts.pattern ? regex(opts.pattern) : undefined;
  const min = LEVELS[opts.level ?? "info"];
  const matches = run.lines.filter(
    (l) =>
      (opts.since === undefined || l.n > opts.since) && LEVELS[l.level ?? "info"] >= min && (!re || re.test(l.text)),
  );
  // Keep each page contiguous for the cursor, counting distinct entries toward the limit.
  const seen = new Set<string>();
  const tail = opts.since === undefined;
  let count = 0;
  for (const line of tail ? matches.toReversed() : matches) {
    seen.add(JSON.stringify([line.level, line.text, line.stack]));
    if (seen.size > opts.limit) break;
    count++;
  }
  const page = tail ? matches.slice(matches.length - count) : matches.slice(0, count);
  const more = opts.since !== undefined && matches.length > page.length;
  const cursor = more ? page.at(-1)!.n : run.nextLine - 1;
  const out: Record<string, unknown> = {
    lines: groupRepeats(
      page.map((l) => ({
        value:
          l.level === "error" || l.level === "warning"
            ? { [l.level]: l.text, ...(l.stack ? { stack: l.stack } : {}) }
            : l.text,
        t: l.t,
      })),
    ),
    cursor,
  };
  if (more) {
    out.more = true;
    out.note = "Counts cover this page. Pass cursor as since for the next page.";
  }
  if (tail && matches.length > page.length) {
    out.skipped = matches.length - page.length;
    out.note = "Skipped older lines. Counts cover this page.";
  }
  if (run.exitCode !== undefined) out.exited = run.exitCode;
  return out;
}

/** `.log` files under user:// (and its logs/ folder), newest first. */
export function listLogFiles(ctx: Ctx, limit: number): Record<string, unknown> {
  const base = ctx.project.userDir();
  if (!existsSync(base))
    return { files: [], note: `${base} does not exist yet; the game has not written user:// files.` };
  const found: Array<{ path: string; size: number; mtime: number }> = [];
  const walk = (dir: string, depth: number): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory() && depth < 4) walk(full, depth + 1);
      else if (st.isFile() && /\.(log|txt)$/i.test(name))
        found.push({ path: `user://${relative(base, full).split("\\").join("/")}`, size: st.size, mtime: st.mtimeMs });
    }
  };
  walk(base, 0);
  found.sort((a, b) => b.mtime - a.mtime);
  return {
    files: found
      .slice(0, limit)
      .map((f) => ({ path: f.path, size: f.size, modified: new Date(f.mtime).toISOString() })),
    ...(found.length > limit ? { total: found.length } : {}),
  };
}

const MAX_READ = 4 * 1024 * 1024;

/** Lines of a log file: after byte offset `since` (cursor), or the last `limit` lines. */
export function readLogFile(ctx: Ctx, path: string, opts: ReadOptions): Record<string, unknown> {
  if (!path.startsWith("user://") && !path.startsWith("res://"))
    fail('path must be a user:// or res:// file; godot_logs {action: "files"} lists log files.');
  const abs = ctx.project.abs(path);
  if (!existsSync(abs)) fail(`${path} does not exist; godot_logs {action: "files"} lists log files.`);
  const size = statSync(abs).size;
  let start = opts.since ?? Math.max(0, size - MAX_READ);
  let note: string | undefined;
  if (start > size) {
    start = 0;
    note = "The file is shorter than the cursor (rotated or truncated); reading from the start.";
  }
  const length = Math.min(size - start, MAX_READ);
  const buf = Buffer.alloc(length);
  const fd = openSync(abs, "r");
  try {
    readSync(fd, buf, 0, length, start);
  } finally {
    closeSync(fd);
  }
  let text = buf.toString("utf8");
  let end = start + length;
  // Only hand out whole lines so the next cursor starts on a line boundary.
  const lastNl = text.lastIndexOf("\n");
  if (lastNl >= 0 && lastNl < text.length - 1) {
    end = start + Buffer.byteLength(text.slice(0, lastNl + 1));
    text = text.slice(0, lastNl + 1);
  }
  if (opts.since === undefined && start > 0) text = text.slice(text.indexOf("\n") + 1);
  const re = opts.pattern ? regex(opts.pattern) : undefined;
  const levelRe = opts.level === "error" ? /error|fatal/i : opts.level === "warning" ? /error|fatal|warn/i : undefined;
  const keep = (l: string) => l !== "" && (!re || re.test(l)) && (!levelRe || levelRe.test(l));
  let lines: string[] = [];
  let more = false;
  if (opts.since === undefined) {
    lines = text.split("\n").filter(keep).slice(-opts.limit);
  } else {
    // Forward read: stop after `limit` matches; the cursor points right after the last one.
    let pos = start;
    for (const l of text.slice(0, -1).split("\n")) {
      pos += Buffer.byteLength(l) + 1;
      if (!keep(l)) continue;
      if (lines.length === opts.limit) {
        more = true;
        break;
      }
      lines.push(l);
      end = pos;
    }
    if (!more) end = start + Buffer.byteLength(text);
  }
  return { path, lines, cursor: end, ...(more ? { more: true } : {}), ...(note ? { note } : {}) };
}
