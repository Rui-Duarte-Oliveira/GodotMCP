import { existsSync, readFileSync } from "node:fs";
import { log, type Ctx } from "../context.ts";
import { fail, ToolError } from "../errors.ts";
import type { EditorSaveOptions } from "../project/files.ts";
import { fileHash, listed } from "../project/fs_helpers.ts";

/** Godot can emit scene_saved and clear the dirty flag even when the final rename failed. */
async function saveFailed(ctx: Ctx, paths: string[], play = false): Promise<never> {
  const scenes = paths.filter((path) => /\.(tscn|scn)$/i.test(path));
  if (scenes.length) await ctx.editor.call("files.save_failed", { paths: scenes, play });
  fail(`Godot did not write ${listed(paths)}; check the Output panel and retry.`);
}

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

// A save includes unsaved developer edits. Mark those scenes so revert asks before dropping them.
export async function savingScenes<T extends Record<string, unknown>>(
  ctx: Ctx,
  paths: string[],
  save: () => Promise<T>,
  mode: "single" | "all" | "play" = "single",
): Promise<Omit<T, "others"> & { also_saved?: string[] }> {
  const scenes = paths.filter((path) => /^res:\/\/.+\.(tscn|scn)$/i.test(path));
  const written = (reply: T) => [reply.saved ?? []].flat() as string[];
  // Godot can rewrite clean tabs on play and save_all. Back those up and check for
  // outside changes as usual, but a skipped clean tab has no edit to lose.
  const required =
    mode === "single" || !scenes.length ? scenes : (await ctx.unsavedScenes()).filter((path) => scenes.includes(path));
  const scripts = mode === "play" ? paths.filter((p) => /\.gd$/i.test(p)) : [];
  const files = [...scenes, ...scripts];
  const wrote = ctx.files.prepareEditorSave(files, required);
  const checked = async () => {
    const reply = await save();
    const saved = [...written(reply), ...scripts].filter(wrote);
    if (Array.isArray(reply.others)) ctx.files.savedWithOthers(reply.others.filter((path) => saved.includes(path)));
    const failed = required.filter((path) => !saved.includes(path));
    if (failed.length) await saveFailed(ctx, failed, mode === "play");
    return Array.isArray(reply.saved) ? { ...reply, saved } : reply;
  };
  const { others: _others, ...result } = await savingAlong(ctx, files, checked, false, {
    reported: written,
    verifiedByCaller: true,
    scriptTabs: scripts,
  });
  return result;
}

// Godot also saves cached resources it considers edited, even after just loading sub-resources.
// Copy them before the call so a partial save can still be reverted.
async function savingAlong<T extends Record<string, unknown>>(
  ctx: Ctx,
  paths: string[],
  save: () => Promise<T>,
  checkChanged: boolean | ((path: string) => boolean),
  options: EditorSaveOptions<T> = {},
): Promise<T & { also_saved?: string[] }> {
  const cached = (await ctx.editor.call<string[]>("editor.cached_files")).filter((path) => !paths.includes(path));
  // A pending change made outside MCP does not name its file, so any resource written now may hold
  // it. Revert asks before it drops one of them, so never save without knowing whether there is one.
  const state = await ctx.editor.ping(15000);
  if (!state)
    fail("The editor did not answer, so nothing was saved; save again when godot_status shows it responding.");
  const outside = state.unsaved_action !== undefined;
  const resources = paths.filter((path) => /\.(tres|res)$/i.test(path));
  const recordOthers = async (failed = false) => {
    const also = await recordOtherSaves(ctx, before, failed);
    if (outside) ctx.files.savedWithOthers([...also, ...resources]);
    return also;
  };
  // A scene save can also flush unrelated script tabs. Play already includes them in paths.
  const scripts = paths.some((path) => /\.(tscn|scn)$/i.test(path))
    ? (await ctx.files.unsavedScripts()).filter(
        (path) => path.startsWith("res://") && /\.gd$/i.test(path) && !paths.includes(path),
      )
    : [];
  const wrote = ctx.files.prepareEditorSave(scripts);
  const before = new Map(
    cached.map((path) => [path, existsSync(ctx.project.abs(path)) ? readFileSync(ctx.project.abs(path)) : null]),
  );

  let result: T;
  try {
    result = await ctx.files.viaEditor([...paths, ...scripts], save, checkChanged, {
      ...options,
      scriptTabs: [...(options.scriptTabs ?? []), ...scripts],
    });
  } catch (error) {
    // Files written before the failure stay revertible, but the caller needs the save's own error.
    await recordOthers(true).catch((e: Error) => log(`Could not check the other files of a failed save: ${e.message}`));
    throw error;
  }
  const known = options.reported?.(result) ?? [];
  const also = [...(await recordOthers()), ...scripts.filter(wrote)].filter((path) => !known.includes(path));
  return also.length ? { ...result, also_saved: also } : result;
}

