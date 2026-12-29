# Godot MCP

<img src="docs/logo.png" alt="Godot MCP" width="128" align="right">

[![Latest release](https://img.shields.io/github/v/release/Rui-Duarte-Oliveira/GodotMCP?label=release)](https://github.com/Rui-Duarte-Oliveira/GodotMCP/releases/latest)
[![Godot 4.4–4.8](https://img.shields.io/badge/Godot-4.4%E2%80%934.8-478cbf)](#compatibility)

Godot MCP connects Claude Code, Codex, Cursor and other MCP clients to the Godot editor
and your running game. You can ask your agent to edit a scene you have open, set a breakpoint
in GDScript or run the game and check what happens when you click a button.

You can watch scene edits appear in the editor, stop the agent from the toolbar and undo
its scene edits with Ctrl+Z when it finishes. Script and file writes go straight to disk, with
[session backups](#backups-and-revert).

**Take turns with the agent.** Save your work before you hand over, and wait until the agent
finishes before you change the project again. See [Editing with an agent](#editing-with-an-agent).

**Free for individuals, non-profits and schools**, including solo developers selling their
own games. Companies and anyone working for a company or paying client need a
[separate agreement](#license).

## Install

[Download the latest release](https://github.com/Rui-Duarte-Oliveira/GodotMCP/releases/latest)
for Linux or Windows 10/11 (x64), or macOS on Apple silicon (experimental). The archive
includes the server, Godot addon, offline Godot documentation and agent skill. You don't
need Node.js.

Use the standard (non-.NET) Godot build with a GDScript project. Godot 4.6 through 4.8
are fully supported. [Godot 4.4 and 4.5](#compatibility) cover the core workflows.

**[Codex and ChatGPT Desktop](docs/install.md#codex-and-chatgpt-desktop)** — unpack the
archive for your system and run one command from that folder. The plugin includes the server
and agent skill.

| Client | Windows (PowerShell) | Linux or macOS |
| --- | --- | --- |
| Codex CLI | `.\godot-mcp.exe --install-plugin --codex` | `./godot-mcp --install-plugin --codex` |
| ChatGPT Desktop | `.\godot-mcp.exe --install-plugin` | `./godot-mcp --install-plugin` |

For Desktop, restart the app and install **Godot MCP** under **Plugins**. Start a new local
chat in your project and ask the agent to install the Godot MCP addon.

**Claude Desktop** and other clients that support [MCP bundles](docs/install.md#mcp-bundle)
can install the `.mcpb` file directly. Select your project folder and ask the agent to
install the addon.

**Manual setup** — unpack the archive and add its folder to your `PATH`. If you already
have Node.js 24 or newer, you can [install with npm](docs/install.md#npm) instead.
Then run this in the folder containing `project.godot`.

```bash
godot-mcp install .
```

Restart Godot if the project was already open. Register the server with your client.

- **Claude Code** — `claude mcp add godot -- godot-mcp`
- **Cursor, VS Code and other clients** — follow the [client setup instructions](docs/install.md#3-your-agent).

The [installation guide](docs/install.md) also covers Windows paths, the bundled
[agent skill](docs/agent-skill/) and troubleshooting. You can also [build from source](#build-from-source).

### Checking for updates

The server checks GitHub for a newer stable release in the background and caches the result
for 24 hours. **You install server updates yourself.** Run `godot-mcp --check-update` to check
now, or set `GODOT_MCP_CHECK_UPDATES=0` in your MCP client's server environment to turn off
background checks.

The agent gets a notice once per connection. Godot shows **View release** once per new
version and prints the highlights and link in **Output**. The notice tells you if the addon
or agent skills changed. The new server refreshes the installed addon when it opens your
project. Restart Godot to load it. If you copied the skills, merge any changes from `agent-skill/`.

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
| `godot_editor` | start, stop, restart, connect, state, dialog, open, close, save, save_all, select, inspect, screen, script, camera, undo, redo, rescan, wait, screenshot, output, errors |
| `godot_session` | status, paths, end, usage, cleanup, revert |
| `godot_exec` | run |
| `godot_scene` | read, create, save, save_as, instantiate, inherit, diff, find |
| `godot_node` | add, delete, duplicate, rename, reparent, move, get, set, set_many, reset, props, group, meta, script, owner, editable, unique |
| `godot_signal` | connect, disconnect, list, graph |
| `godot_ui` | preset, sizing, theme, focus, focus_list, audit |
| `godot_script` | read, create, patch, write, comment_out, remove, uses, classes, outline |
| `godot_code` | symbols, hover, definition, references, rename, completion, workspace |
| `godot_validate` | scripts, shaders, resources, project, changes |
| `godot_resource` | read, create, edit, save, duplicate, scaffold, diff, preview |
| `godot_animation` | list, read, create, add_library, remove, set, add_track, remove_track, set_track, insert_key, remove_key, set_key, shift, scale, copy, seek |
| `godot_animtree` | read, root, add, remove, connect, disconnect, params, set_param |
| `godot_sprites` | read, frames, atlas, unused |
| `godot_theme` | read, create, set, edit, apply, overrides |
| `godot_tilemap` | get, set, erase, fill, pattern, terrain, tileset, add_source, add_tiles, add_layer, tile |
| `godot_shader` | create, edit, validate, uniforms, set_uniform, vs_list, vs_add, vs_connect, vs_disconnect, vs_remove, vs_set |
| `godot_particles` | get, set, add, convert, restart, preview |
| `godot_audio` | buses, bus_add, bus_remove, bus_set, effect_add, effect_remove, effect_set, players, missing, unused |
| `godot_l10n` | find, set, set_many, remove, missing, unused, add_locale, audit |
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
| `godot_perf` | monitors, profile, snapshot, diff, orphans, clear, spikes, stutter |
| `godot_test` | discover, run, status, wait, cancel |
| `godot_export` | presets, release, debug, pack, patch, templates, gdextensions |
| `godot_docs` | search, class, member, manual, diff, available |
| `godot_help` | parameters and examples of any action |

**Project commands:** put GDScript functions in `res://mcp/commands.gd` and they become
callable through `godot_ext`, for example cheats, test setups or debug shortcuts for your game.
`godot_status` names them, so agents find them.

## Compatibility

| Godot | Support |
| --- | --- |
| 4.8.x, 4.7.x and 4.6.x | Full support where the engine provides the API. |
| 4.5.x and 4.4.x | Core workflows, including scene editing, GDScript, running games, live inspection and screenshots. |

<details>
<summary>Differences on Godot 4.4 and 4.5</summary>

On both versions, file-based `godot_exec` fails on scripts with `class_name`. Relative preloads work. A `.res` file created headlessly gets a UID
on the next editor save. Open the editor to replace a `.res` file that already has a UID.

**Godot 4.4 only**

- Open binary scenes (`.scn`) with a UID in the editor before using `godot_node set_many`.
- Closing scene tabs and capturing Output panel or editor-run output require 4.5+.
  Export plugin output is unavailable. Snippet errors and failed waits lack the error text or line number. For an editor you started yourself, and games
  started in the editor, the addon detects a crash but cannot report the signal.
- Save All and Play check every tab because Godot can rewrite all open scenes.
  On Windows, saving a clean read-only scene can leave a `.tmp` copy beside the unchanged original.
- Runs with GUT 9.6 or GdUnit4 6.2 can time out. Pausing and resuming in the debugger
  can be unreliable. The bundled manual covers 4.6 through 4.8, so 4.4 uses the 4.6 manual.

</details>

## Editing with an agent

Godot MCP expects to be the only one changing the project while an agent works.

1. Save your scenes, scripts and resources before you hand over.
2. Wait for the agent's final answer before you change the project again, in Godot or any other
   program. You can keep the editor open and watch. To interrupt the agent, press **Stop** in the
   toolbar. Work that already started may still finish.
3. Review the result, then continue or hand over again.

Several agents can read at the same time. Let only one change the project at a time, also with
tools other than Godot MCP. One writer per file is not enough, because saving a scene can also
write resources and scripts that another agent is editing. To write in parallel, give each agent
its own [copy of the project](docs/install.md#working-in-project-copies).

**The program does not enforce this.** It does not lock the project or notice that you are
editing at the same time. These checks are safety nets against accidents:

- Writing or deleting a file with the file and script tools fails if it changed since the agent
  read it. If the agent never read the file, only the backup protects it. Agents that share one
  connection get no warning about each other's changes.
- Those tools also refuse scenes, GDScript files and `.tres` or `.res` resources with unsaved changes
  in an editor that runs the addon. Text in the shader editor is not checked.
- Saving a scene in the editor fails if its file changed on disk since the editor loaded it,
  unless the agent passes `overwrite: true`.
- `godot_editor stop` and `restart` refuse while the editor reports unsaved work, unless the agent
  chooses to save or discard it. Unsaved scripts cannot be discarded this way, and you must save
  or undo your own resource changes yourself. `force: true` can still end an editor that no
  longer answers, and its unsaved work is lost.
- They also refuse, before saving anything, while a script check of the same connection uses the
  editor. Agents with their own connections must agree on a stop or restart: a check that it
  interrupts fails and asks to be run again.

Live edits to an open scene apply on top of any unsaved changes in it, and saving writes both.
GDScript snippets and edits made outside the tools skip the write checks and backups.

The file tools stay inside the project and `user://` (exports go to `build/` unless you pick
another folder).

### Backups and revert

Before a session first changes or deletes a file, the server backs it up.
`godot_session revert` restores those backups. If you edited one of the files after the agent
wrote it, or it was saved together with your unsaved edits, the revert stops before restoring
anything. Using `force: true` discards your edits too. An agent that connects later must name the
session to revert. Save or undo unsaved scene and script edits first, even with `force`.

### Session history and disk usage

`godot_session status` and `end` show counts and observed outside changes first. Those
changes have no session backup. They cover created, changed and deleted scripts, scenes,
resources, data files and `project.godot`, not imported assets such as images. For a large list, use `paths` with the session ID and
`kind: "outside"` or `"files"`. Follow `next_offset` in the same connection, even after `end`.

The server cleans up `.godot/mcp/` once per connection, after the first call that changes or
captures something, and says in that call's answer what it removed:

| What | Kept for |
|---|---|
| Captures and long headless output, also from older versions | 7 days, then the newest 256 MiB. Never less than a day |
| Session backups, with the copies of deleted files `restore` uses | 30 days |
| Session backups another version of the server made | 15 days |

The 10 newest sessions of earlier connections stay whatever their age, so the last work is
still there after a long break. The connection's own sessions, saved project copies, named
input recordings, captures of other live servers and files with other names stay too.

`godot_session usage` counts files and bytes. `cleanup` previews what the automatic run
would remove, and deletes only with `apply: true`. `days` and `max_mb` change the limits for
captures in that call. `excess_bytes` shows how far all of `out/` still exceeds `max_mb`.

### Saving and resolving conflicts

If something else changed the project while the agent worked, settle it before more edits.
Check `godot_editor state` for `unsaved_resources`, `unsaved_scripts` and `changed_on_disk`.
Saving a scene or pressing Play can also write other script tabs and edited resources.
Godot may reorder keys or sub-resources, change IDs and omit default values. Extra files
appear in `also_saved` and have backups for `godot_session revert`.

| Situation | What to do |
| --- | --- |
| A scene changed on disk | Use `godot_editor open` with `reload: true` to load the file. Add `discard: true` to discard unsaved edits. Use `godot_editor save` with `overwrite: true` to keep the editor copy. |
| A stale resource warning | Compare copies with `godot_resource diff`, including scripts and nested resources. Use `godot_resource read` with `reload: true, discard: true` to load the file or `godot_resource save` with `overwrite: true` to keep the editor copy. |
| A property’s script fails to compile | Fix the script or its base before editing the property. Check `godot_editor rescan` for `failed_scripts`. |
| A loaded script changed | Reloading it can mix up values or crash Godot. Once MCP detects the change, calls that load or save scenes and resources are refused until `godot_editor restart`. File writes, validation, tests and separate game runs keep working. Save first, change all the scripts, restart once, then continue. |
| A typed property unexpectedly holds `null` | Avoid saving the affected files. Check for unsaved work before restarting the editor, then retry the edit. |
| A MeshLibrary has unsaved changes | Save or undo those changes before rebuilding with `godot_3d meshlib`. Ask the developer before discarding their edits. |
| A script edited both in a tab and on disk | Resolve the conflict in the editor first. `godot_editor stop` with `save: true` saves pending project scripts even when all scenes are clean. |
| An editor prompt | Check `editor.dialogs` in `godot_status`. Use `godot_editor dialog` with a listed button ID and the exact title if needed. Handle file pickers, settings and unrecognized prompts manually. |

MCP checks scripts it writes even inside folders marked with `.gdignore`. Godot leaves those
folders out of its index, so changes made by other tools there can escape detection. Stop the
editor before changing those files outside MCP.

On 4.6+ with autosave enabled, Play reloads a clean active scene changed on disk. If the
global undo history changed since the last scene save, Play asks you to resolve the
conflict first because saving a resource can rewrite the scene.

### Files and imports

- `godot_deps unused` includes Ogg Theora video (`.ogv`). Page through both `unused` and
  `named_elsewhere` with `offset`. Check runtime paths and `impact` before deciding what to delete.
- `godot_l10n set_many` validates all entries before one CSV write and reimport. Give each
  key once with its locale values, for example `entries: [{name: "PLAY", values: {en: "Play", es: "Jugar"}}]`.
- Save or close dirty tabs before `godot_files move`. On 4.5+ the editor reopens saved
  scenes at their new paths. On 4.4, close the tabs first.
- `godot_import reimport` discovers new assets. Both `set` and `reimport` accept a folder,
  list of paths or pattern. Godot skips unsupported files unless named explicitly.
  Check `failed` even after a partially successful import.
- An import, copy, bake or editor start that takes over 45 seconds answers `running` and goes on.
  Call `godot_editor wait` for its result. Other edits wait up to 45 seconds for their turn.
- With `godot_files copy_from`, `copied` lists the files already on disk. Check `reload` separately.
  For `restart_required`, finish the script edits and restart the editor once. For `pending`, check
  `reload_error` and rescan. For `no_editor`, start the editor to import. For `partial`, check
  `failed_imports`, `failed_scripts` and `conflicts`. Use `verbose: true` for all copied paths.
- Headless `godot_exec` bypasses the edit queue. Don't let it write while anything else
  changes the project. Direct GDScript writes bypass MCP change checks. Editor and headless
  snippets report files that changed during execution under `changed`, including outside edits.
- Game snippets and commands run in order per game. Cancel a headless call in the client to
  stop its process. Already running editor or game code may continue after cancellation.
- Without an editor, each `godot_resource create` call starts a fresh Godot process.
  New resources get a UID immediately, `.res` files only on 4.6+.

### Running and debugging

- `godot_run start` reports `ready` when the runtime helper connects. Check `startup_errors`
  and `first_error` for startup failures and `godot_logs` for subsequent errors.
- To run a standalone SceneTree or MainLoop validator, use
  `godot_run {action: "start", script: "res://validate.gd", args: ["--strict"]}`.
  This runs Godot with `--script`, waits for exit and returns `exit_code` and `output`.
  It defaults to headless and needs no runtime addon. User arguments still follow `--`.
- `godot_test run` accepts a list of scripts and folders in `path` and starts Godot once for all of
  them. `godot_test discover` lists files with their number of tests. Use `path` or `verbose` for names.
- For a suite that might outlast the client timeout, use
  `godot_test {action: "run", path: "res://tests", timeout: 1200, result_name: "suite"}`.
  This returns immediately. On the same connection, use `godot_test status` for progress and
  `godot_test {action: "wait", result_name: "suite"}` to collect the report once. Repeat `wait`
  if it still says `running` after 45 seconds. Cancelling a wait leaves the run alone.
  Use `godot_test cancel` with that name to stop it. Up to 16 names can be in use at a time.
  Reports expire ten minutes after completion, on a project switch or on disconnect.
- GUT discovery combines the folders in `dirs` and files in `tests` from `.gutconfig.json`.
  An explicit `path` overrides that selection. GUT folder scans match the configured suffix
  exactly. Pass an uppercase `.GD` file directly or configure the matching suffix. The built-in
  runner accepts either case. GdUnit4 needs lowercase extensions.
- Each `godot_test` run has a temporary report directory and separate user data where supported.
  Project files remain shared. With `repeat`, check `passed_per_run` and `failed_runs_detail`.

- `godot_capture screenshot` and scenario screenshots save the full cropped PNG.
  `max` fits the inline preview to 960 pixels by default. Smaller previews still use
  the same disk space for the PNG. Frame sequences and movies have their own sizing.
- `godot_perf profile` reports a 1% low from 100 frames onward. Compare at least 1,000
  frames after warm-up. `snapshot` and `diff` separate counts from memory bytes.
  Use `orphans` to inspect nodes currently outside the tree and `clear` to free snapshots.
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
| Bake lightmaps | Requires a Vulkan GPU. |
| Position the editor's 3D camera | Godot exposes focus and view switching but no API for an arbitrary transform. |
| Resize a game | If `godot_run start` reports `embedded: true`, the editor controls the game size. Use `mode: "process"` for a separate window. |
| Profile script functions | Start the game from the editor. A separate process cannot reliably connect to the editor debugger for `godot_perf profile`. |
| Send real input on Windows | Windows must allow the game window to take focus. The tool reports when Windows refuses. |

## Known gaps

- **Headless saves of binary files.** `ResourceSaver.save` in a headless `godot_exec` drops the
  UIDs that a `.res` or `.scn` file stores for the files it uses. It then loads them by path until
  you save it in the editor. Before Godot 4.6, the file also loses its own UID, and the answer
  lists it in `uids_lost`. Text files (`.tres`, `.tscn`) keep all their UIDs.
- **Input blocking.** A blocked press can still trigger `is_action_just_pressed` and
  `is_action_just_released` for one frame, even though game nodes and polled input do not
  receive it.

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
include the Linux, Windows and macOS archives and the corresponding [changelog](CHANGELOG.md) entry.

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
