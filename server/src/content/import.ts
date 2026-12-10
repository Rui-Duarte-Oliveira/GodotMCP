import { existsSync, readFileSync, statSync } from "node:fs";
import type { Ctx } from "../context.ts";
import { fail } from "../errors.ts";
import { getCfg, parseCfg, sectionKeys, setCfg } from "../project/cfg.ts";
import { imageSize } from "../project/fileops.ts";
import { fromLiteral, toLiteral } from "../project/literal.ts";
import { runToEnd } from "../procs.ts";
import { ext, walk } from "../project/scan.ts";

export interface ImportInfo {
  importer: string;
  type?: string;
  params: Record<string, unknown>;
}

function importPath(ctx: Ctx, path: string): string {
  const res = ctx.project.normalize(path.replace(/\.import$/, ""));
  if (!existsSync(ctx.project.abs(`${res}.import`))) {
    fail(`${res} has no .import file; it is not an imported asset (or the editor has not imported it yet).`);
  }
  return res;
}

export function readImport(ctx: Ctx, path: string): ImportInfo & { path: string } {
  const res = importPath(ctx, path);
  const text = ctx.files.read(`${res}.import`);
  const remap = sectionKeys(text, "remap");
  const params: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(sectionKeys(text, "params"))) params[k] = fromLiteral(v);
  return {
    path: res,
    importer: fromLiteral(remap.importer ?? '""') as string,
    ...(remap.type ? { type: fromLiteral(remap.type) as string } : {}),
    params,
  };
}

/** Writes import params (only keys the importer already has) and reimports. */
export async function setImport(
  ctx: Ctx,
  path: string,
  values: Record<string, unknown>,
  reimport = true,
): Promise<Record<string, unknown>> {
  const res = importPath(ctx, path);
  const file = `${res}.import`;
  let text = ctx.files.read(file);
  const current = sectionKeys(text, "params");
  const changed: string[] = [];
  for (const [key, value] of Object.entries(values)) {
    if (!(key in current)) {
      fail(
        `The ${fromLiteral(getCfg(text, "remap", "importer") ?? '""')} importer has no option "${key}"; read the options with the get action.`,
      );
    }
    const literal = toLiteral(value, current[key]);
    if (literal !== current[key]) {
      text = setCfg(text, "params", key, literal);
      changed.push(key);
    }
  }
  if (!changed.length) return { changed: [], reimported: [] };
  await ctx.files.write(file, text);
  return {
    changed: changed.map((k) => `${res}:${k}`),
    ...(reimport ? await reimportFiles(ctx, [res]) : { reimported: [] }),
  };
}

function destFiles(ctx: Ctx, res: string): string[] {
  const text = readFileSync(ctx.project.abs(`${res}.import`), "utf8");
  return [...(getCfg(text, "deps", "dest_files") ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
}

function newestDest(ctx: Ctx, res: string): number {
  let newest = 0;
  for (const d of destFiles(ctx, res)) {
    const abs = ctx.project.abs(d);
    if (existsSync(abs)) newest = Math.max(newest, statSync(abs).mtimeMs);
  }
  return newest;
}

/**
 * Reimports and waits until done: in the editor (EditorFileSystem.reimport_files, then until it is
 * idle) or, without an editor, with `godot --headless --import`. Fails if an output was not rewritten.
 */
export async function reimportFiles(ctx: Ctx, paths: string[]): Promise<{ reimported: string[] }> {
  const files = paths.map((p) => importPath(ctx, p));
  const before = new Map(files.map((f) => [f, newestDest(ctx, f)]));
  if (ctx.editor.connected) {
    await ctx.editor.call("import.reimport", { paths: files }, 600000);
  } else {
    const run = await runToEnd(ctx.godotBin(), ["--headless", "--import", "--path", ctx.project.root], {
      cwd: ctx.project.root,
      env: { ...process.env, GODOT_MCP_WORKER: "1" },
      timeoutMs: 600000,
    });
    if (run.timedOut) fail("Importing took over 10 minutes; start the editor and retry.");
  }
  const stale = files.filter((f) => destFiles(ctx, f).length > 0 && newestDest(ctx, f) <= before.get(f)!);
  if (stale.length) fail(`Reimport did not rewrite ${stale.join(", ")}; check the editor Output for import errors.`);
  for (const f of files) ctx.files.remember(`${f}.import`);
  return { reimported: files };
}

/** Every imported asset with its importer (filtered by importer, resource type or path glob/substring). */
export function listImports(
  ctx: Ctx,
  filter: { importer?: string; type?: string; pattern?: string },
): Array<{ path: string; importer: string; type?: string }> {
  const out: Array<{ path: string; importer: string; type?: string }> = [];
  for (const file of walk(ctx.project, "res://", true)) {
    if (!file.endsWith(".import") || file.startsWith("res://addons/godot_mcp/")) continue;
    const text = readFileSync(ctx.project.abs(file), "utf8");
    const remap = sectionKeys(text, "remap");
    const importer = String(fromLiteral(remap.importer ?? '""'));
    const type = remap.type ? String(fromLiteral(remap.type)) : undefined;
    const path = file.slice(0, -7);
    if (filter.importer && importer !== filter.importer) continue;
    if (filter.type && type !== filter.type) continue;
    if (filter.pattern && !path.includes(filter.pattern)) continue;
    out.push({ path, importer, ...(type ? { type } : {}) });
  }
  return out;
}

/** WAV loop mode names of the "edit/loop_mode" option. */
const WAV_LOOP: Record<string, number> = { detect: 0, disabled: 1, forward: 2, pingpong: 3, backward: 4 };

export async function setLoop(
  ctx: Ctx,
  a: { path: string; value: boolean; mode?: string; begin?: number; end?: number },
): Promise<Record<string, unknown>> {
  const info = readImport(ctx, a.path);
  if (info.importer === "wav") {
    const mode = a.value ? (a.mode ?? "forward") : "disabled";
    if (!(mode in WAV_LOOP)) fail(`mode must be one of ${Object.keys(WAV_LOOP).join(", ")}.`);
    const values: Record<string, unknown> = { "edit/loop_mode": WAV_LOOP[mode] };
    if (a.begin !== undefined) values["edit/loop_begin"] = Math.round(a.begin);
    if (a.end !== undefined) values["edit/loop_end"] = Math.round(a.end);
    return setImport(ctx, a.path, values);
  }
  if (info.importer === "oggvorbisstr" || info.importer === "mp3") {
    if (a.mode || a.end !== undefined) fail("Ogg and MP3 loops take only value and begin (loop_offset in seconds).");
    return setImport(ctx, a.path, { loop: a.value, ...(a.begin !== undefined ? { loop_offset: a.begin } : {}) });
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
  if (ctx.editor.connected) {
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
