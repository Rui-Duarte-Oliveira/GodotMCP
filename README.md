# Godot MCP

An MCP server and Godot 4 addon that let AI agents (Claude Code, Codex, Cursor and others) work
in your project while you have it open. Live edits use the editor's undo history. Script and
file writes go straight to disk. The agent can run the game, read logs, inspect live state,
send input, take screenshots, set breakpoints, profile, run tests and export. Scripts,
validation, tests, export and docs also work without an open editor.

A toolbar indicator shows when the agent is working and lets you stop it. The server listens only
on localhost, and its file tools stay inside the project and `user://` (exports go to `build/`
unless you pick another folder). A write fails if the file changed since the agent read it, and
open scenes with unsaved changes are edited in the editor, not on disk.

Before a session first changes or deletes a file, the server backs it up, and
`godot_session revert` restores those backups. If you edited one of the files after the agent
wrote it, the revert stops before restoring anything; `force: true` discards your later edits
too. Save or undo unsaved scene and script edits first, even with `force`.

Godot 4.7.x and 4.6.x are fully supported; 4.4.x and 4.5.x cover the core workflows. Standard
(non-.NET) builds and GDScript projects, on Linux and Windows 10/11 (x64).

**Free for individuals, non-profits and schools**, including solo developers selling their own
games. Companies and anyone working for one need a [separate agreement](#license).

## Install

Download the archive for your system from
[Releases](https://github.com/Rui-Duarte-Oliveira/GodotMCP/releases) and unpack it into a folder
of your own (for example `~/.local/opt/godot-mcp/`). It holds a single program, `godot-mcp`
(`godot-mcp.exe` on Windows), so you don't need Node.js. Install the addon into your project, then
register the program with your client from the project folder:

```bash
/path/to/godot-mcp install /path/to/your/project
claude mcp add godot -- /path/to/godot-mcp
```

On Windows, point at `godot-mcp.exe` directly (no `cmd /c`). SmartScreen warns once; choose
**More info → Run anyway**. [docs/install.md](docs/install.md) covers Codex, Cursor, configuration
and troubleshooting. The archive's `agent-skill/` folder (also in
[docs/agent-skill/](docs/agent-skill/)) teaches your agent to use the tools instead of editing
Godot's files by hand.

## Configuration

All 42 tools are available by default. For coding sessions, set `"toolsets": ["code"]` in
the project's `godot-mcp.json`. This preset keeps the core, script and scene tools plus
`godot_resource`, `godot_test`, `godot_run` and `godot_logs`. See the [configuration guide](docs/install.md#configuration-optional)
for individual toolsets and environment overrides.

## Tools

`godot_help {tool}` lists all actions and their parameters. Add `action` to see just one.
Values are GDScript literals (`"Vector2(10, 20)"`, `"Color(1, 0, 0, 1)"`,
`"preload(\"res://x.tres\")"`), and node paths are relative to the scene root.
For actions marked `batchable`, use `ops: [...]` to batch edits into one undo step per scene.

| Tool | Actions |
| --- | --- |
| `godot_status` | get |
| `godot_project` | open, create, info, get, set, settings, inputs, input_add, input_remove, autoloads, autoload_add, autoload_remove, plugins, plugin, install_addon, presets, preset_edit, features |
| `godot_files` | list, read, write, search, move, delete, restore, copy_from, usages |
| `godot_uid` | resolve, check, repair |
| `godot_deps` | graph, cycles, unused, missing, impact |
| `godot_refactor` | node, signal, class, property, member, resource |
| `godot_editor` | start, stop, restart, connect, state, dialog, open, close, save, save_all, select, inspect, screen, script, camera, undo, redo, rescan, screenshot, output, errors |
| `godot_session` | status, end, revert |
| `godot_exec` | run |
| `godot_scene` | read, create, save, save_as, instantiate, inherit, diff, find |
| `godot_node` | add, delete, duplicate, rename, reparent, move, get, set, set_many, reset, props, group, meta, script, owner, editable, unique |
| `godot_signal` | connect, disconnect, list, graph |
| `godot_ui` | preset, sizing, theme, focus, focus_list, audit |
| `godot_script` | read, create, patch, write, comment_out, remove, uses, classes, outline |
| `godot_code` | symbols, hover, definition, references, rename, completion, workspace |
| `godot_validate` | scripts, shaders, resources, project, changes |
| `godot_resource` | read, create, edit, save, duplicate, scaffold, diff, preview |
| `godot_animation` | list, read, create, remove, set, add_track, remove_track, set_track, insert_key, remove_key, set_key, shift, scale, copy, seek |
| `godot_animtree` | read, root, add, remove, connect, disconnect, params, set_param |
| `godot_sprites` | read, frames, atlas, unused |
| `godot_theme` | read, create, set, edit, apply, overrides |
| `godot_tilemap` | get, set, erase, fill, pattern, terrain, tileset, add_source, add_tiles, add_layer, tile |
| `godot_shader` | create, edit, validate, uniforms, set_uniform, vs_list, vs_add, vs_connect, vs_disconnect, vs_remove, vs_set |
| `godot_particles` | get, set, add, convert, restart, preview |
| `godot_audio` | buses, bus_add, bus_remove, bus_set, effect_add, effect_remove, effect_set, players, missing, unused |
| `godot_l10n` | find, set, remove, missing, unused, add_locale, audit |
| `godot_3d` | get, set, create, gridmap, meshlib, bake |
| `godot_physics` | get, set, body, shape, layers, set_layers, path |
| `godot_import` | get, set, reimport, defaults, loop, list, image |
| `godot_run` | start, stop, list, wait |
| `godot_logs` | read, files, file |
| `godot_game` | tree, get, set, call, emit, pause, step, watch, wait, signals, near, visibility, reload, locale |
| `godot_input` | mouse, action, key, drag, touch, wheel, text, find, record, stop, replay, block, release |
| `godot_scenario` | run, soak |
| `godot_capture` | screenshot, tiles, frames, record, movie, baseline, compare |
| `godot_ext` | list, call |
| `godot_debug` | launch, attach, set_break, clear_break, breakpoints, wait, stack, variables, eval, step, pause, continue, stop |
| `godot_perf` | monitors, profile, snapshot, diff, spikes, stutter |
| `godot_test` | discover, run |
| `godot_export` | presets, release, debug, pack, patch, templates, gdextensions |
| `godot_docs` | search, class, member, manual, diff, available |
| `godot_help` | parameters and examples of any action |

**Project commands:** put GDScript functions in `res://mcp/commands.gd` and they become
callable through `godot_ext`, for example cheats, test setups or debug shortcuts for your game.

## Verification

The end-to-end tests drive a real editor and game. They check file contents, editor state
and screenshots, including undo, unsaved scenes and recovery after an interrupted session.

The packaged server is tested on Linux and Windows with Godot 4.7.2 and 4.6.1. GPU,
filesystem, focus and signal requirements depend on the host. The addon also loads on
4.4.1 with the limitations below.

## Working alongside the editor

- `godot_files move` reopens saved scene tabs at their new paths on Godot 4.5+.
  Save or close dirty tabs before moving them. On 4.4, close the tabs manually first.
- If an open scene changes on disk, saves and editor play check for conflicts. Use
  `godot_editor open` with `reload: true` to take the disk copy. Discarding dirty edits
  requires `discard: true`. To keep the editor copy, save the scene with `overwrite: true`.
- Check `godot_status` for `editor.dialogs`. Use `godot_editor dialog` with a listed button ID
  and, if necessary, the exact title. File pickers, settings and unrecognized prompts stay manual.
- `godot_import reimport` discovers new assets. Both `set` and `reimport` accept a folder, a
  list of paths or a pattern. Files Godot has no importer for are left out unless named. Check
  `failed` even after a partially successful import.
- `godot_run start` with `background: true` starts a muted, rendered process without requesting
  focus. Use simulated input. Window placement depends on the desktop. The launch adds a temporary
  `override.cfg`, so it is refused in a project that has its own.

## Known gaps

- **Godot 4.4:** features that need newer engine APIs say "requires Godot 4.5+" (closing
  scenes, Output panel capture, editor-run output). Without 4.5's Logger, snippet errors, failing
  wait conditions and hot-reload parse errors are reported without their text or line. The GUT
  9.6 and GdUnit4 6.2 versions used by our tests do not run on 4.4 (the runs time out), export
  plugin output is not captured on 4.4, the bundled manual covers 4.6 and 4.7 only (4.4 gets
  the 4.6 manual), and the debugger's pause-and-continue test fails in about half the runs.
  Before 4.6, GDScript cannot compile a copy of a script under its own path, so
  `godot_game reload` and `godot_exec {action: "run", file}` fail on scripts with a `class_name`. Relative preloads work.
- **Editor snippet errors.** Runtime errors appear in the Output panel. The language
  server checks syntax before compilation. If it is unavailable, parse errors can also
  reach the panel.
- **Editor 3D camera:** can be focused and switched between views, not set to an arbitrary
  transform (Godot has no API for it).
- **Script profiling.** `godot_perf profile` lists script functions only for games started
  from the editor. Process runs cannot reliably connect to the editor's debugger.
- **Embedded games:** a game played in the editor's Game view gets its window size from the
  editor and cannot resize it. `godot_run start` answers `embedded: true` then; `mode: "process"`
  runs it in a window of its own.
- **Saves write more than the scene:** Godot saves every loaded resource it considers edited, in
  its own form (sub-resource and key order, ids, default values dropped). Those files are listed
  as `also_saved` and backed up for `godot_session revert`. Check `godot_editor state` for
  `unsaved_resources`, `unsaved_scripts` and `changed_on_disk`. Scene saves and Play can also
  write unrelated script tabs. If a script changed both in its tab and on disk, resolve it
  in the editor first. `stop {save: true}` saves pending project scripts even when no scene
  is dirty. A `godot_resource read` that warns about a stale editor copy leaves the disk
  change protected. Use `godot_resource diff` to compare stored values, including scripts
  and nested resources. Choose `read {reload: true, discard: true}` to keep the file or
  `save {overwrite: true}` to keep the editor copy. With autosave enabled on Godot 4.6+,
  Play reloads a clean active scene changed on disk. If the editor's global undo history has changed since the last scene save,
  Play asks you to resolve the conflict first because saving a resource can rewrite the scene.
  Godot 4.4 can rewrite every open scene on save all and play, so both check every tab.
  On Windows, 4.4 can leave a `.tmp` copy beside a clean read-only scene when it tries to
  replace it. The original stays unchanged.
- **Headless `godot_resource create`.** Without an editor, each call starts a fresh Godot.
  On 4.6+ new files get a UID immediately. Earlier versions assign it on the next editor
  save and require an open editor to replace a file that already has a UID.
- **Headless `godot_exec`.** On Godot 4.6+, the addon restores existing `.tres` and
  `.tscn` header UIDs when a snippet uses `ResourceSaver.save`. Godot can still omit
  UIDs from external references. Prefer editor saves for binary files and older engines.
  Check references with `godot_uid check` after a warning.
- **Crash details:** an editor the developer started reports "crashed (signal N)" only on 4.5+;
  on 4.4 the addon can note the crash but not its signal.
- **Rolled-back batches:** a batch that fails, or that saves a resource file the server must back
  up first (and is then repeated), is undone in each scene's own history. The editor's undo list
  keeps one stale entry per such history, so one later Ctrl+Z there does nothing (Godot has no
  API to remove it).
- **Input blocking:** `godot_input block` keeps the developer's keys and buttons out of the game's
  nodes and polled `Input` state, but a blocked press still counts for `is_action_just_pressed`
  for one frame. Blocking releases held input the game window has already received.
  It also blocks the agent's desktop input. Omit `real: true` while blocked.
- **Windows:** lightmap baking is not verified there (the CI runner has no Vulkan GPU). Real input
  (`real: true`) needs the game window to be allowed to the foreground; Windows sometimes refuses,
  and the call then says so.

## How it works

```text
 AI client ──stdio──► godot-mcp (one process) ──spawns──► godot (game runs, headless jobs,
                          │                                    exports, language server, debugger)
                          │ WebSocket 127.0.0.1, token from .godot/mcp/editor.json
                          ▼
                 addons/godot_mcp (editor plugin) ◄──debugger──► McpRuntime autoload (debug runs)
```

The editor plugin listens on localhost and writes its port and a random token to
`.godot/mcp/editor.json`. Every edit runs on the main thread through one queue, as one undo
action named `MCP: …`. Games started from the editor talk to the server through the editor's
debugger. Games the server starts itself connect back to it. File-level work (scripts,
validation, tests, export, docs) needs no editor.

## Build from source

Use the Node.js version in `.node-version`. If needed, run `node scripts/provision-toolchain.mjs`
and follow its instructions to put that version on your PATH.

```sh
npm ci
npm run typecheck
npm run build
node scripts/check-binary.mjs
```

The executable and archive are in `dist/`. To run directly from the checkout, use
`node server/src/main.ts`. The server lives in `server/src/` and the editor and runtime
plugins live in `addons/godot_mcp/`.

## Contributions

I publish source snapshots with releases. Bug reports and feature requests are welcome.
I’m [not accepting pull requests or patches](CONTRIBUTING.md) at this time.

## License

Godot MCP is **source-available** under the [Godot MCP Community License](LICENSE).
Individuals, non-profits and schools can study, modify and share it for free under those
terms, and you can sell your own games as an individual or sole trader.

Companies (including one-person companies) and anyone working on their behalf need a
written agreement before evaluation, internal use or integration.
[Open a licensing inquiry](https://github.com/Rui-Duarte-Oliveira/GodotMCP/issues/new?title=Licensing%20inquiry)
with a business contact. Keep confidential details out of public issues.

[Third-party components](THIRD_PARTY_NOTICES.md) and the [Godot manuals](docs-data/ATTRIBUTION.md)
retain their own licenses.
