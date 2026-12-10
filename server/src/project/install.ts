import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isSea } from "node:sea";
import { payloadRoot } from "../assets.ts";
import { fail } from "../errors.ts";
import { getCfg, packedStrings, parsePackedStrings, setCfg } from "./cfg.ts";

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

/**
 * Copies the addon into the project (replacing an older copy) and enables the editor plugin and
 * the runtime autoload in project.godot. Returns what was done.
 */
export function installAddon(projectRoot: string): { copied: string; enabled: boolean } {
  const target = join(projectRoot, "addons", ADDON);
  // First: in the program this unpacks, which can fail, and the old copy must survive that.
  const source = addonSource();
  rmSync(target, { recursive: true, force: true });
  cpSync(source, target, { recursive: true });
  const file = join(projectRoot, "project.godot");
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
  return { copied: `res://addons/${ADDON}`, enabled: text !== before };
}

/** `godot-mcp install <project>` */
export async function installCommand(args: string[]): Promise<number> {
  const project = resolve(args[0] ?? process.cwd());
  if (!existsSync(join(project, "project.godot"))) {
    process.stderr.write(`No project.godot in ${project}. Usage: godot-mcp install <project folder>\n`);
    return 1;
  }
  const result = installAddon(project);
  // The program is on no PATH, so agents need its full path (from source, this is node).
  const command = isSea() ? `"${process.execPath}"` : "godot-mcp";
  process.stderr.write(
    `Installed ${result.copied} into ${project}${result.enabled ? " and enabled it" : ""}.\n` +
      'If the editor is open, restart it (or enable "Godot MCP" in Project Settings > Plugins).\n' +
      `Then add the server to your agent, e.g.: claude mcp add godot -- ${command}\n`,
  );
  return 0;
}
