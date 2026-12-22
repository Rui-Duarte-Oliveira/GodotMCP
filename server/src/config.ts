import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { fail } from "./errors.ts";

export interface Config {
  /** Godot binary from the config file. */
  godot?: string;
  /** Extra arguments passed to every game run (after `--`). */
  run_args: string[];
  idle_seconds: number;
  allow_exec: boolean;
  toolsets: string[];
  /** Where exports go, relative to the project root unless absolute. */
  export_dir: string;
}

const defaults: Config = {
  run_args: [],
  idle_seconds: 120,
  allow_exec: true,
  toolsets: ["all"],
  export_dir: "build",
};

/** Reads `godot-mcp.json` from the project root (if any) and environment overrides. */
export function loadConfig(projectRoot: string | undefined): Config {
  let file: Partial<Config> = {};
  const path = projectRoot ? join(projectRoot, "godot-mcp.json") : undefined;
  if (path && existsSync(path)) {
    try {
      file = JSON.parse(readFileSync(path, "utf8")) as Partial<Config>;
    } catch {
      fail(`godot-mcp.json in ${projectRoot} is not valid JSON; fix or delete it.`);
    }
  }
  const env = process.env;
  const config: Config = { ...defaults, ...file };
  if (env.GODOT_MCP_IDLE_SECONDS) config.idle_seconds = Number(env.GODOT_MCP_IDLE_SECONDS);
  if (env.GODOT_MCP_ALLOW_EXEC) config.allow_exec = !/^(0|false|no)$/i.test(env.GODOT_MCP_ALLOW_EXEC);
  if (env.GODOT_MCP_TOOLSETS) config.toolsets = env.GODOT_MCP_TOOLSETS.split(",").map((s) => s.trim());
  if (env.GODOT_MCP_EXPORT_DIR) config.export_dir = env.GODOT_MCP_EXPORT_DIR;
  return config;
}

const WINDOWS = process.platform === "win32";
const MACOS = process.platform === "darwin";

/**
 * Where Godot keeps per-user data (its OS::get_data_path): %APPDATA% on Windows, Application Support
 * on macOS (where Godot ignores the XDG variables), the XDG data home on Linux.
 */
export function dataHome(): string {
  if (WINDOWS) return process.env.APPDATA || join(homedir(), "AppData", "Roaming");
  if (MACOS) return join(homedir(), "Library", "Application Support");
  return process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");
}

/** Godot's own folder in dataHome() (export templates, app_userdata); Godot capitalizes it on Windows and macOS. */
export function godotDataDir(): string {
  return join(dataHome(), WINDOWS || MACOS ? "Godot" : "godot");
}

/** Per-user cache: %LOCALAPPDATA% on Windows, ~/Library/Caches on macOS, the XDG cache home on Linux. */
export function cacheHome(): string {
  if (WINDOWS) return process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local");
  if (MACOS) return join(homedir(), "Library", "Caches");
  return process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
}

export function enginesDir(): string {
  return join(dataHome(), "godot-mcp", "engines");
}

/** Version prefix like "4.7" from `config/features` in project.godot, if present. */
export function projectEngineFeature(projectRoot: string): string | undefined {
  try {
    const text = readFileSync(join(projectRoot, "project.godot"), "utf8");
    const m = /config\/features=PackedStringArray\(([^)]*)\)/.exec(text);
    const feature = m?.[1]?.match(/"(\d+\.\d+)"/);
    return feature?.[1];
  } catch {
    return undefined;
  }
}

/** Finds the Godot binary: config file, GODOT_BIN, the engines dir in dataHome(), PATH, on macOS the Applications folders. */
export function findGodot(config: Config, projectRoot: string | undefined): string | undefined {
  if (config.godot) return processBinary(config.godot);
  if (process.env.GODOT_BIN) return processBinary(process.env.GODOT_BIN);
  const feature = projectRoot ? projectEngineFeature(projectRoot) : undefined;
  const dir = enginesDir();
  if (existsSync(dir)) {
    const candidates = godotBinaries(dir, 2).filter((p) => !/mono/i.test(p));
    const matching = feature ? candidates.filter((p) => p.includes(`v${feature}`)) : [];
    const pick = (matching.length ? matching : candidates).sort().reverse()[0];
    if (pick) return pick;
  }
  for (const entry of (process.env.PATH ?? "").split(delimiter)) {
    for (const name of WINDOWS ? ["godot.exe", "godot4.exe"] : ["godot", "godot4"]) {
      const candidate = join(entry, name);
      if (existsSync(candidate)) return processBinary(candidate);
    }
  }
  // An agent app opened from the Dock gets a PATH without Homebrew's folder.
  if (MACOS) {
    for (const app of ["/Applications/Godot.app", join(homedir(), "Applications", "Godot.app")])
      if (existsSync(app)) return processBinary(app);
  }
  return undefined;
}

