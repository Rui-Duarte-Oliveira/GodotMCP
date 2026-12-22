import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, statSync, utimesSync } from "node:fs";
import { basename, join } from "node:path";
import { payloadRoot } from "../assets.ts";
import { projectEngineFeature } from "../config.ts";
import { ProjectIndex } from "../project/refs.ts";
import type { Ctx } from "../context.ts";
import { headlessImport } from "../editor/launch.ts";
import { fail } from "../errors.ts";
import { getCfg, parseCfg, sectionKeys, setCfg } from "../project/cfg.ts";
import { imageSize } from "../project/fileops.ts";
import { listed } from "../project/fs_helpers.ts";
import { fromLiteral, toLiteral } from "../project/literal.ts";
import { ext, walk, globMatch, globRegex } from "../project/scan.ts";

function importPath(ctx: Ctx, path: string): string {
  const res = ctx.project.normalize(path.replace(/\.import$/, ""));
  if (!existsSync(ctx.project.abs(`${res}.import`))) {
    fail(`${res} has no .import file; it is not an imported asset (or the editor has not imported it yet).`);
  }
  return res;
}

type Choices = Record<string, Record<string, Record<string, string[]>>>;
let options: Choices | undefined;

export function readImport(ctx: Ctx, path: string) {
  const res = importPath(ctx, path);
  const text = ctx.files.read(`${res}.import`);
  return describeImport(ctx, res, text);
}

/** Version of the Godot that imports here: the running editor, else the binary, else what the project names. */
function importVersion(ctx: Ctx): string {
  const running = ctx.editor.readInfo()?.godot_version;
  if (running) return running;
  try {
    return ctx.godotVersion();
  } catch {
    // Reading a text file must work without a Godot binary.
    return projectEngineFeature(ctx.project.root) ?? "";
  }
}

function describeImport(ctx: Ctx, res: string, text: string, literals = sectionKeys(text, "params")) {
  const remap = sectionKeys(text, "remap");
  const params: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(literals)) params[k] = fromLiteral(v);
  const importer = String(fromLiteral(remap.importer ?? '""'));
  options ??= JSON.parse(readFileSync(join(payloadRoot(), "docs-data/import-options.json"), "utf8")) as Choices;
  const hints = options[importVersion(ctx).split(".").slice(0, 2).join(".")]?.[importer] ?? {};
  const choices = Object.fromEntries(Object.entries(hints).filter(([key]) => typeof params[key] === "number"));
  return {
    path: res,
    importer,
    ...(remap.valid === "false" ? { failed: true } : {}),
    ...(Object.keys(choices).length ? { choices } : {}),
    ...(remap.type ? { type: fromLiteral(remap.type) as string } : {}),
    params,
  };
}

/** Every imported asset with its importer (filtered by importer, resource type or path glob/substring). */
export function listImports(
  ctx: Ctx,
  filter: { failed?: boolean; importer?: string; type?: string; pattern?: string },
): Array<{ path: string; importer: string; type?: string }> {
  const out: Array<{ path: string; importer: string; type?: string; failed?: boolean }> = [];
  const glob = filter.pattern && /[*?]/.test(filter.pattern) ? globRegex(filter.pattern) : undefined;
  for (const file of walk(ctx.project, "res://", true)) {
    if (!file.endsWith(".import") || file.startsWith("res://addons/godot_mcp/")) continue;
    const text = readFileSync(ctx.project.abs(file), "utf8");
    const remap = sectionKeys(text, "remap");
    const importer = String(fromLiteral(remap.importer ?? '""'));
    const type = remap.type ? String(fromLiteral(remap.type)) : undefined;
    const path = file.slice(0, -7);
    if (filter.importer && importer !== filter.importer) continue;
    if (filter.type && type !== filter.type) continue;
    if (filter.pattern && !(glob ? globMatch(path, glob) : path.includes(filter.pattern))) continue;
    if (filter.failed && remap.valid !== "false") continue;
    out.push({ path, importer, ...(remap.valid === "false" ? { failed: true } : {}), ...(type ? { type } : {}) });
  }
  return out;
}

