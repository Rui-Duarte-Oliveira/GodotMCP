import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { isSea } from "node:sea";
import { payloadRoot } from "../assets.ts";
import { versionAtLeast } from "../config.ts";
import type { EditorInfo } from "../editor/client.ts";
import { fail } from "../errors.ts";
import { VERSION } from "../version.ts";
import { getCfg, packedStrings, parsePackedStrings, setCfg } from "./cfg.ts";
import { Project } from "./paths.ts";

export const ADDON = "godot_mcp";
export const PLUGIN_CFG = `res://addons/${ADDON}/plugin.cfg`;
export const AUTOLOAD_NAME = "McpRuntime";
export const AUTOLOAD_PATH = `*res://addons/${ADDON}/runtime/runtime.gd`;

export function addonSource(): string {
  return join(payloadRoot(), "addons", ADDON);
}

/**
 * What of the addon the project has: its files, the editor plugin enabled and the McpRuntime
 * autoload (games need it to answer) in project.godot. A stash or branch switch can drop the
 * project.godot lines while the files stay.
 */
export function addonState(projectRoot: string): { files: boolean; plugin: boolean; autoload: boolean } {
  const text = readFileSync(join(projectRoot, "project.godot"), "utf8");
  return {
    files: existsSync(join(projectRoot, "addons", ADDON, "plugin.cfg")),
    plugin: parsePackedStrings(getCfg(text, "editor_plugins", "enabled")).includes(PLUGIN_CFG),
    autoload: getCfg(text, "autoload", AUTOLOAD_NAME) !== undefined,
  };
}

/** The addon's files are there and its editor plugin is enabled. */
export function addonInstalled(projectRoot: string): boolean {
  const state = addonState(projectRoot);
  return state.files && state.plugin;
}

/** Fails before a game start that could never answer: no McpRuntime autoload, or no addon files. */
export function assertRuntimeInstalled(projectRoot: string): void {
  const state = addonState(projectRoot);
  if (!state.autoload || !state.files) {
    const missing = !state.autoload
      ? `project.godot has no ${AUTOLOAD_NAME} autoload`
      : `res://addons/${ADDON} is missing`;
    fail(
      `${missing}, so the game's runtime helper cannot answer; run godot_project {action: "install_addon"}, then start again.`,
    );
  }
}

/** The addon's files under `dir` by relative path. */
function addonFiles(dir: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const abs = join(at, entry.name);
      if (entry.isSymbolicLink()) fail(`Replace the link at ${abs} with a local copy before updating the addon.`);
      if (entry.isDirectory()) walk(abs);
      else out.set(relative(dir, abs).split(sep).join("/"), readFileSync(abs));
    }
  };
  if (existsSync(dir)) walk(dir);
  return out;
}

function sameFiles(a: Map<string, Buffer>, b: Map<string, Buffer>): boolean {
  return a.size === b.size && [...a].every(([rel, bytes]) => b.get(rel)?.equals(bytes) === true);
}

/** The version in an addon copy's plugin.cfg. */
function addonVersion(dir: string): string {
  const cfg = join(dir, "plugin.cfg");
  return (existsSync(cfg) && /^version="([^"]*)"/m.exec(readFileSync(cfg, "utf8"))?.[1]) || "unknown";
}

/** Whether an addon version is newer than this server (a teammate already updated the project). */
const isNewer = (version: string) => version !== VERSION && versionAtLeast(version, VERSION);

/** A linked folder would make the backup another link to the files we are about to replace. */
function localPath(project: Project, path: string): string {
  const abs = project.abs(path);
  if (lstatSync(abs, { throwIfNoEntry: false })?.isSymbolicLink())
    fail(`Replace the link at ${path} with a local copy before updating the addon.`);
  return abs;
}