/** The program inside a macOS `.app` folder. */
export function appExecutable(app: string): string | undefined {
  const dir = join(app, "Contents", "MacOS");
  if (!existsSync(dir)) return undefined;
  return readdirSync(dir)
    .map((name) => join(dir, name))
    .find((file) => statSync(file).isFile() && (statSync(file).mode & 0o111) !== 0);
}

/**
 * On macOS, the program inside `Godot.app`, also when `bin` is a link to it (Homebrew's `godot`).
 * On Windows, the Godot process itself rather than a launcher of it: the `_console.exe` wrapper
 * and Scoop's shim (whose `.shim` file beside it names the real binary) are separate processes, so
 * their pid would match neither editor.json nor the game window.
 */
function processBinary(bin: string): string {
  if (MACOS && existsSync(bin)) return realpathSync(appExecutable(bin) ?? bin);
  if (!WINDOWS) return bin;
  const shim = bin.replace(/\.exe$/i, ".shim");
  const target = existsSync(shim)
    ? /^path\s*=\s*"?([^"\r\n]+)"?/m.exec(readFileSync(shim, "utf8"))?.[1]?.trim()
    : undefined;
  const real = target && existsSync(target) ? target : bin;
  const gui = real.replace(/_console\.exe$/i, ".exe");
  return gui !== real && existsSync(gui) ? gui : real;
}

/** A Godot binary by file name: executable `godot*` on Linux and macOS, `godot*.exe` other than the console wrapper on Windows. */
export function isGodotBinary(name: string, mode: number): boolean {
  if (!/^godot/i.test(name)) return false;
  return WINDOWS ? /\.exe$/i.test(name) && !/_console\.exe$/i.test(name) : (mode & 0o111) !== 0;
}

/** Godot binaries in `dir` and up to `depth` folders below it; a macOS app counts as one file. */
export function godotBinaries(dir: string, depth: number): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full, { throwIfNoEntry: false });
    const program = MACOS && name.endsWith(".app") ? appExecutable(full) : undefined;
    if (program) {
      if (isGodotBinary(basename(program), statSync(program).mode)) out.push(program);
    } else if (st?.isDirectory() && depth > 0) out.push(...godotBinaries(full, depth - 1));
    else if (st?.isFile() && isGodotBinary(name, st.mode)) out.push(full);
  }
  return out;
}

const versionCache = new Map<string, string>();

/** "4.7.2" for a binary, from `godot --version`. */
export function godotVersion(bin: string): string {
  const cached = versionCache.get(bin);
  if (cached) return cached;
  // The version line is what counts: on Windows Godot now and then exits non-zero after printing
  // it, and a first start can be slow while the system checks a freshly unpacked .exe.
  let m: RegExpExecArray | null = null;
  const why: string[] = [];
  for (let attempt = 0; attempt < 2 && !m; attempt++) {
    const run = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 30000 });
    m = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec((run.stdout ?? "").trim());
    // Windows crash codes read best in hex (0xC0000005 is an access violation).
    const code =
      run.status !== null && run.status > 0xffff ? `0x${run.status.toString(16).toUpperCase()}` : String(run.status);
    why.push(run.error ? run.error.message : `exit code ${code}`);
  }
  if (!m)
    fail(
      `Could not read the version of ${bin} (${why.join(", then ")}); check that it is a Godot 4 binary that runs here.`,
    );
  const version = `${m[1]}.${m[2]}.${m[3] ?? "0"}`;
  versionCache.set(bin, version);
  return version;
}

/** Godot omits a zero patch in release filenames and export template folders. */
export function releaseVersion(version: string): string {
  return version.replace(/^(\d+\.\d+)\.0$/, "$1");
}

/** Compares "4.6.1" style versions. */
export function versionAtLeast(version: string, min: string): boolean {
  const a = version.split(".").map(Number);
  const b = min.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return true;
}