/** WAV loop mode names of the "edit/loop_mode" option. */
const WAV_LOOP: Record<string, number> = { detect: 0, disabled: 1, forward: 2, pingpong: 3, backward: 4 };

export async function setLoop(
  ctx: Ctx,
  a: { path: string; value: boolean; mode?: string; begin?: number; end?: number },
): Promise<Record<string, unknown>> {
  const res = importPath(ctx, a.path);
  const info = describeImport(ctx, res, ctx.files.readForEdit(res + ".import"));
  if (info.importer === "wav") {
    const mode = a.value ? (a.mode ?? "forward") : "disabled";
    if (!(mode in WAV_LOOP)) fail(`mode must be one of ${Object.keys(WAV_LOOP).join(", ")}.`);
    const values: Record<string, unknown> = { "edit/loop_mode": WAV_LOOP[mode] };
    if (a.begin !== undefined) values["edit/loop_begin"] = Math.round(a.begin);
    if (a.end !== undefined) values["edit/loop_end"] = Math.round(a.end);
    return setImports(ctx, { path: a.path, values });
  }
  if (info.importer === "oggvorbisstr" || info.importer === "mp3") {
    if (a.mode || a.end !== undefined) fail("Ogg and MP3 loops take only value and begin (loop_offset in seconds).");
    const values = { loop: a.value, ...(a.begin !== undefined ? { loop_offset: a.begin } : {}) };
    return setImports(ctx, { path: a.path, values });
  }
  fail(`${info.path} is imported by "${info.importer}", not as audio (wav, oggvorbisstr, mp3).`);
}

/** Project settings for texture import/filter defaults shown and set by the defaults action. */
export const TEXTURE_SETTINGS = [
  "rendering/textures/canvas_textures/default_texture_filter",
  "rendering/textures/canvas_textures/default_texture_repeat",
  "rendering/textures/default_filters/anisotropic_filtering_level",
  "rendering/textures/default_filters/use_nearest_mipmap_filter",
  "rendering/textures/vram_compression/import_s3tc_bptc",
  "rendering/textures/vram_compression/import_etc2_astc",
  "rendering/textures/lossless_compression/force_png",
];

/** Importer defaults ([importer_defaults] in project.godot) and the texture-related settings. */
export function readDefaults(ctx: Ctx, importer?: string): Record<string, unknown> {
  const text = ctx.project.projectGodotText();
  const importers: Record<string, unknown> = {};
  for (const e of parseCfg(text)) {
    if (e.section !== "importer_defaults" || (importer && e.key !== importer)) continue;
    importers[e.key] = parseDict(e.value);
  }
  const settings: Record<string, unknown> = {};
  for (const key of TEXTURE_SETTINGS) {
    const [section, ...rest] = key.split("/");
    const v = getCfg(text, section!, rest.join("/"));
    if (v !== undefined) settings[key] = fromLiteral(v);
  }
  return { importer_defaults: importers, settings };
}

/** `{ "a": 1, "b": "x" }` literal of Godot's dictionary syntax to a plain object. */
export function parseDict(literal: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const body = literal.trim().replace(/^\{/, "").replace(/\}$/, "");
  for (const m of body.matchAll(/"((?:[^"\\]|\\.)*)"\s*:\s*((?:"(?:[^"\\]|\\.)*"|[A-Z]\w*\([^)]*\)|[^,\n}]+))/g)) {
    out[m[1]!] = fromLiteral(m[2]!.trim());
  }
  return out;
}

export function dictLiteral(values: Record<string, unknown>): string {
  return `{\n${Object.entries(values)
    .map(([k, v]) => `"${k}": ${toLiteral(v)}`)
    .join(",\n")}\n}`;
}

