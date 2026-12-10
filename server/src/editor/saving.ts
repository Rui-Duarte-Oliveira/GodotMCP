import { existsSync, readFileSync } from "node:fs";
import type { Ctx } from "../context.ts";
import { ToolError } from "../errors.ts";
import { resourceTimes, writtenSince } from "../project/mtimes.ts";

/**
 * Calls an editor method that writes resource files itself (ResourceSaver). Files known up front
 * (`paths`) are backed up first like any agent write; every file the editor reports in `saved` is
 * marked as seen, so later server writes do not mistake it for an outside change.
 */
export async function editorSaving<T = unknown>(
  ctx: Ctx,
  method: string,
  args: Record<string, unknown>,
  opts: { timeoutMs?: number; paths?: string[]; checkChanged?: boolean } = {},
): Promise<T> {
  const call = () => ctx.editor.call<T & { saved?: unknown }>(method, args, opts.timeoutMs);
  const result = opts.paths?.length
    ? await ctx.files.viaEditor(opts.paths, call, opts.checkChanged ?? true)
    : await call();
  for (const path of Array.isArray(result?.saved) ? result.saved : []) {
    if (typeof path === "string" && path.startsWith("res://")) ctx.files.remember(path);
  }
  return result as T;
}

/**
 * Saves scenes through the editor (`paths`: the scenes it writes) with the session backup of any
 * agent write. The editor's save writes everything in those scenes, also edits the developer had not
 * saved; it names scenes that may hold such edits (`others`), and revert asks before discarding them.
 * The editor saves over the file whatever is on disk, as it would for the developer.
 */
export async function savingScenes<T extends Record<string, unknown>>(
  ctx: Ctx,
  paths: string[],
  save: () => Promise<T>,
): Promise<Omit<T, "others"> & { also_saved?: string[] }> {
  const scenes = paths.filter((path) => /^res:\/\/.+\.(tscn|scn)$/.test(path));
  const { others, ...result } = await savingAlong(ctx, scenes, save, false);
  if (Array.isArray(others)) ctx.files.savedWithOthers(others as string[]);
  return result;
}

/**
 * Runs an editor save of `paths` with their session backups (SafeFiles.viaEditor). Godot also saves
 * every loaded resource it considers edited (loading one with sub-resources or typed collections can
 * be enough, and unsaved godot_resource edits count) and normalises it: sub-resource and dictionary
 * key order, ids, values equal to defaults dropped. Those files are backed up from a copy taken
 * before the save, remembered, and listed as also_saved.
 */
export async function savingAlong<T extends Record<string, unknown>>(
  ctx: Ctx,
  paths: string[],
  save: () => Promise<T>,
  checkChanged = true,
): Promise<T & { also_saved?: string[] }> {
  const cached = (await ctx.editor.call<string[]>("editor.cached_files")).filter((path) => !paths.includes(path));
  const before = new Map(
    cached.map((path) => [path, existsSync(ctx.project.abs(path)) ? readFileSync(ctx.project.abs(path)) : null]),
  );
  const times = resourceTimes(ctx.project);
  const result = await ctx.files.viaEditor(paths, save, checkChanged);
  const also = writtenSince(ctx.project, times).filter((abs) => !paths.includes(ctx.project.res(abs)));
  for (const abs of also) {
    const path = ctx.project.res(abs);
    // A file that existed but was not loaded has no copy; it is only remembered.
    if (before.has(path) || !times.has(abs)) ctx.files.editorWrote(path, before.get(path) ?? null);
    else ctx.files.remember(path);
  }
  return also.length ? { ...result, also_saved: also.map((abs) => ctx.project.res(abs)) } : result;
}

/** `given` as a res:// path, or the scene open in the editor. */
export async function sceneOrCurrent(ctx: Ctx, given?: string): Promise<string> {
  if (given) return ctx.project.normalize(given);
  return (await ctx.editor.call<{ open: string }>("scene.open", {})).open;
}

/**
 * Runs an editing editor method or a batch. An edit that also saves resource files of its own
 * (a shape or material in a .tres) refuses before it changes anything and names them; the call is
 * then repeated with those files change-checked, backed up and tracked like any agent write.
 */
export async function editorEdit(ctx: Ctx, method: string, params: Record<string, unknown>): Promise<unknown> {
  let paths: string[] = [];
  for (;;) {
    try {
      if (!paths.length) return await ctx.editor.call(method, params);
      return await ctx.files.viaEditor(paths, () => ctx.editor.call("files.backed_up", { paths, method, params }));
    } catch (error) {
      const missing = error instanceof ToolError ? error.data?.needs_backup : undefined;
      if (!Array.isArray(missing) || !missing.every((path) => typeof path === "string")) throw error;
      const more = missing.filter((path) => !paths.includes(path));
      if (!more.length) throw error;
      paths = [...paths, ...more];
    }
  }
}