async function recordOtherSaves(ctx: Ctx, before: Map<string, Buffer | null>, failed = false): Promise<string[]> {
  // A concurrent writer can create new files or edit unrelated ones during a save.
  // Only previously cached files can be incidental saves, and only if the editor agrees.
  const paths = [...before]
    .filter(([path, copy]) => {
      const abs = ctx.project.abs(path);
      return copy && existsSync(abs) && !copy.equals(readFileSync(abs));
    })
    .map(([path]) => path);
  // A frozen editor would only add a second timeout. The next save resets its record anyway.
  if (failed && !paths.length) return [];
  // Even an empty list closes this client's record of cache reloads during the save.
  const matches = await ctx.editor.call<Record<string, string>>("resource.matching_files", { paths });
  const also = paths.filter((path) => matches[path] && matches[path] === fileHash(ctx.project.abs(path)));
  for (const path of also) ctx.files.editorWrote([path], before.get(path)!);
  return also;
}

/** Save once per file, after every edit in a batch has succeeded. */
export async function saveFiles(ctx: Ctx, given: string[], overwrite = false) {
  const paths = [...new Set(given.map((p) => ctx.project.normalize(p)))];
  for (const path of paths) {
    if (!existsSync(ctx.project.abs(path))) fail(`Resource ${path} does not exist; create it first.`);
  }
  const scenes = paths.filter((path) => /\.(tscn|scn)$/i.test(path));
  if (scenes.length) await ctx.editor.call("files.check_save", { paths: scenes, overwrite });
  const wrote = ctx.files.prepareEditorSave(paths);
  return savingAlong(
    ctx,
    paths,
    async () => {
      const saved: string[] = [];
      for (const path of paths) {
        try {
          const reply = await ctx.editor.call<{ others?: string[] }>("resource.save", { path, overwrite });
          if (!wrote(path)) await saveFailed(ctx, [path]);
          // A later save may fail, so protect each scene as soon as it has been written.
          if (reply.others?.length) ctx.files.savedWithOthers(reply.others);
        } catch (error) {
          if (!saved.length) throw error;
          fail(`${(error as Error).message} Already saved ${listed(saved)}.`);
        }
        saved.push(path);
      }
      return { saved: paths.length === 1 ? paths[0] : paths };
    },
    (path) => !overwrite && paths.includes(path) && !scenes.includes(path),
    { verifiedByCaller: true },
  );
}

/** `given` as a res:// path, or the scene open in the editor. */
export async function sceneOrCurrent(ctx: Ctx, given?: string): Promise<string> {
  if (given) return ctx.project.normalize(given);
  return (await ctx.editor.call<{ open: string }>("scene.open", {})).open;
}

/** The scene to save. Any agent's read can change the current scene, so a clean one is no safe guess. */
export async function sceneToSave(ctx: Ctx, given?: string): Promise<string> {
  const path = await sceneOrCurrent(ctx, given);
  if (given) return path;
  const unsaved = await ctx.unsavedScenes();
  if (path && unsaved.length && !unsaved.includes(path))
    fail(
      `${path} has no unsaved changes, but ${listed(unsaved)} ${unsaved.length === 1 ? "has" : "have"}; pass scene to say which one to save.`,
    );
  return path;
}