/** Sets project settings through the editor when it runs (it would overwrite the file later). */
export async function setProjectSettings(
  ctx: Ctx,
  settings: Record<string, string | undefined>,
  what: string,
): Promise<void> {
  if (ctx.editor.running) {
    const call = () =>
      ctx.editor.call("project.set", {
        settings: Object.entries(settings).map(([key, value]) => ({ key, value: value ?? null })),
        what,
      });
    // The editor rewrites project.godot on its own, so no changed-since-read check.
    await ctx.files.viaEditor(["res://project.godot"], call, false);
    return;
  }
  let text = ctx.files.read("res://project.godot");
  for (const [key, value] of Object.entries(settings)) {
    const [section, ...rest] = key.split("/");
    text = setCfg(text, section!, rest.join("/"), value);
  }
  await ctx.files.write("res://project.godot", text);
}

export interface ImageInfo {
  path: string;
  width?: number;
  height?: number;
  format: string;
  alpha?: boolean;
  bytes: number;
}

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "svg", "bmp"]);
const PNG_TYPES: Record<number, string> = { 0: "gray", 2: "rgb", 3: "indexed", 4: "gray+alpha", 6: "rgba" };

/** Size, pixel format and whether the image has an alpha channel, from the file header. */
export function imageInfo(ctx: Ctx, path: string): ImageInfo {
  const res = ctx.project.normalize(path);
  const e = ext(res);
  if (!IMAGE_EXTS.has(e)) fail(`${res} is not a PNG, JPEG, WebP, SVG or BMP image.`);
  const bytes = ctx.files.readBytes(res);
  const size = imageSize(bytes, e);
  const info: ImageInfo = { path: res, ...(size ?? {}), format: e === "jpeg" ? "jpg" : e, bytes: bytes.length };
  if (e === "png" && bytes.length > 26) {
    const colorType = bytes[25]!;
    info.format = `png ${PNG_TYPES[colorType] ?? colorType} ${bytes[24]}-bit`;
    info.alpha = colorType === 4 || colorType === 6 || bytes.includes(Buffer.from("tRNS"));
  } else if (e === "jpg" || e === "jpeg") {
    info.alpha = false;
  } else if (e === "webp" && bytes.length > 30) {
    const chunk = bytes.toString("ascii", 12, 16);
    if (chunk === "VP8X") info.alpha = (bytes[20]! & 0x10) !== 0;
    else if (chunk === "VP8L") info.alpha = ((bytes.readUInt32LE(21) >>> 28) & 1) === 1;
    else info.alpha = false;
    info.format = chunk === "VP8L" ? "webp lossless" : chunk === "VP8 " ? "webp lossy" : "webp";
  } else if (e === "bmp" && bytes.length > 30) {
    info.alpha = bytes.readUInt16LE(28) === 32;
  }
  return info;
}

export function imagesIn(ctx: Ctx, dir: string): string[] {
  return walk(ctx.project, dir).filter((p) => IMAGE_EXTS.has(ext(p)) && !p.startsWith("res://addons/godot_mcp/"));
}

interface Selection {
  path?: string;
  paths?: string[];
  pattern?: string;
  importer?: string;
  failed?: boolean;
}