/** Reserve the directory before copying so concurrent starts cannot reuse a backup. */
function backupAddon(project: Project, target: string, version: string): string {
  const base = `.godot/mcp/addon-${version.replace(/[^\w.-]/g, "_").slice(0, 80)}`;
  localPath(project, ".godot");
  mkdirSync(localPath(project, ".godot/mcp"), { recursive: true });
  for (let i = 1; ; i++) {
    const path = i === 1 ? base : `${base}-${i}`;
    const backup = project.abs(path);
    try {
      mkdirSync(backup);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
    // The reserved directory already exists. Require each entry inside it to be new.
    for (const name of readdirSync(target))
      cpSync(join(target, name), join(backup, name), { recursive: true, force: false, errorOnExist: true });
    return path;
  }
}

/** Supply stable sidecars for new scripts. Existing projects may already refer to their own UIDs. */
function syncAddon(project: Project, keepNewer = false): { from: string; backup: string } | undefined {
  localPath(project, "addons");
  const target = localPath(project, `addons/${ADDON}`);
  // First: in the program this unpacks, which can fail, and the old copy must survive that.
  const source = addonSource();
  const wanted = addonFiles(source);
  const had = addonFiles(target);
  for (const [rel, bytes] of had) {
    if (rel.endsWith(".uid") && wanted.has(rel)) wanted.set(rel, bytes);
  }
  if (!had.size) {
    cpSync(source, target, { recursive: true });
    return undefined;
  }
  if (sameFiles(had, wanted)) return undefined;
  const old = addonVersion(target);
  if (keepNewer && isNewer(old)) return undefined;
  const backup = backupAddon(project, target, old);
  for (const rel of had.keys()) if (!wanted.has(rel)) rmSync(join(target, rel), { force: true });
  for (const [rel, bytes] of wanted) {
    if (had.get(rel)?.equals(bytes)) continue;
    mkdirSync(dirname(join(target, rel)), { recursive: true });
    writeFileSync(join(target, rel), bytes);
  }
  return { from: old, backup };
}

/** "from 3.1.0 to 3.1.1", or for the same version with other files (a local edit, a dev build) "3.1.1, whose files differed". */
function updateWords(from: string): string {
  const to = addonVersion(addonSource());
  return from === to ? `(${to}, whose files differed)` : `from ${from} to ${to}`;
}

/** The editor that was open when updateAddon replaced the addon under it. */
let outdatedEditor: number | undefined;

/**
 * When the server starts or opens a project: one that has the addon gets the program's copy when its
 * own differs (an update of the program), unless that one is newer. A project without the addon is left
 * alone; install adds it.
 */
export function updateAddon(
  projectRoot: string,
  editorPid: number | undefined,
): { updated_from: string; backup: string } | undefined {
  if (!existsSync(join(projectRoot, "addons", ADDON, "plugin.cfg"))) return undefined;
  try {
    const update = syncAddon(new Project(projectRoot), true);
    if (!update) return undefined;
    const { from, backup } = update;
    outdatedEditor = editorPid;
    process.stderr.write(
      `godot-mcp: updated res://addons/${ADDON} ${updateWords(from)}; the old copy is in ${backup}.\n`,
    );
    return { updated_from: from, backup };
  } catch (error) {
    process.stderr.write(`godot-mcp: could not update res://addons/${ADDON}: ${(error as Error).message}\n`);
    return undefined;
  }
}

/** What to do when this server, the project's addon and the one its open editor loaded differ in version. */
export function addonNote(
  projectRoot: string,
  editor: EditorInfo | undefined,
): { version?: string; loaded?: string; hint: string } | undefined {
  const version = addonVersion(join(projectRoot, "addons", ADDON));
  if (version !== VERSION) {
    const hint = isNewer(version)
      ? "The project's addon is newer than this server; update the godot-mcp program, then reconnect the MCP server."
      : "The project's addon is older than this server; reconnect the MCP server or run `godot-mcp install <project>`, then restart the editor.";
    return { version, hint };
  }
  if (!editor || (editor.addon_version === version && editor.pid !== outdatedEditor)) return undefined;
  return {
    loaded: editor.addon_version ?? "an older version",
    hint: 'The open editor still runs the addon it loaded before an update; call godot_editor {action: "restart"}.',
  };
}

/**
 * Copies the addon into the project (replacing an older copy, backed up when it differed) and
 * enables the editor plugin and the runtime autoload in project.godot. `keepNewer` leaves the files
 * of an addon newer than this server alone. Returns what was done.
 */
export function installAddon(
  projectRoot: string,
  keepNewer = false,
): {
  copied: string;
  enabled: boolean;
  updated_from?: string;
  backup?: string;
} {
  const project = new Project(projectRoot);
  const file = localPath(project, "project.godot");
  const update = syncAddon(project, keepNewer);
  let text = readFileSync(file, "utf8");
  const before = text;
  const plugins = parsePackedStrings(getCfg(text, "editor_plugins", "enabled"));
  if (!plugins.includes(PLUGIN_CFG)) {
    text = setCfg(text, "editor_plugins", "enabled", packedStrings([...plugins, PLUGIN_CFG]));
  }
  if (getCfg(text, "autoload", AUTOLOAD_NAME) === undefined) {
    text = setCfg(text, "autoload", AUTOLOAD_NAME, JSON.stringify(AUTOLOAD_PATH));
  }
  if (text !== before) writeFileSync(file, text);
  return {
    copied: `res://addons/${ADDON}`,
    enabled: text !== before,
    ...(update ? { updated_from: update.from, backup: update.backup } : {}),
  };
}

/** `godot-mcp install <project>` */
export async function installCommand(args: string[]): Promise<number> {
  const project = resolve(args[0] ?? process.cwd());
  if (!existsSync(join(project, "project.godot"))) {
    process.stderr.write(`No project.godot in ${project}. Usage: godot-mcp install <project folder>\n`);
    return 1;
  }
  const result = installAddon(project);
  if (result.updated_from !== undefined)
    process.stderr.write(`Updated ${updateWords(result.updated_from)}; the old copy is in ${result.backup}.\n`);
  // The program is on no PATH, so agents need its full path (from source, this is node).
  const command = isSea() ? `"${process.execPath}"` : "godot-mcp";
  process.stderr.write(
    `Installed ${result.copied} into ${project}${result.enabled ? " and enabled it" : ""}.\n` +
      'If the editor is open, restart it (or enable "Godot MCP" in Project Settings > Plugins).\n' +
      `Then add the server to your agent, e.g.: claude mcp add godot -- ${command}\n`,
  );
  return 0;
}