/**
 * Editor params with their resource and scene files spelled as on disk. For another spelling (item.tres for
 * Item.TRES on Windows and macOS) Godot loads a second copy and misses changes in the first.
 */
export function asOnDisk<T extends Record<string, unknown>>(ctx: Ctx, params: T): T {
  const spelled: Record<string, unknown> = { ...params };
  for (const key of ["path", "to", "scene"]) {
    const given = spelled[key];
    if (typeof given === "string" && /\.(tres|res|tscn|scn)$/i.test(given)) spelled[key] = ctx.project.normalize(given);
  }
  return spelled as T;
}

/**
 * Runs an editing editor method or a batch. An edit that also saves resource files of its own
 * (a shape or material in a .tres) refuses before it changes anything and names them; the call is
 * then repeated with those files change-checked, backed up and tracked like any agent write.
 */
export async function editorEdit(ctx: Ctx, method: string, params: Record<string, unknown>): Promise<unknown> {
  params =
    method === "batch" && Array.isArray(params.ops)
      ? { ...params, ops: params.ops.map((op) => ({ ...op, params: asOnDisk(ctx, op.params) })) }
      : asOnDisk(ctx, params);
  // A deferred save runs after the undo step. Catch a stale or read-only target before applying any op.
  const calls: { method: string; params: Record<string, unknown> }[] =
    method === "batch" && Array.isArray(params.ops) ? params.ops : [{ method, params }];
  const targets = calls.flatMap(({ method, params }) =>
    method === "resource.edit" && params.save && typeof params.path === "string"
      ? [ctx.project.normalize(params.path)]
      : [],
  );
  if (targets.length) ctx.files.checkEditorWrite([...new Set(targets)], true);
  const creates = new Set<string>();
  for (const call of calls) {
    if (call.method !== "resource.create" || typeof call.params.path !== "string") continue;
    // The addon resolves a uid and then names the file that needs a backup.
    if (call.params.path.startsWith("uid://")) continue;
    const path = ctx.project.normalize(call.params.path);
    // Let the addon return its usual "already exists" error before requesting a backup.
    if (call.params.replace || !existsSync(ctx.project.abs(path))) creates.add(path);
  }
  const result = await applyEdit(ctx, method, params, [...creates]);
  const edits: Record<string, unknown>[] =
    method === "batch" && Array.isArray(result.results) ? result.results : [result];
  const pending = edits.flatMap((edit) => (typeof edit?._save === "string" ? [{ edit, path: edit._save }] : []));
  if (pending.length) {
    const { also_saved } = await saveFiles(
      ctx,
      pending.map(({ path }) => path),
    );
    for (const { edit } of pending) {
      delete edit._save;
      edit.saved = true;
    }
    if (also_saved) result.also_saved = also_saved;
  }
  return result;
}

async function applyEdit(
  ctx: Ctx,
  method: string,
  params: Record<string, unknown>,
  paths: string[],
): Promise<Record<string, unknown>> {
  for (;;) {
    try {
      if (!paths.length) return await ctx.editor.call(method, params);
      const save = () => ctx.editor.call<Record<string, unknown>>("files.backed_up", { paths, method, params });
      if (method === "editor.dialog") {
        // The resave button overwrites the active scene without returning a saved list.
        const scenes = paths.filter((path) => /\.(tscn|scn)$/i.test(path));
        const wrote = ctx.files.prepareEditorSave(scenes);
        return await savingAlong(
          ctx,
          paths,
          async () => {
            const result = await save();
            const missed = scenes.filter((path) => !wrote(path));
            if (missed.length) await saveFailed(ctx, missed);
            return result;
          },
          false,
        );
      }
      return await ctx.files.viaEditor(paths, save);
    } catch (error) {
      const missing = error instanceof ToolError ? error.data?.needs_backup : undefined;
      if (!Array.isArray(missing) || !missing.every((path) => typeof path === "string")) throw error;
      const more = missing.filter((path) => !paths.includes(path));
      if (!more.length) throw error;
      paths = [...paths, ...more];
    }
  }
}