/** New files are candidates for reimport, but only existing sidecars can be edited. */
function selectImports(ctx: Ctx, a: Selection, includeNew: boolean) {
  const paths = [...(a.path ? [a.path] : []), ...(a.paths ?? [])].map((p) =>
    ctx.project.normalize(p.replace(/\.import$/, "")),
  );
  if (!paths.length && !a.pattern && !a.importer && !a.failed)
    fail("Select a file, folder, pattern, importer or failed: true.");
  const selected = new Set<string>();
  const glob = a.pattern && /[*?]/.test(a.pattern) ? globRegex(a.pattern) : undefined;
  const filter = a.importer || a.failed ? new Set(listImports(ctx, a).map((f) => f.path)) : undefined;
  for (const root of paths.length ? paths : ["res://"]) {
    if (!root.startsWith("res://") || !existsSync(ctx.project.abs(root)))
      fail(`Choose an existing project asset instead of ${root}.`);
    const entries = walk(ctx.project, root, !includeNew);
    const sidecars = new Set(entries);
    for (const path of entries) {
      if (/\.(import|uid)$/.test(path)) continue;
      if (path.startsWith("res://addons/godot_mcp/") || (filter && !filter.has(path))) continue;
      if (a.pattern && !(glob ? globMatch(path, glob) : path.includes(a.pattern))) continue;
      if (!includeNew && !sidecars.has(path + ".import")) {
        if (path !== root) continue;
        if (!existsSync(ctx.project.abs(path + ".import")))
          fail(`${path} has no .import file; import a supported asset first.`);
      }
      selected.add(path);
    }
  }
  if (!selected.size) fail("No matching assets; check the paths and filters.");
  return { files: [...selected], named: paths };
}

interface Change extends Selection {
  values?: Record<string, unknown>;
  reimport?: boolean;
  force?: boolean;
  from_importer?: string;
}
interface Failure {
  path: string;
  error: string;
  /** Godot gave the file no .import: nothing imports this type. */
  unsupported?: boolean;
}
interface Result {
  reimported: string[];
  failed?: Failure[];
}

function prepareImports(ctx: Ctx, a: Change) {
  // With values, importer filters the selection. Only a switch uses from_importer.
  const selected = a.path || a.paths?.length || a.pattern || a.failed || a.from_importer;
  const switchTo = !a.values && selected ? a.importer : undefined;
  if (a.from_importer && !switchTo) fail("Use from_importer only when switching to another importer.");
  const importer = a.from_importer ?? (switchTo ? undefined : a.importer);
  const { files } = selectImports(ctx, { ...a, importer }, false);
  const edits: { path: string; asset: string; content: string; base: string; keys: string[] }[] = [];
  const options = Object.entries(a.values ?? {});
  for (const path of files) {
    const file = path + ".import";
    const base = ctx.files.readForEdit(file);
    const params = sectionKeys(base, "params");
    const info = describeImport(ctx, path, base, params);
    let content = base;
    const keys: string[] = [];
    if (switchTo && switchTo !== info.importer) {
      if (a.reimport === false) fail("Switching importer requires a reimport.");
      const uid = getCfg(base, "remap", "uid");
      content = "[remap]\n\nimporter=" + JSON.stringify(switchTo) + "\n" + (uid ? "uid=" + uid + "\n" : "");
      keys.push("importer");
    }
    for (const [key, input] of options) {
      if (!Object.hasOwn(params, key))
        fail(`The ${info.importer} importer has no option "${key}" on ${path}; read the options with get.`);
      const choices = info.choices?.[key];
      let value = input;
      if (choices) {
        if (typeof input === "string" && !/^\d+$/.test(input)) {
          const name = input.toLowerCase();
          value = choices.findIndex((choice) => choice.toLowerCase() === name);
        }
        if ((typeof value !== "number" && typeof value !== "string") || !Object.hasOwn(choices, Number(value)))
          fail(`Choose ${key} from ${choices.join(", ")}.`);
      } else if (
        typeof value === "string" &&
        typeof info.params[key] === "number" &&
        typeof fromLiteral(value) !== "number"
      )
        fail(`${key} takes a number; pass one, as the names of its values are not known for this project's Godot.`);
      const literal = toLiteral(value, params[key]);
      if (literal !== params[key]) {
        content = setCfg(content, "params", key, literal);
        keys.push(key);
      }
    }
    if (keys.length) edits.push({ path: file, content, base, asset: path, keys });
  }
  if (!a.values && !switchTo) fail("Pass values to change import options or choose a replacement importer.");
  if (switchTo && edits.length && !a.force) {
    const changed = new Set(edits.map((edit) => edit.asset));
    const refs = new ProjectIndex(ctx.project).allRefs().filter((r) => changed.has(r.target));
    if (refs.length)
      fail(
        `Changing the importer may break ${[...new Set(refs.map((r) => r.from))].slice(0, 10).join(", ")}; pass force: true to proceed.`,
      );
  }
  return { edits, switchTo };
}

