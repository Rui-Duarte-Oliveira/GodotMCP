import { type Dirent, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import type { Ctx } from "../context.ts";
import { fail } from "../errors.ts";
import { getCfg, packedStrings, parseCfg, parsePackedStrings, sectionKeys, setCfg } from "./cfg.ts";
import { actionLiteral, eventLiteral, eventText, parseAction } from "./inputs.ts";
import { ADDON, addonSource, AUTOLOAD_NAME, AUTOLOAD_PATH, installAddon, PLUGIN_CFG, updateAddon } from "./install.ts";
import { fromLiteral, godotString, toLiteral, unquoteGodot } from "./literal.ts";
import { outline } from "./gdscript.ts";
import { newUid, ProjectIndex } from "./refs.ts";

const PROJECT = "res://project.godot";
const PRESETS = "res://export_presets.cfg";

/** True when an editor for this project is running; connects to it so writes go through it. */
export async function liveEditor(ctx: Ctx): Promise<boolean> {
  if (ctx.editor.connected) return true;
  if (!ctx.editor.readInfo()) return false;
  try {
    await ctx.editor.connect();
    return true;
  } catch {
    return false;
  }
}

/** "display/window/size/viewport_width" → ["display", "window/size/viewport_width"]. */
export function splitKey(key: string): [string, string] {
  const slash = key.indexOf("/");
  return slash < 0 ? ["", key] : [key.slice(0, slash), key.slice(slash + 1)];
}

function projectText(ctx: Ctx): string {
  return ctx.files.read(PROJECT);
}

function stored(text: string, key: string): string | undefined {
  const [section, name] = splitKey(key);
  return getCfg(text, section, name);
}

/**
 * Changes project.godot. With a running editor the change goes through ProjectSettings (one undo
 * step, saved by the editor) so the editor never writes stale settings back; otherwise the file is
 * edited directly. `literal: undefined` erases the key.
 */
async function change(ctx: Ctx, changes: Array<{ key: string; literal?: string }>, what: string): Promise<void> {
  if (await liveEditor(ctx)) {
    await ctx.files.viaEditor(
      [PROJECT],
      () =>
        ctx.editor.call("project.set", {
          what,
          settings: changes.map((c) => ({ key: c.key, value: c.literal ?? null })),
        }),
      false,
    );
    return;
  }
  let text = projectText(ctx);
  for (const c of changes) {
    const [section, name] = splitKey(c.key);
    text = setCfg(text, section, name, c.literal);
  }
  await ctx.files.write(PROJECT, text);
}

export async function info(ctx: Ctx): Promise<Record<string, unknown>> {
  const text = projectText(ctx);
  const features = parsePackedStrings(getCfg(text, "application", "config/features"));
  const presets = existsSync(ctx.project.abs(PRESETS)) ? listPresets(ctx).map((p) => p.name) : [];
  const width = getCfg(text, "display", "window/size/viewport_width");
  const height = getCfg(text, "display", "window/size/viewport_height");
  return {
    name: ctx.project.name,
    main_scene: unquoteGodot(getCfg(text, "application", "run/main_scene") ?? '""') || null,
    engine: features.find((f) => /^\d+\.\d+$/.test(f)) ?? null,
    features,
    renderer: unquoteGodot(getCfg(text, "rendering", "renderer/rendering_method") ?? '"forward_plus"'),
    window: `${width ?? 1152}x${height ?? 648}`,
    autoloads: autoloads(ctx, text),
    plugins: parsePackedStrings(getCfg(text, "editor_plugins", "enabled")).map(pluginName),
    inputs: Object.keys(sectionKeys(text, "input")).length,
    presets,
    editor: ctx.editor.connected,
  };
}

export async function getSetting(ctx: Ctx, key: string): Promise<Record<string, unknown>> {
  if (await liveEditor(ctx)) return ctx.editor.call("project.get", { key });
  const literal = stored(projectText(ctx), key);
  return literal === undefined ? { key, value: null, set: false } : { key, value: fromLiteral(literal) };
}

export async function setSetting(ctx: Ctx, key: string, value: unknown): Promise<Record<string, unknown>> {
  if (!/^[\w.-]+(\/[\w.@-]+)+$/.test(key))
    fail(`"${key}" is not a setting path; use "section/name" like "display/window/size/viewport_width".`);
  const current = stored(projectText(ctx), key);
  await change(ctx, [{ key, literal: value === null ? undefined : toLiteral(value, current) }], `set ${key}`);
  return { changed: [key], value: value === null ? null : fromLiteral(toLiteral(value, current)) };
}

export function listSettings(
  ctx: Ctx,
  section: string | undefined,
  limit: number,
  offset: number,
): Record<string, unknown> {
  const prefix = section?.replace(/\/$/, "");
  const all: Record<string, unknown> = {};
  for (const e of parseCfg(projectText(ctx))) {
    const key = e.section ? `${e.section}/${e.key}` : e.key;
    if (prefix && key !== prefix && !key.startsWith(`${prefix}/`)) continue;
    if (!prefix && e.section === "input") continue;
    all[key] = e.section === "input" ? `${parseAction(e.value).events.length} events` : fromLiteral(e.value);
  }
  const keys = Object.keys(all);
  const settings = Object.fromEntries(keys.slice(offset, offset + limit).map((k) => [k, all[k]]));
  return { settings, total: keys.length, ...(keys.length > offset + limit ? { next_offset: offset + limit } : {}) };
}

// Input actions --------------------------------------------------------------------------------

export function listInputs(ctx: Ctx, name?: string): Record<string, unknown> {
  const actions = sectionKeys(projectText(ctx), "input");
  if (name !== undefined) {
    if (!(name in actions))
      fail(`Input action "${name}" does not exist; list them with godot_project {action: "inputs"}.`);
    const a = parseAction(actions[name]!);
    return { name, deadzone: a.deadzone, events: a.events.map(eventText) };
  }
  return {
    actions: Object.fromEntries(Object.entries(actions).map(([k, v]) => [k, parseAction(v).events.map(eventText)])),
  };
}

export async function addInput(
  ctx: Ctx,
  name: string,
  events: string[],
  deadzone?: number,
): Promise<Record<string, unknown>> {
  if (!/^[^\s"=[\]]+$/.test(name)) fail(`"${name}" is not a valid action name; use letters, digits and underscores.`);
  const current = sectionKeys(projectText(ctx), "input")[name];
  const action = current ? parseAction(current) : { deadzone: 0.2, events: [] };
  if (deadzone !== undefined) action.deadzone = deadzone;
  const have = new Set(action.events.map(eventText));
  for (const literal of events.map(eventLiteral)) {
    if (!have.has(eventText(literal))) action.events.push(literal);
    have.add(eventText(literal));
  }
  await change(ctx, [{ key: `input/${name}`, literal: actionLiteral(action) }], `input ${name}`);
  return { changed: [`input/${name}`], events: action.events.map(eventText), ...(current ? {} : { created: true }) };
}

export async function removeInput(ctx: Ctx, name: string, events?: string[]): Promise<Record<string, unknown>> {
  const current = sectionKeys(projectText(ctx), "input")[name];
  if (!current) fail(`Input action "${name}" does not exist; list them with godot_project {action: "inputs"}.`);
  if (!events?.length) {
    await change(ctx, [{ key: `input/${name}` }], `remove input ${name}`);
    return { removed: [`input/${name}`] };
  }
  const action = parseAction(current);
  const drop = new Set(events.map((e) => eventText(eventLiteral(e))));
  const missing = [...drop].filter((t) => !action.events.some((e) => eventText(e) === t));
  if (missing.length)
    fail(
      `Action "${name}" has no event ${missing.join(", ")}; it has ${action.events.map(eventText).join(", ") || "none"}.`,
    );
  action.events = action.events.filter((e) => !drop.has(eventText(e)));
  await change(ctx, [{ key: `input/${name}`, literal: actionLiteral(action) }], `input ${name}`);
  return { changed: [`input/${name}`], events: action.events.map(eventText) };
}

// Autoloads ------------------------------------------------------------------------------------

/** name → res:// path (Godot 4.6+ stores uid:// paths; those are resolved). */
function autoloads(ctx: Ctx, text: string): Record<string, string> {
  const out: Record<string, string> = {};
  let index: ProjectIndex | undefined;
  for (const [name, value] of Object.entries(sectionKeys(text, "autoload"))) {
    const raw = unquoteGodot(value);
    let path = raw.replace(/^\*/, "");
    if (path.startsWith("uid://"))
      path = (index ??= new ProjectIndex(ctx.project)).resolve(path) ?? `${path} (unknown uid)`;
    out[name] = raw.startsWith("*") ? path : `${path} (not a global)`;
  }
  return out;
}

const NOT_NODE = new Set(["Object", "RefCounted", "Resource"]);

export function listAutoloads(ctx: Ctx): Record<string, unknown> {
  return { autoloads: autoloads(ctx, projectText(ctx)) };
}

export async function addAutoload(
  ctx: Ctx,
  name: string,
  path: string,
  singleton = true,
): Promise<Record<string, unknown>> {
  if (!/^[A-Za-z_]\w*$/.test(name)) fail(`"${name}" is not a valid autoload name; use an identifier like GameState.`);
  const res = ctx.project.normalize(path);
  if (!existsSync(ctx.project.abs(res))) fail(`${res} does not exist; create the script or scene first.`);
  if (!/\.(gd|cs|tscn|scn)$/i.test(res)) fail(`Autoloads must be a script or scene; ${res} is neither.`);
  if (/\.gd$/i.test(res)) {
    const base = outline(readFileSync(ctx.project.abs(res), "utf8")).extends ?? "RefCounted";
    if (NOT_NODE.has(base)) fail(`${res} extends ${base}; an autoload script must extend Node (or a Node class).`);
  }
  if (await liveEditor(ctx)) {
    await ctx.files.viaEditor(
      [PROJECT],
      () => ctx.editor.call("project.autoload", { name, path: res, singleton }),
      false,
    );
  } else {
    await change(
      ctx,
      [{ key: `autoload/${name}`, literal: godotString(`${singleton ? "*" : ""}${res}`) }],
      `autoload ${name}`,
    );
  }
  return { changed: [`autoload/${name}`], path: res };
}

export async function removeAutoload(ctx: Ctx, name: string): Promise<Record<string, unknown>> {
  if (!(name in sectionKeys(projectText(ctx), "autoload"))) {
    fail(`Autoload "${name}" does not exist; list them with godot_project {action: "autoloads"}.`);
  }
  if (await liveEditor(ctx)) {
    await ctx.files.viaEditor([PROJECT], () => ctx.editor.call("project.autoload", { name, remove: true }), false);
  } else {
    await change(ctx, [{ key: `autoload/${name}` }], `remove autoload ${name}`);
  }
  return { removed: [`autoload/${name}`] };
}

// Plugins --------------------------------------------------------------------------------------

function pluginName(cfgPath: string): string {
  return /^res:\/\/addons\/(.+)\/plugin\.cfg$/.exec(cfgPath)?.[1] ?? cfgPath;
}

function pluginCfg(ctx: Ctx, name: string): string {
  const path = name.endsWith("plugin.cfg")
    ? ctx.project.normalize(name)
    : `res://addons/${name.replace(/^res:\/\/addons\//, "").replace(/\/$/, "")}/plugin.cfg`;
  if (!existsSync(ctx.project.abs(path))) {
    const have = listPlugins(ctx).plugins as Record<string, boolean>;
    fail(`No plugin ${path}; installed plugins: ${Object.keys(have).join(", ") || "none"}.`);
  }
  return path;
}

export function listPlugins(ctx: Ctx): Record<string, unknown> {
  const enabled = new Set(parsePackedStrings(getCfg(projectText(ctx), "editor_plugins", "enabled")));
  const plugins: Record<string, boolean> = {};
  const addons = ctx.project.abs("res://addons");
  if (existsSync(addons)) {
    for (const dir of readdirSync(addons)) {
      const cfg = `res://addons/${dir}/plugin.cfg`;
      if (existsSync(ctx.project.abs(cfg))) plugins[dir] = enabled.has(cfg);
    }
  }
  for (const cfg of enabled) if (!(pluginName(cfg) in plugins)) plugins[`${pluginName(cfg)} (missing)`] = true;
  return { plugins };
}

export async function setPlugin(ctx: Ctx, name: string, enabled: boolean): Promise<Record<string, unknown>> {
  const cfg = pluginCfg(ctx, name);
  if (cfg === PLUGIN_CFG && !enabled)
    fail(`Disabling ${ADDON} would disconnect the agent; disable it in Project Settings > Plugins yourself.`);
  const list = parsePackedStrings(getCfg(projectText(ctx), "editor_plugins", "enabled"));
  if (list.includes(cfg) === enabled) return { plugin: pluginName(cfg), enabled, changed: [] };
  if (await liveEditor(ctx)) {
    await ctx.files.viaEditor([PROJECT], () => ctx.editor.call("project.plugin", { path: cfg, enabled }), false);
  } else {
    const next = enabled ? [...list, cfg] : list.filter((p) => p !== cfg);
    await change(
      ctx,
      [{ key: "editor_plugins/enabled", literal: next.length ? packedStrings(next) : undefined }],
      "plugins",
    );
  }
  return { plugin: pluginName(cfg), enabled, changed: ["editor_plugins/enabled"] };
}

/**
 * Puts back what the godot_mcp addon needs: its files when the folder is missing, the editor
 * plugin and the McpRuntime autoload. Only those two keys of project.godot change.
 */
export async function installAddonKeys(ctx: Ctx): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  if (!existsSync(ctx.project.abs(PLUGIN_CFG))) {
    const source = addonSource();
    const files = (readdirSync(source, { recursive: true, withFileTypes: true }) as Dirent[]).filter((e) => e.isFile());
    await ctx.files.writeMany(
      files.map((e) => {
        const rel = relative(source, join(e.parentPath, e.name)).split(sep).join("/");
        return { path: `res://addons/${ADDON}/${rel}`, content: readFileSync(join(e.parentPath, e.name)) };
      }),
    );
    out.copied = `res://addons/${ADDON}`;
  }
  const text = projectText(ctx);
  const plugins = parsePackedStrings(getCfg(text, "editor_plugins", "enabled"));
  const changes: Array<{ key: string; literal: string }> = [];
  if (!plugins.includes(PLUGIN_CFG))
    changes.push({ key: "editor_plugins/enabled", literal: packedStrings([...plugins, PLUGIN_CFG]) });
  if (getCfg(text, "autoload", AUTOLOAD_NAME) === undefined)
    changes.push({ key: `autoload/${AUTOLOAD_NAME}`, literal: godotString(AUTOLOAD_PATH) });
  if (changes.length) await change(ctx, changes, `install ${ADDON}`);
  out.changed = changes.map((c) => c.key);
  // A plugin enabled in the file loads with the next editor start; a connected editor already runs it.
  if (changes.some((c) => c.key === "editor_plugins/enabled") && !ctx.editor.connected) {
    out.next = 'Restart the editor (or enable "Godot MCP" in Project Settings > Plugins) so the plugin loads.';
  }
  return out;
}

// Export presets -------------------------------------------------------------------------------

interface Preset {
  index: number;
  name: string;
  platform: string;
  keys: Record<string, string>;
}

function parsePresets(text: string): Preset[] {
  const out: Preset[] = [];
  for (const e of parseCfg(text)) {
    const m = /^preset\.(\d+)$/.exec(e.section);
    if (!m) continue;
    const index = Number(m[1]);
    let p = out.find((x) => x.index === index);
    if (!p) out.push((p = { index, name: "", platform: "", keys: {} }));
    p.keys[e.key] = e.value;
    if (e.key === "name") p.name = unquoteGodot(e.value);
    if (e.key === "platform") p.platform = unquoteGodot(e.value);
  }
  return out.sort((a, b) => a.index - b.index);
}

export function listPresets(ctx: Ctx): Array<Record<string, unknown> & { name: string }> {
  if (!existsSync(ctx.project.abs(PRESETS))) return [];
  return parsePresets(ctx.files.read(PRESETS)).map((p) => ({
    name: p.name,
    platform: p.platform,
    export_path: unquoteGodot(p.keys.export_path ?? '""'),
    runnable: p.keys.runnable === "true",
    ...(unquoteGodot(p.keys.custom_features ?? '""') ? { custom_features: unquoteGodot(p.keys.custom_features!) } : {}),
  }));
}

/**
 * Sets one key of a preset (`export_path`, `custom_features`, or an option such as
 * `binary_format/embed_pck`; "options/" may prefix options). Creates the preset when `platform` is given.
 */
export async function editPreset(
  ctx: Ctx,
  preset: string,
  key: string | undefined,
  value: unknown,
  platform?: string,
): Promise<Record<string, unknown>> {
  const exists = existsSync(ctx.project.abs(PRESETS));
  let text = exists ? ctx.files.read(PRESETS) : "";
  const presets = parsePresets(text);
  let p = presets.find((x) => x.name === preset);
  const changed: string[] = [];
  if (!p) {
    if (!platform) {
      fail(
        `No export preset "${preset}" (have: ${presets.map((x) => x.name).join(", ") || "none"}); pass platform (e.g. "Linux") to create it.`,
      );
    }
    const index = presets.length ? Math.max(...presets.map((x) => x.index)) + 1 : 0;
    const base: Array<[string, string]> = [
      ["name", godotString(preset)],
      ["platform", godotString(platform)],
      ["runnable", "true"],
      ["dedicated_server", "false"],
      ["custom_features", '""'],
      ["export_filter", '"all_resources"'],
      ["include_filter", '""'],
      ["exclude_filter", '""'],
      ["export_path", '""'],
    ];
    for (const [k, v] of base) text = setCfg(text, `preset.${index}`, k, v);
    p = { index, name: preset, platform, keys: Object.fromEntries(base) };
    changed.push(`preset ${preset}`);
  }
  // Godot's export logs "Cannot get keys from nonexistent section" for a preset without options (it
  // drops an empty section on load); the template defaults are options every platform has.
  const options = `preset.${p.index}.options`;
  if (!Object.keys(sectionKeys(text, options)).length) {
    for (const option of ["custom_template/debug", "custom_template/release"])
      text = setCfg(text, options, option, '""');
  }
  if (key) {
    const option = key.startsWith("options/") ? key.slice(8) : key;
    const inMain = !key.startsWith("options/") && key in p.keys;
    const section = inMain ? `preset.${p.index}` : `preset.${p.index}.options`;
    const current = getCfg(text, section, option);
    if (
      !inMain &&
      current === undefined &&
      ["export_path", "custom_features", "runnable", "include_filter", "exclude_filter", "export_filter"].includes(key)
    ) {
      text = setCfg(text, `preset.${p.index}`, key, toLiteral(value, '""'));
    } else {
      text = setCfg(text, section, option, value === null ? undefined : toLiteral(value, current));
    }
    changed.push(key);
  }
  if (!changed.length) fail("Pass key and value to edit the preset, or platform to create it.");
  await ctx.files.write(PRESETS, text);
  return { preset, changed };
}

export function features(ctx: Ctx): Record<string, unknown> {
  const text = projectText(ctx);
  const overrides = new Set<string>();
  for (const e of parseCfg(text)) {
    const m = /\.([\w-]+)$/.exec(e.key);
    if (m && e.key.includes("/") && !/\.(gd|tscn|png|cfg|tres)$/i.test(e.key)) overrides.add(m[1]!);
  }
  const presets = Object.fromEntries(
    listPresets(ctx).map((p) => [
      p.name,
      String(p.custom_features ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ]),
  );
  return {
    project: parsePackedStrings(getCfg(text, "application", "config/features")),
    overrides: [...overrides],
    presets,
  };
}

// Create ---------------------------------------------------------------------------------------

/** Renderer setting → its feature name. */
const RENDERERS: Record<string, string> = {
  forward_plus: "Forward Plus",
  mobile: "Mobile",
  gl_compatibility: "GL Compatibility",
};

export async function createProject(
  ctx: Ctx,
  dir: string,
  name?: string,
  renderer = "forward_plus",
  mainScene?: string,
): Promise<Record<string, unknown>> {
  const root = resolve(dir);
  if (existsSync(root) && readdirSync(root).length)
    fail(`${root} is not empty; pick a new folder or open the existing project.`);
  const feature = RENDERERS[renderer];
  if (!feature) fail(`Unknown renderer "${renderer}"; use forward_plus, mobile or gl_compatibility.`);
  let engine = "4.4";
  try {
    engine = /^(\d+\.\d+)/.exec(ctx.godotVersion())?.[1] ?? engine;
  } catch {
    // No Godot binary yet; the feature version is only a hint for the editor.
  }
  const title = name ?? basename(root);
  const lines = [
    "; Engine configuration file.",
    "; It's best edited using the editor UI and not directly,",
    "; since the parameters that go here are not all obvious.",
    ";",
    "; Format:",
    ";   [section] ; section goes between []",
    ";   param=value ; assign values to parameters",
    "",
    "config_version=5",
    "",
    "[application]",
    "",
    `config/name=${godotString(title)}`,
    ...(mainScene ? ['run/main_scene="res://main.tscn"'] : []),
    `config/features=PackedStringArray(${godotString(engine)}, ${godotString(feature)})`,
    "",
  ];
  if (renderer !== "forward_plus") {
    lines.push(
      "[rendering]",
      "",
      `renderer/rendering_method=${godotString(renderer)}`,
      `renderer/rendering_method.mobile=${godotString(renderer)}`,
      "",
    );
  }
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "project.godot"), lines.join("\n"));
  writeFileSync(join(root, ".gitignore"), ".godot/\n");
  const files = ["res://project.godot", "res://.gitignore"];
  if (mainScene) {
    if (!/^[A-Z]\w*$/.test(mainScene)) fail(`main_scene is the root node type, like "Node2D"; got "${mainScene}".`);
    writeFileSync(
      join(root, "main.tscn"),
      `[gd_scene format=3 uid="${newUid()}"]\n\n[node name="Main" type="${mainScene}"]\n`,
    );
    files.push("res://main.tscn");
  }
  installAddon(root);
  files.push(`res://addons/${ADDON}`);
  await ctx.openProject(root);
  return { project: root, name: title, files };
}

export async function openProject(ctx: Ctx, dir: string): Promise<Record<string, unknown>> {
  const project = await ctx.openProject(dir);
  const addon = updateAddon(project.root, ctx.editor.readInfo()?.pid);
  return {
    project: project.root,
    name: project.name,
    editor: Boolean(ctx.editor.readInfo()),
    ...(addon ? { addon } : {}),
  };
}
