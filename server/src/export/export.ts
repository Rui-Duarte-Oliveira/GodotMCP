/**
 * Exports through the real Godot exporter (so project export plugins run), plus checks for export
 * templates and GDExtension libraries. Output stays inside the configured export directory.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { godotDataDir, releaseVersion } from "../config.ts";
import type { Ctx } from "../context.ts";
import { fail } from "../errors.ts";
import { stripAnsi } from "../godot-text.ts";
import { runToEnd } from "../procs.ts";
import { parseCfg, parsePackedStrings, unquote } from "../project/cfg.ts";
import { realpathOfExisting, within } from "../project/paths.ts";

export interface Preset {
  name: string;
  platform: string;
  runnable: boolean;
  exportPath: string;
  patches: string[];
  options: Record<string, string>;
}

export function readPresets(root: string): Preset[] {
  const file = join(root, "export_presets.cfg");
  if (!existsSync(file)) return [];
  const entries = parseCfg(readFileSync(file, "utf8"));
  const presets = new Map<string, Preset>();
  for (const e of entries) {
    const m = /^preset\.(\d+)(\.options)?$/.exec(e.section);
    if (!m) continue;
    const p = presets.get(m[1]!) ?? {
      name: "",
      platform: "",
      runnable: false,
      exportPath: "",
      patches: [],
      options: {},
    };
    presets.set(m[1]!, p);
    if (m[2]) p.options[e.key] = unquote(e.value) ?? "";
    else if (e.key === "name") p.name = unquote(e.value) ?? "";
    else if (e.key === "platform") p.platform = unquote(e.value) ?? "";
    else if (e.key === "runnable") p.runnable = e.value.trim() === "true";
    else if (e.key === "export_path") p.exportPath = unquote(e.value) ?? "";
    else if (e.key === "patches") p.patches = parsePackedStrings(e.value);
  }
  return [...presets.entries()].sort((a, b) => Number(a[0]) - Number(b[0])).map(([, p]) => p);
}

const HOST_PLATFORM = { win32: "Windows Desktop", darwin: "macOS" }[process.platform as string] ?? "Linux";

export function pickPreset(root: string, name: string | undefined): Preset {
  const presets = readPresets(root);
  if (!presets.length) fail("The project has no export_presets.cfg; add a preset in Project > Export first.");
  if (!name) {
    // A build for this machine is the one that can be run right away.
    const host = presets.filter((p) => p.platform === HOST_PLATFORM);
    if (presets.length === 1) return presets[0]!;
    if (host.length === 1) return host[0]!;
    fail(`Name the preset: ${presets.map((p) => `"${p.name}"`).join(", ")}.`);
  }
  const preset =
    presets.find((p) => p.name === name) ?? presets.find((p) => p.name.toLowerCase() === name.toLowerCase());
  if (!preset) fail(`No export preset "${name}"; presets: ${presets.map((p) => `"${p.name}"`).join(", ")}.`);
  return preset;
}

export function templatesDir(version: string): string {
  return join(godotDataDir(), "export_templates", `${releaseVersion(version)}.stable`);
}

/** Template files the preset needs for a debug and a release export (relative to the templates dir). */
export function templateFiles(preset: Preset): { debug: string[]; release: string[] } {
  const arch = preset.options["binary_format/architecture"] || "x86_64";
  const both = (f: (mode: string) => string[]) => ({ debug: f("debug"), release: f("release") });
  switch (preset.platform) {
    case "Linux":
    case "Linux/X11":
      return both((mode) => [`linux_${mode}.${arch}`]);
    case "Windows Desktop":
      return both((mode) => [`windows_${mode}_${arch}.exe`]);
    case "macOS":
      return both(() => ["macos.zip"]);
    case "Web": {
      const threads = preset.options["variant/thread_support"] === "true" ? "" : "_nothreads";
      const dlink = preset.options["variant/extensions_support"] === "true" ? "_dlink" : "";
      return both((mode) => [`web${dlink}${threads}_${mode}.zip`]);
    }
    case "Android":
      return preset.options["gradle_build/use_gradle_build"] === "true"
        ? both(() => ["android_source.zip"])
        : both((mode) => [`android_${mode}.apk`]);
    case "iOS":
      return both(() => ["ios.zip"]);
    default:
      return { debug: [], release: [] };
  }
}

/** Template files (or custom templates) a preset needs that are not on disk. */
export function missingTemplates(
  root: string,
  version: string,
  p: Preset,
  modes: Array<"debug" | "release">,
): string[] {
  const dir = templatesDir(version);
  const files = templateFiles(p);
  const missing: string[] = [];
  for (const mode of modes) {
    const custom = p.options[`custom_template/${mode}`];
    if (custom) {
      if (!existsSync(isAbsolute(custom) ? custom : join(root, custom))) missing.push(custom);
      continue;
    }
    for (const f of files[mode]) if (!existsSync(join(dir, f)) && !missing.includes(f)) missing.push(f);
  }
  return missing;
}