export async function setImports(ctx: Ctx, a: Change) {
  const { edits, switchTo } = prepareImports(ctx, a);
  if (!edits.length) return { changed: [], reimported: [] };
  if (ctx.editor.running) await ctx.editor.connect();
  // The editor's scan would import the assets once before the reimport below does.
  await ctx.files.writeMany(edits, a.reimport === false);

  const changed = (saved: typeof edits) => saved.flatMap((e) => e.keys.map((key) => e.asset + ":" + key));
  if (a.reimport === false) return { changed: changed(edits) };

  const restore = async (undo: typeof edits) => {
    await ctx.files.writeMany(undo.map((e) => ({ path: e.path, content: e.base })));
    return undo.filter((e) => sectionKeys(e.base, "remap").valid !== "false").map((e) => e.asset);
  };
  let result: Result;
  try {
    result = await importBatch(
      ctx,
      edits.map((e) => e.asset),
      switchTo,
    );
  } catch (error) {
    const message = (error as Error).message.replace(/\.?$/, ".");
    // Paused, reloaded or disconnected, the editor goes on importing with the new settings.
    if (ctx.editor.running)
      fail(`${message} The new import settings stay because the editor may still be importing with them.`);
    const old = await restore(edits);
    if (!old.length) throw error;
    // Another import right away would likely fail the same way.
    fail(
      `${message} The old import settings are back; run godot_import reimport on ${listed(old)} to rebuild the assets.`,
    );
  }
  if (!result.failed) return { changed: changed(edits), ...result };

  // Godot may have rebuilt failed assets with the wrong settings.
  const failed = new Set(result.failed.map((f) => f.path));
  const old = await restore(edits.filter((e) => failed.has(e.asset)));
  const stale = old.length ? (await importBatch(ctx, old)).failed : undefined;
  for (const f of result.failed)
    if (stale?.some((s) => s.path === f.path))
      f.error += " Its old import settings are back, but Godot could not rebuild it from them.";
  if (!result.reimported.length) fail(result.failed[0]!.error);
  return { changed: changed(edits.filter((e) => !failed.has(e.asset))), ...result };
}

export async function reimportFiles(ctx: Ctx, paths: string[]) {
  const result = await importBatch(ctx, paths);
  if (!result.reimported.length && result.failed) fail(result.failed[0]!.error);
  return result;
}

/**
 * Reimports a selection, new files included. Which files Godot imports depends on its version and
 * the project's import plugins, so Godot decides; one it leaves alone is a failure only if named.
 */
export async function reimportSelection(ctx: Ctx, a: Selection): Promise<Result> {
  const { files, named } = selectImports(ctx, a, true);
  const result = await importBatch(ctx, files);
  const failed = result.failed?.filter((f) => !f.unsupported || named.includes(f.path));
  if (!result.reimported.length)
    fail(failed?.[0]?.error ?? "Godot imports none of these files; check the paths and filters.");
  return {
    reimported: result.reimported,
    ...(failed?.length ? { failed: failed.map(({ path, error }) => ({ path, error })) } : {}),
  };
}

function invalidate(ctx: Ctx, path: string, sidecar: string) {
  // Godot keys this cache by the source path, independent of the destination extension.
  const id = createHash("md5").update(path).digest("hex");
  const cache = ctx.project.abs(`res://.godot/imported/${basename(path)}-${id}.md5`);
  const hadCache = existsSync(cache);
  rmSync(cache, { force: true });
  // Godot compares whole seconds before it even checks for the missing MD5.
  // An import immediately after another can otherwise match the filesystem cache.
  const previous = statSync(sidecar);
  const next = new Date(Math.max(Date.now(), previous.mtimeMs + 1000));
  utimesSync(sidecar, previous.atime, next);
  return hadCache ? cache : undefined;
}

