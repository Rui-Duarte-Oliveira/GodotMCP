/** One property on many nodes: in one scene (live, one undo step) or across scene files. */
import { existsSync, readFileSync, rmSync } from "node:fs";
import type { Ctx } from "../context.ts";
import { fail, ToolError } from "../errors.ts";
import { projectFiles } from "./tscn.ts";

export interface SetManyArgs {
  scene?: string;
  type?: string;
  name?: string;
  group?: string;
  /** Script path substring or class_name. */
  path?: string;
  property: string;
  value: unknown;
  dry_run?: boolean;
}

interface SceneResult {
  matched: number;
  changed: number;
  nodes?: string[];
  skipped?: string[];
  file?: string;
}

/** res:// scenes named by a comma list of paths and globs (`*` within a folder, `**` across). */
export function expandScenes(ctx: Ctx, spec: string): string[] {
  const all = projectFiles(ctx.project.root, [".tscn", ".scn"]);
  const out = new Set<string>();
  for (const part of spec
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)) {
    if (/[*?]/.test(part)) {
      const pattern = part.startsWith("res://") ? part : `res://${part.replace(/^\//, "")}`;
      const body = pattern
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*\*\//g, "\u0001")
        .replace(/\*\*/g, "\u0002")
        .replace(/\*/g, "[^/]*")
        .replace(/\?/g, "[^/]")
        .replace(/\u0001/g, "(?:.*/)?")
        .replace(/\u0002/g, ".*");
      const re = new RegExp(`^${body}$`);
      for (const file of all) if (re.test(file)) out.add(file);
    } else {
      const path = ctx.project.normalize(part);
      if (!existsSync(ctx.project.abs(path))) fail(`Scene ${path} does not exist.`);
      out.add(path);
    }
  }
  if (!out.size) fail(`No scene matches "${spec}"; use paths or globs like res://levels/*.tscn.`);
  return [...out].sort();
}

/** Keeps the scene's own uid in the header of text Godot saved under another path. */
function withUid(text: string, original: string): string {
  const uid = /^\[gd_scene[^\]]*?\suid="([^"]*)"/m.exec(original)?.[1];
  return text.replace(/^\[gd_scene([^\]]*)\]/m, (_m, attrs: string) => {
    const rest = attrs.replace(/\suid="[^"]*"/, "");
    return `[gd_scene${rest}${uid ? ` uid="${uid}"` : ""}]`;
  });
}

export async function setMany(ctx: Ctx, args: SetManyArgs) {
  const { scene: scenes, dry_run, path: script, ...filters } = args;
  const rest = { ...filters, ...(script ? { script } : {}) };
  if (!scenes || !/[*?,]/.test(scenes)) {
    return ctx.editor.call<SceneResult>("node.set_many", {
      ...rest,
      ...(scenes ? { scene: scenes } : {}),
      dry_run: dry_run ?? false,
    });
  }
  const preview = dry_run ?? true;
  const open = new Set((await ctx.editor.call<Array<{ path: string }>>("editor.open_scenes")).map((s) => s.path));
  const rows: Array<Record<string, unknown>> = [];
  let total = 0;
  const paths = expandScenes(ctx, scenes);
  for (const path of paths) {
    try {
      let result: SceneResult;
      if (open.has(path)) {
        result = await ctx.editor.call<SceneResult>("node.set_many", { ...rest, scene: path, dry_run: preview });
      } else {
        const original = ctx.files.readBytesForEdit(path);
        const binary = path.toLowerCase().endsWith(".scn");
        const magic = original.toString("latin1", 0, 4);
        result = await ctx.editor.call<SceneResult>("node.set_many_file", {
          ...rest,
          scene: path,
          dry_run: preview,
          ...(binary ? { compressed: magic === "RSCC" } : {}),
        });
        if (result.file) {
          const saved = readFileSync(result.file);
          rmSync(result.file, { force: true });
          delete result.file;
          // An editor still running an older addon returns text even for a binary scene.
          if (binary && saved.toString("latin1", 0, 4) !== magic)
            fail(`The addon saved ${path} in a different format; restart the editor with the updated addon.`);
          await ctx.files.write(path, binary ? saved : withUid(saved.toString("utf8"), original.toString("utf8")));
        }
      }
      total += result.changed;
      if (result.matched)
        rows.push({ scene: path, ...result, ...(open.has(path) && !preview && result.changed ? { live: true } : {}) });
    } catch (error) {
      if (!(error instanceof ToolError)) throw error;
      rows.push({ scene: path, error: error.message });
    }
  }
  return { dry_run: preview, searched: paths.length, changed: total, scenes: rows };
}