export function checkTemplates(root: string, version: string): Record<string, unknown> {
  const dir = templatesDir(version);
  const installed = existsSync(dir);
  const presets = readPresets(root).map((p) => {
    const missing = missingTemplates(root, version, p, ["debug", "release"]);
    return { preset: p.name, platform: p.platform, ok: missing.length === 0, ...(missing.length ? { missing } : {}) };
  });
  return { version, dir, installed, presets };
}

const PLATFORM_KEYS: Record<string, string> = {
  Linux: "linux",
  "Linux/X11": "linux",
  "Windows Desktop": "windows",
  macOS: "macos",
  Web: "web",
  Android: "android",
  iOS: "ios",
};

function findFiles(dir: string, suffix: string, depth = 0): string[] {
  const out: string[] = [];
  if (depth > 8) return out;
  for (const name of readdirSync(dir)) {
    if (name.startsWith(".")) continue;
    const full = join(dir, name);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      if (!existsSync(join(full, ".gdignore"))) out.push(...findFiles(full, suffix, depth + 1));
    } else if (name.endsWith(suffix)) out.push(full);
  }
  return out;
}

/**
 * Each .gdextension: are its listed libraries on disk, and does every export preset's platform/arch
 * have a matching library entry (debug and release)?
 */
export function checkGdextensions(root: string): Record<string, unknown> {
  const presets = readPresets(root);
  const extensions = findFiles(root, ".gdextension").map((file) => {
    const res = `res://${relative(root, file).split("\\").join("/")}`;
    const libs: Record<string, string> = {};
    for (const e of parseCfg(readFileSync(file, "utf8")))
      if (e.section === "libraries") libs[e.key.trim()] = unquote(e.value.trim()) ?? "";
    const resolveLib = (p: string) => (p.startsWith("res://") ? join(root, p.slice(6)) : resolve(dirname(file), p));
    const missingFiles = Object.entries(libs)
      .filter(([, p]) => !existsSync(resolveLib(p)))
      .map(([k, p]) => `${k} = ${p}`);
    const uncovered: string[] = [];
    for (const preset of presets) {
      const platform = PLATFORM_KEYS[preset.platform];
      if (!platform) continue;
      const arch =
        preset.options["binary_format/architecture"] || ({ web: "wasm32", macos: "universal" }[platform] ?? "x86_64");
      for (const mode of ["debug", "release"]) {
        // A universal macOS build carries both architectures.
        const archs = arch === "universal" ? [arch, "arm64", "x86_64"] : [arch];
        const fits = [mode, ...archs, "single", "double", "threads", "nothreads"];
        const found = Object.keys(libs).some((key) => {
          const [first, ...tags] = key.split(".");
          return first === platform && tags.every((t) => fits.includes(t));
        });
        if (!found) uncovered.push(`${preset.name} (${platform}.${mode}.${arch})`);
      }
    }
    const ok = missingFiles.length === 0 && uncovered.length === 0;
    return {
      path: res,
      ok,
      libraries: Object.keys(libs).length,
      ...(missingFiles.length ? { missing_files: missingFiles } : {}),
      ...(uncovered.length ? { no_library_for: uncovered } : {}),
    };
  });
  return { extensions, ok: extensions.every((e) => e.ok) };
}

export type ExportMode = "release" | "debug" | "pack" | "patch";

function exportDir(ctx: Ctx): string {
  const dir = ctx.config.export_dir;
  return isAbsolute(dir) ? dir : join(ctx.project.root, dir);
}

function defaultFile(ctx: Ctx, preset: Preset, mode: ExportMode): string {
  const slug = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "game";
  const game = slug(ctx.project.name || basename(ctx.project.root));
  if (mode === "pack") return join(slug(preset.name), `${game}.pck`);
  if (mode === "patch") return join(slug(preset.name), `${game}-patch.pck`);
  if (preset.exportPath) return join(slug(preset.name), basename(preset.exportPath));
  const arch = preset.options["binary_format/architecture"] || "x86_64";
  const ext: Record<string, string> = {
    Linux: `.${arch}`,
    "Windows Desktop": ".exe",
    // Only a Mac can run the app; elsewhere the zip keeps its files executable on the way there.
    macOS: HOST_PLATFORM === "macOS" ? ".app" : ".zip",
    Web: ".html",
    Android: ".apk",
    iOS: ".ipa",
  };
  return join(slug(preset.name), `${preset.platform === "Web" ? "index" : game}${ext[preset.platform] ?? ""}`);
}