/** Only resolve existing sidecars. A folder may have thousands of files Godot never imports. */
function importFiles(ctx: Ctx, paths: string[]) {
  const dirs = new Map<string, Set<string>>();
  const files = new Map<string, string>();
  for (const path of paths) {
    const dir = path.slice(0, path.lastIndexOf("/") + 1);
    if (!dirs.has(dir)) dirs.set(dir, new Set(readdirSync(ctx.project.abs(dir))));
    if (dirs.get(dir)!.has(path.slice(dir.length) + ".import")) files.set(path, ctx.project.abs(path + ".import"));
  }
  return files;
}

async function importBatch(ctx: Ctx, paths: string[], expected?: string): Promise<Result> {
  const before = importFiles(ctx, paths);
  const sidecars = [...before.keys()].map((p) => p + ".import");
  const run = async (): Promise<Result> => {
    let errors: string[];
    const caches = new Map<string, string>();
    let completed: Set<string> | undefined;
    let after: Map<string, string>;
    try {
      if (ctx.editor.running) {
        const reply = await ctx.editor.call<{ errors: string[]; completed: string[] }>(
          "import.reimport",
          { paths },
          Infinity,
        );
        errors = reply.errors ?? [];
        completed = new Set(reply.completed);
      } else {
        // Fails without a binary, before any cache is invalidated.
        ctx.godotBin();
        for (const [path, file] of before) {
          const cache = invalidate(ctx, path, file);
          if (cache) caches.set(path, cache);
        }
        const godot = await headlessImport(ctx);
        if (godot.timedOut) fail("Importing took over an hour; start the editor and retry.");
        errors = (godot.stderr + "\n" + godot.stdout).split("\n").filter((l) => /error|failed/i.test(l));
        if (godot.code !== 0) fail(`Godot import exited with ${godot.code}; ${errors[0] ?? "check the import log."}`);
      }
    } finally {
      // A failed import may still have created sidecars that a revert must remove.
      after = importFiles(ctx, paths);
      const created = [...after.keys()].filter((p) => !before.has(p)).map((p) => p + ".import");
      if (created.length) ctx.files.editorWrote(created, null);
    }
    const failed: Failure[] = [];
    const reimported: string[] = [];
    for (const path of paths) {
      const file = after.get(path);
      if (!file) {
        failed.push({ path, error: `Godot did not import ${path}; no importer handles it.`, unsupported: true });
        continue;
      }
      const text = readFileSync(file, "utf8");
      const remap = sectionKeys(text, "remap");
      const importer = fromLiteral(remap.importer ?? '""');
      const outputs = [...(getCfg(text, "deps", "dest_files") ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
      const missing = outputs.find((p) => !existsSync(ctx.project.abs(p)));
      const reason = errors.find((l) => l.includes(path)) ?? (paths.length === 1 ? errors[0] : undefined);
      if (!importer || remap.valid === "false" || missing) {
        failed.push({
          path,
          error: `Could not import ${path}; ${reason ?? (missing ? "missing " + missing : "check the source file and import options.")}`,
        });
      } else if (
        importer !== "keep" &&
        importer !== "skip" &&
        (completed ? !completed.has(path) : caches.has(path) && !existsSync(caches.get(path)!))
      ) {
        failed.push({ path, error: `Godot skipped ${path}; check the import settings and retry.` });
      } else if (expected && expected !== importer) {
        failed.push({
          path,
          error: `Godot used ${importer} for ${path} instead of ${expected}; choose a supported importer.`,
        });
      } else reimported.push(path);
    }
    return { reimported, ...(failed.length ? { failed } : {}) };
  };
  return ctx.files.viaEditor(sidecars, run);
}
