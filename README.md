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

The [Linux and Windows archives](https://github.com/Rui-Duarte-Oliveira/GodotMCP/releases)
include the runtime, Godot addon and offline manual. You can also
[build from source](#build-from-source).

From the Godot project directory, with `godot-mcp` on your `PATH`, install the addon and
register the server with Claude Code.

```bash
godot-mcp install .
claude mcp add godot -- godot-mcp
```

On Windows, use `godot-mcp.exe` directly. The [installation guide](docs/install.md)
covers absolute paths, Codex, Cursor and troubleshooting. The archive includes the
[agent skill](docs/agent-skill/) for working through Godot’s editor and runtime tools.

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

The end-to-end suite runs the packaged server against real Godot editors and games.
It checks file contents, editor state, screenshots, undo and recovery after an interrupted session.

The suite runs on Linux and Windows. GPU, filesystem permissions, window focus and signal
handling depend on the host. Windows lightmap baking remains unverified because the CI runner lacks a Vulkan GPU.

## Compatibility

| Godot | Coverage |
| --- | --- |
| 4.7.x and 4.6.x | Full suite on 4.7.2 and 4.6.1. |
| 4.5.x and 4.4.x | Core workflows. We check that the addon loads on 4.4.1. |

<details>
<summary>Differences on Godot 4.4 and 4.5</summary>

On both versions, `godot_game reload` and file-based `godot_exec` fail on scripts with
`class_name`. Relative preloads work. Resources created headlessly get a UID
on the next editor save. Open the editor to replace a resource that already has a UID.
Open binary scenes (`.scn`) with a UID in the editor before using `godot_node set_many`.

**Godot 4.4 only**

- Closing scene tabs and capturing Output panel or editor-run output require 4.5+.
  Export plugin output is unavailable. Snippet errors, failed waits and hot-reload parse
  errors lack the error text or line number. For an editor you started yourself, the
  addon detects a crash but cannot report the signal.
- Save All and Play check every tab because Godot can rewrite all open scenes.
  On Windows, saving a clean read-only scene can leave a `.tmp` copy beside the unchanged original.
- Our tests with GUT 9.6 and GdUnit4 6.2 time out. The debugger pause-and-continue
  test fails in about half of runs. The bundled manual covers 4.6 and 4.7, so 4.4 uses the 4.6 manual.

</details>

## Working alongside the editor

### Saving and resolving conflicts

Check `godot_editor state` for `unsaved_resources`, `unsaved_scripts` and `changed_on_disk`.
Saving a scene or pressing Play can also write other script tabs and edited resources.
Godot may reorder keys or sub-resources, change IDs and omit default values. Extra files
appear in `also_saved` and have backups for `godot_session revert`.

| Situation | What to do |
| --- | --- |
| A scene changed on disk | Use `godot_editor open` with `reload: true` to load the file. Add `discard: true` to discard unsaved edits. Use `godot_editor save` with `overwrite: true` to keep the editor copy. |
| A stale resource warning | Compare copies with `godot_resource diff`, including scripts and nested resources. Use `godot_resource read` with `reload: true, discard: true` to load the file or `godot_resource save` with `overwrite: true` to keep the editor copy. |
| A script edited both in a tab and on disk | Resolve the conflict in the editor first. `godot_editor stop` with `save: true` saves pending project scripts even when all scenes are clean. |
| An editor prompt | Check `editor.dialogs` in `godot_status`. Use `godot_editor dialog` with a listed button ID and the exact title if needed. Handle file pickers, settings and unrecognized prompts manually. |

On 4.6+ with autosave enabled, Play reloads a clean active scene changed on disk. If the
global undo history changed since the last scene save, Play asks you to resolve the
conflict first because saving a resource can rewrite the scene.

### Files and imports

- Save or close dirty tabs before `godot_files move`. On 4.5+ the editor reopens saved
  scenes at their new paths. On 4.4, close the tabs first.
- `godot_import reimport` discovers new assets. Both `set` and `reimport` accept a folder,
  list of paths or pattern. Godot skips unsupported files unless named explicitly.
  Check `failed` even after a partially successful import.
- Without an editor, each `godot_resource create` call starts a fresh Godot process.
  On 4.6+ new resources get a UID immediately.

### Running and debugging

- For a muted game that leaves focus with you, use `godot_run start` with `background: true`
  and simulated input. Window placement depends on the desktop. This mode needs a temporary
  `override.cfg` and refuses to replace an existing one.
- Editor snippet runtime errors appear in the Output panel. Parse errors can also appear
  there if the language server is unavailable to check syntax before compilation.
- `godot_input block` releases held inputs and blocks desktop input from both you and the
  agent. Omit `real: true` while blocked.

## Engine and platform limits

| Task | Limit or workaround |
| --- | --- |
| Position the editor's 3D camera | Godot exposes focus and view switching but no API for an arbitrary transform. |
| Resize a game | If `godot_run start` reports `embedded: true`, the editor controls the game size. Use `mode: "process"` for a separate window. |
| Profile script functions | Start the game from the editor. A separate process cannot reliably connect to the editor debugger for `godot_perf profile`. |
| Send real input on Windows | Windows must allow the game window to take focus. The tool reports when Windows refuses. |

## Known gaps

- **Headless saves.** On 4.6+, `godot_exec` restores existing `.tres` and `.tscn` header UIDs
  after `ResourceSaver.save`, but external references can still lose UIDs. Run
  `godot_uid check` after a warning. Prefer editor saves for binary files and older engines.
- **Undo after rollback.** A failed batch or a retry to back up a resource can leave one
  empty undo step per affected scene. When Ctrl+Z reaches that step, nothing changes.
- **Input blocking.** A blocked press can still trigger `is_action_just_pressed` for one
  frame even though game nodes and polled input do not receive it.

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

## Releases

[GitHub releases](https://github.com/Rui-Duarte-Oliveira/GodotMCP/releases)
include the Linux and Windows archives and the corresponding [changelog](CHANGELOG.md) entry.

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

## Third-party licenses

[Third-party components](THIRD_PARTY_NOTICES.md) and the [Godot manuals](docs-data/ATTRIBUTION.md)
retain their own licenses.