/** Lines worth showing from Godot's export output: no banner or progress bars. */
export function exportLog(text: string): string[] {
  return stripAnsi(text)
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() && !/^\[\s*(\d+%|DONE)\s*\]/.test(l.trim()) && !/^Godot Engine v/.test(l))
    .slice(-30);
}

export async function runExport(
  ctx: Ctx,
  mode: ExportMode,
  args: { preset?: string; output?: string; patches?: string[]; timeout?: number },
): Promise<Record<string, unknown>> {
  const root = ctx.project.root;
  const preset = pickPreset(root, args.preset);
  const dir = exportDir(ctx);
  const target = resolve(dir, args.output ?? defaultFile(ctx, preset, mode));
  const rel = relative(dir, target);
  // Resolved too: a symlink below the export directory must not carry the output somewhere else.
  if (rel.startsWith("..") || isAbsolute(rel) || !rel || !within(realpathOfExisting(dir), realpathOfExisting(target))) {
    fail(
      `Export output must stay inside the export directory ${dir}; pass a relative \`output\` like "linux/game.x86_64".`,
    );
  }
  if ((mode === "pack" || mode === "patch") && ![".pck", ".zip"].includes(extname(target))) {
    fail("A pack or patch `output` must end in .pck or .zip.");
  }
  if (mode === "release" || mode === "debug") {
    const missing = missingTemplates(root, ctx.godotVersion(), preset, [mode]);
    if (missing.length) {
      fail(
        `Export templates for Godot ${ctx.godotVersion()} are missing (${missing.join(", ")}); install them in Editor > Manage Export Templates.`,
      );
    }
  }
  mkdirSync(dirname(target), { recursive: true });
  // Keep Godot from importing build output that lands inside the project.
  if (!relative(root, dir).startsWith("..") && !existsSync(join(dir, ".gdignore")))
    writeFileSync(join(dir, ".gdignore"), "", { flag: "wx" });

  const cli = ["--headless", "--path", root, `--export-${mode}`, preset.name, target];
  if (mode === "patch") {
    const patches = (args.patches ?? preset.patches).map((p) =>
      p.startsWith("res://") ? join(root, p.slice(6)) : resolve(dir, p),
    );
    if (!patches.length)
      fail("Pass `patches` (the base .pck files, relative to the export directory) or set them in the preset.");
    for (const p of patches)
      if (!existsSync(p)) fail(`Base pack ${p} does not exist; export it with action "pack" first.`);
    cli.push("--patches", patches.join(","));
  }
  const before = existsSync(target) ? statSync(target).mtimeMs : 0;
  const started = Date.now();
  // The exporter loads editor plugins; ours must not open a second agent endpoint for the project.
  const env = { ...process.env, GODOT_MCP_WORKER: "1" };
  const result = await runToEnd(ctx.godotBin(), cli, { cwd: root, env, timeoutMs: (args.timeout ?? 600) * 1000 });
  const log = exportLog(result.stdout + result.stderr);
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  if (result.timedOut)
    fail(
      `Export timed out after ${args.timeout ?? 600} s; raise \`timeout\` or check the project. Last output: ${log.slice(-3).join(" | ")}`,
    );
  const written = existsSync(target) && statSync(target).mtimeMs > before && statSync(target).size > 0;
  const errors = log.filter((l) => /^(ERROR|SCRIPT ERROR|USER ERROR)/.test(l.trim()));
  if (result.code !== 0 || !written) {
    const why = errors.length ? errors.join(" | ") : log.slice(-5).join(" | ") || `exit code ${result.code}`;
    fail(`Export "${preset.name}" (${mode}) failed: ${why}`);
  }
  const stem = basename(target, extname(target));
  const files = readdirSync(dirname(target))
    .filter((f) => f === basename(target) || f.startsWith(`${stem}.`))
    .map((f) => ({
      file: slashes(relative(root, join(dirname(target), f))),
      bytes: sizeOf(join(dirname(target), f)),
    }));
  return {
    preset: preset.name,
    mode,
    output: slashes(relative(root, target)),
    files,
    seconds,
    ...(log.length ? { log } : {}),
  };
}

/** Bytes of a file, or of everything in a folder (a macOS `.app`). */
function sizeOf(path: string): number {
  if (!statSync(path).isDirectory()) return statSync(path).size;
  return readdirSync(path).reduce((sum, name) => sum + sizeOf(join(path, name)), 0);
}

function slashes(path: string): string {
  return path.split(sep).join("/");
}
