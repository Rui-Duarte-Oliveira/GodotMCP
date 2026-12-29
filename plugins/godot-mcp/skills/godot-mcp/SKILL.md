---
name: godot-mcp
description: Work in a Godot 4 project only through the godot_* MCP tools — every change (scenes, resources, scripts, settings, files) and every run (games, headless scripts, tests). Use for any Godot task when the godot_* tools are available.
---

# Godot through godot-mcp

Start with `godot_status {action: "get"}`. Check the project, engine version, editor and running
games. Expect to be the only one changing the project until you finish. If `godot_editor state`
shows unsaved work before your first edit, ask the developer to save it. Scene edits live in the
editor until you save. Script and file writes go to disk. Game changes last only for that run.

If the project is missing or wrong, use `godot_project {action: "open", path}` with the
intended project folder. When asked to set up the addon, check the project path first,
then use `godot_project {action: "install_addon"}`. If Godot was open, remind the developer
to save their work and restart the editor.

Use `godot_help {tool}` for the full action list and `godot_help {tool, action}` for one action's
parameters and example, where available. See [gotchas.md](gotchas.md) for version limits and
unexpected results.

## Project changes and runs

Use the `godot_*` tools for every project change and run. If no tool covers the job, name
the missing action before working outside the tools and again in your final report.
Never bypass a pause, a refused overwrite or disabled execution.

### Working with other agents

Several agents can read at the same time, but only one may change the project at a time, also with
other tools. Nothing locks the project. One writer per file is not enough: a scene save also
writes others' unsaved scenes, resources and scripts, and undo, revert and restart act on their work.

- Save before you hand over and say that you are done. On your turn, read files again before you
  change them: agents that share one connection get no warning about each other's changes.
- Always pass `scene`. Reading a scene can make it the current one for everybody.
- `revert` without `session` covers only your connection's work. After a reconnect, pass the ID of
  your earlier session, and never one that another agent made.
- A headless editor closes when the agent that started it disconnects.
- `godot_editor` `stop` and `restart` refuse while a script check on your connection uses the editor
  (`checking` in `godot_status`). They cannot see checks on other connections, so agree with those
  agents first.
- To write in parallel, give each agent its own project copy and its own connection. Copies still
  share `user://`. See "Project copies" in [gotchas.md](gotchas.md).

Separate games can run in parallel. Pass the run ID and give tests and headless workers separate
output paths.

### 1. Edit Godot files with their tools

Read these files with any tool. Use the tools below for edits. Godot can overwrite a text
edit from its in-memory copy, and a manual copy can leave references pointing to the wrong UID.

| File | Change it with |
| --- | --- |
| `.tscn`, `.scn` | `godot_scene`, `godot_node`, `godot_signal`, `godot_ui` and the content tools |
| `.tres`, `.res` | `godot_resource`, or the content tool for its type (`godot_theme`, `godot_sprites`, `godot_tilemap`, `godot_audio`, …) |
| `.import` | `godot_import` |
| `.uid` sidecars, `uid://` references | `godot_uid`; they follow a file in `godot_files move` |
| `project.godot` | `godot_project` |
| `export_presets.cfg` | `godot_project` (`preset_edit`) |
| translation `.csv` | `godot_l10n set` for one key or `set_many` for a batch |
| `.godot/mcp/` | `godot_session usage` and `cleanup` for generated captures |
| other files under `.godot/` | Leave Godot’s cache alone. |

### 2. Move, rename and delete with `godot_files`

Use `move` to carry sidecars and update references. Before `delete`, check `usages` (also with
`paths`) or `godot_deps` `impact`. References from files you keep block deletion. Pass related files
together with `delete {paths: [...]}`. Use `restore` to recover files the server deleted.

For an asset audit, page `godot_deps unused` until both `next_offset` and
`named_elsewhere_next_offset` disappear. Repeat with `transitive: true` and no type filter.
Check dynamic loads and manifests before proposing deletions. Get separate approval to delete.

For a new UID, use `godot_resource` `duplicate` or `godot_scene` `save_as`. To bring in
another project's files and sidecars, use `godot_files` `copy_from`. Files in `copied` are on
disk. Check `reload` and `failed_imports`. For `restart_required`, finish the script edits and
restart once. For `no_editor`, start the editor before loading new assets. After an outside copy,
use `godot_editor {action: "rescan"}`.

When an editor call answers `running`, an import or editor start is still at work. Call
`godot_editor {action: "wait"}` until it returns the result. Edits wait up to 45 seconds for their turn.

Headless snippets run outside the editor queue. Don't let them write while anything else
changes the project.
Direct GDScript writes bypass MCP file checks. Game snippets and commands queue per run.
Cancel a headless request in your client to stop its process. Editor and game code already
running may continue after cancellation.

### 3. Scripts change through `godot_script`

Read GDScript with `godot_script` `read` and shader text with `godot_files` `read` so the
server can detect intervening edits. Use `godot_shader` `edit` for shader changes. For several
changes across scripts, `godot_script` `patch` with `edits: [{path, search, replace}, …]` writes
them together and then type-checks them. A type error leaves the patch on disk.

For example, update two related values with one `godot_script` request.

```json
{"action":"patch","edits":[
  {"path":"res://player.gd","search":"var lives: int = 3","replace":"var lives: int = 5"},
  {"path":"res://hud.gd","search":"show_lives(3)","replace":"show_lives(5)"}
]}
```

For a quick check, use `godot_validate {action: "scripts", path: "res://player.gd"}`.
The `path` parameter also accepts a list of files or folders.
`changes` rechecks its whole selection before comparing diagnostics. Limit it with `path` or
`session` and use `project` for a full check.

**Save, change all scripts, restart, continue.** An open editor keeps the old version of a script it
has loaded, because reloading it can mix up saved values or crash Godot. So the order matters:

1. Save the scenes and resources. A write to a loaded script is refused while anything is unsaved.
   If it is not your work, ask the developer first.
2. Change all the scripts. File writes, `godot_validate`, `godot_test`, headless snippets and
   `godot_run` with `mode: "process"` keep working. Other editor calls are refused.
3. Run `godot_editor {action: "restart"}` once, then continue with scenes and resources.

A script that nothing has loaded, such as a new one, needs no restart.

After an unavoidable outside edit, run `godot_validate`. Report the edit even if `godot_session` omits it from `outside`.
A direct edit creates no session backup. Edits to a resource or to a property a script declares
check that GDScript and its bases. If a script does not compile, fix it before retrying. Check
`failed_scripts` on both `godot_validate` and `godot_editor rescan`.

A script with unsaved changes in the script editor is the developer's: server writes to it are
refused. Scene saves and Play can write those edits. If the file also changed on disk,
`rescan` and `godot_validate` report `conflicts`. Ask the developer which copy to keep.

### 4. Run code through the tools

- **Plain-data and non-`@tool` project code** (a generator, a simulation step, a check):
  `godot_exec run {target: "headless", code: "return args.size()"}` starts a fresh Godot with
  autoloads. Pass `args` and `env` as needed. Check `errors`, `exit_code` and `changed`.
  The last field can include source files edited by someone else during the run.
- **Runner scenes.** Use the project's scene path and arguments, for example
  `godot_run start {mode: "process", headless: true, scene: "res://host/headless_runner.tscn", args: ["--ticks=300"], until_exit: true}`.
  Check `exit_code` and `output`. Pass `env` for environment variables.
- **Standalone scripts.** Run a SceneTree or MainLoop validator with
  `godot_run start {script: "res://validate.gd"}`. It defaults to headless and waits for exit.
  Check `exit_code` and `output`. Only user arguments belong in `args`.
- Run tests with `godot_test` `run`. Pass several files or folders as a list in `path`: that
  starts Godot once. Use `repeat` to look for intermittent failures.
- For long suites use `godot_test run {path: "res://tests", timeout: 1200, result_name: "suite"}`.
  Check progress with `godot_test status`. Repeat `godot_test wait {result_name: "suite"}` while
  it answers `running`. Collect the report within ten minutes of completion on the same connection.
  `godot_test cancel {result_name: "suite"}` stops just this run.

### 5. When no action covers the change

Use `godot_exec` in the editor for live scenes or resources, or with `target: "headless"`
for project code. Snippets are logged and have no automatic undo or session backup.
Headless `ResourceSaver.save` keeps the UIDs in `.tres` and `.tscn` files. Save `.res` and `.scn`
files in the editor instead: a headless save drops UIDs from them, and `godot_uid check` can still say `ok`.
Use `godot_files` `write` for plain text such as a README.

A snippet you keep repeating, such as a cheat or a test setup, belongs in
`res://mcp/commands.gd` as a function with a `##` comment. Add it if the task allows new
project files, then use `godot_ext` `call`.

### 6. Save on purpose

When an editor prompt appears, read `godot_status` → `editor.dialogs`. Use `godot_editor dialog`
with a listed button ID and the exact title. Leave other dialogs to the developer. If a scene or
resource changed on disk and you cannot explain it, ask first (rule 7). For a scene, compare
the live `godot_scene read` tree with `godot_files read` before
choosing `open {reload: true}` or `save {overwrite: true}`. Scene diffs compare saved files.
Ask before discarding anyone's work, including with `discard: true`.

Check `godot_editor state` for `unsaved_resources`, `unsaved_scripts` and `changed_on_disk`.
For a conflicted resource, `godot_resource diff` shows disk and live values in that order.
Keep the disk copy with `read {reload: true, discard: true}` or the live copy with
`save {overwrite: true}`. Use `stop {save: true}` to save pending project scripts before shutdown.

Save live edits once, when complete. Use `godot_scene` `save` for scenes and `godot_resource`
`save` with `paths` for several resources. `godot_resource` `create` writes immediately.
`godot_resource` `edit` with `save: true` saves after the edit or after all `ops` succeed.
If a later save fails, check which files already reached disk before retrying.

**Keep what Godot writes.** Saving or importing can reorder sub-resources, reformat lines,
add IDs, drop defaults, update the format version or create sidecars. Keep these changes,
including rewrites of other loaded resources in `also_saved`. Never use Git, session revert
or manual edits to strip them out.

Report the rewrites and include them in any requested commit. Compare with the starting diff.
If you cannot separate them from unrelated developer edits, leave the file intact and flag it
before committing.

### 7. Stop at work that is not yours

The refusals below catch accidents. They do not make it safe to edit at the same time. When you
meet unsaved work or a file change that is not yours, stop, name it and ask. Don't work around it.

- "Paused by the developer" means they pressed Stop in the editor toolbar. Wait or ask; do not
  retry in a loop.
- A scene open with unsaved changes can only be edited live, never rewritten on disk. Saving it
  also writes the edits you did not make.
- A file that changed since you read it cannot be overwritten. Read it again and re-apply only if
  you, Godot or an agent you coordinate with made the change.
- `force: true` on `godot_session` `revert` discards work that is not yours. Use it only when the
  developer asked for exactly that.

## How it works

- **Editor.** Live edits appear in undo history as `MCP: …`. Check the result for `saved`.
  For example, `godot_node` `set_many` can write closed scenes directly. Check that the newest
  action is yours before using `godot_editor` `undo`.
- **Disk.** The server detects changes since a tool read and notifies a connected editor
  after writing. A read outside the server gives it no record to check.
- **Game.** To keep a value found by tuning a running game, write it to the scene or
  resource with the editor tools.
- **Session.** An editor call, file write or game input can start a session. Look for the Stop
  button in the editor and file backups under `.godot/mcp/backup/`. It ends after a quiet period, on
  `godot_session {action: "end"}`, or when you disconnect, with a toast that counts your edits.
  Ending it releases game input you hold or block. Review `outside_count` first. Use
  `paths {session, kind: "outside"}` or `kind: "files"` for full lists in this connection,
  even after `end`. Follow `next_offset`. `revert` takes one session at a time.
- **Without an editor.** Text and project-level work runs without one: files, scripts, the
  language server, validation, refactors, dependencies, uids, tests, export, docs, and games in
  `process` mode. Scene, node and most resource edits need an editor: connect to the developer's,
  or `godot_editor {action: "start", headless: true}`.
- **Toolsets.** A project can trim the tool list (`toolsets` in `godot-mcp.json`; the `code`
  preset keeps the coding tools). Check the setting if a tool is missing.

## Calling convention

- **Arguments.** Pass parameters directly. `godot_help {tool}` lists actions and marks optional
  parameters. Supply `action` when there is more than one choice.
- **Values are GDScript literals** in a JSON string: `"Vector2(10, 20)"`, `"Color(1, 0, 0, 1)"`,
  `"preload(\"res://ui/theme.tres\")"`, an enum constant by name (`"Control.PRESET_FULL_RECT"`).
  JSON numbers, booleans and strings work as they are. A new resource is `"StyleBoxFlat.new()"`
  or `{"type": "ShaderMaterial", …properties}`, also as items of a list:
  `["Item.new()", {"type": "Item", "price": 7}]`. Typed arrays and Packed arrays take their
  constructors (`"Array[Item]([preload(\"res://sword.tres\")])"`, `"PackedStringArray([\"a\"])"`)
  or a plain list, which the property types on assignment.
- **Node paths are relative to the scene root**: `"UI/HUD/Score"`, `"."` for the root. A property
  that holds a node takes such a path too, or `NodePath("../X")` relative to the node itself, as
  the scene file stores it.
- **Paths.** Use `res://` inside the project. Pass a `uid://` only where supported. When
  several games are running, pass the `run` ID returned by `godot_run`.
- **Batches.** Group related edits from one tool when `godot_help` marks each action
  `batchable: true`. Arguments beside `ops` supply defaults, so several properties of a node
  are `{action: "set", node, ops: [{property, value}, …]}`. If an edit fails, the editor undoes
  earlier edits in the batch. Wrong parameters are listed for all ops before anything runs.
  File saves are a separate step (rule 6).
- **Results list only what changed.** `verbose: true` returns more where an action's
  description mentions it. Large output is paged
  (`limit`, `offset`) or written to a file and returned as a path.
- **Errors.** Check the cause before retrying. An error suggesting `force` or `discard` does
  not grant permission to throw away the developer's work.

## Tool map

### Orientation

| Tool | Use it for |
| --- | --- |
| `godot_status` | First call of a task: engine version, project, editor connection, addon state, version mismatches, what is `running`, games, session, and the project commands that `godot_ext` can call. |
| `godot_help` | Every action of a tool (`tool` alone), or the parameters of one action. The authority on arguments. |
| `godot_docs` | Offline class reference and manual for the project’s engine. API diff defaults to 4.7 → 4.8. |

### Project and files

| Tool | Use it for |
| --- | --- |
| `godot_project` | Everything in `project.godot`: settings, input actions, autoloads, plugins, export presets, feature tags. `install_addon` repairs the addon's own entries. |
| `godot_files` | List, read and regex-search any file; `move` and `delete` (one path or a set) with sidecars and references; `restore` what the server deleted; `usages` by file; `write` for plain text; `copy_from` another Godot project with sidecars and imports. |
| `godot_uid` | Resolve `uid://` ↔ path; check and repair sidecars and references. |
| `godot_deps` | Dependency graph, cycles, unused assets (`transitive`, `exclude`, `ignore_referrers`, `type: "art"`), missing references, `impact` of a delete: what breaks, what still loads, what becomes unused. |
| `godot_refactor` | Project-wide rename of a node path, signal, `class_name` or property, moving an enum or const to another class (`member`), and resource replacement, across scripts and scenes. Previews first. |

### Editor

| Tool | Use it for |
| --- | --- |
| `godot_editor` | Start, stop, restart, connect; open, close and save scenes; selection, inspector, main screen, viewport camera; undo and redo; `rescan`; `wait` for a call that answered `running`; editor screenshot, output and errors. |
| `godot_session` | `status`, `paths`, `end`, `revert`, disk `usage` and `cleanup` of old captures and backups (automatic once per connection; preview by default). |
| `godot_exec` | GDScript in the editor, the game, or a fresh headless Godot (`target: "headless"`, with `args` and `env`) for plain-data and non-`@tool` project code. For inspection and for what no action covers, not a shortcut around the tools. |

### Scenes

| Tool | Use it for |
| --- | --- |
| `godot_scene` | Read a tree (filtered, paged); create, save, save as; instance and inherit scenes; diff two scene files; find nodes in every scene. |
| `godot_node` | Add, delete, duplicate, rename, reparent, reorder; get, set and reset properties (`props` lists what a node has); groups, metadata, script, owner, editable children, unique names; `set_many` across nodes and scenes. |
| `godot_signal` | Connections saved in a scene: connect, disconnect, list; the project-wide signal graph. |
| `godot_ui` | Control layout: anchor presets, size flags, theme overrides, focus neighbours; the audit of off-screen, overlapping and covered Controls. |

### Code

| Tool | Use it for |
| --- | --- |
| `godot_script` | Read, create from a typed template, patch (`edits` for several places in one checked write), write; comment out or remove functions by name; the `class_name` index and where classes are used (`uses`); a script's outline. |
| `godot_code` | Language server: symbols, hover, definition, references, rename, completion. |
| `godot_validate` | Type-check scripts, compile shaders, load-check scenes and resources and warn about `null` stored for typed exports; `changes` gives only what is new since the last check. |
| `godot_test` | Discover and run GUT, GdUnit4 or built-in tests. `discover` counts tests per file; add `path` or `verbose` for their names. Choose files and folders with `path` (one or a list) or a test with `name`. Use `repeat` for flaky tests and `verbose` for timings. |

### Content

| Tool | Use it for |
| --- | --- |
| `godot_resource` | Any `.tres`, and a resource held by a node property: read, preview, create (saves), edit (`save: true` saves), save (`paths`), duplicate, diff; scaffold a custom `Resource` class. |
| `godot_theme` | Theme items, StyleBox, LabelSettings and Font properties; apply a theme to Controls. |
| `godot_animation` | AnimationPlayers, libraries (`add_library` for an existing file), tracks and keys; retime and copy; pose at a time and screenshot. |
| `godot_animtree` | AnimationTree state machines, blend trees and blend-space points, in a scene's tree or a standalone `.tres` (`path`). |
| `godot_sprites` | SpriteFrames and AtlasTextures from folders, sheets or atlas JSON. |
| `godot_tilemap` | TileMapLayer cells, patterns and terrains; TileSet sources and layers. |
| `godot_shader` | `.gdshader` files, ShaderMaterial uniforms, VisualShader graphs. |
| `godot_particles` | GPU and CPU particles and their process material. |
| `godot_audio` | Buses and effects, AudioStreamPlayers, missing and unused audio. |
| `godot_l10n` | Translation keys, locales and text overflow audit. Use `set_many` with `entries: [{name, values}, …]` for one CSV write and reimport. |
| `godot_3d` | Meshes, materials, lights, Environment, cameras, CSG, GridMap, bakes. |
| `godot_physics` | Bodies, collision shapes, layers and masks by name, navigation, live path queries. |
| `godot_import` | Bulk import options, named choices and importer changes with a real reimport, importer defaults, audio loops, image metadata. |

### Run and observe

| Tool | Use it for |
| --- | --- |
| `godot_run` | Start, stop, list and wait for games: in the editor, or as a process of their own. Use `background: true` for muted rendering with simulated input. A runner or command-line scene runs with `start {mode: "process", headless: true, args, env, until_exit: true}`. |
| `godot_game` | The running tree and visibility checks, get, set, call, emit, pause, step, watch, wait (a condition, a signal or plain `seconds`), `near`, `tree` (`group`); `reload` hot-reloads changed shaders and resources; a changed script needs a new run. |
| `godot_input` | Actions, keys, mouse, touch, text, click by text, list visible controls with `find`; record and replay; `block` and `release`. |
| `godot_scenario` | Input, waits, asserts and screenshots in one call; `soak` repeats it with an error, FPS and leak report. |
| `godot_capture` | Full-size PNGs with fitted inline previews (`max` defaults to 960), optional `debug_draw` (staged: `from` a marker, or `frame` a node to fit it in view), tiles, frame sequences, recordings, visual baselines. |
| `godot_logs` | Game output and errors with script stacks, since the last read. |
| `godot_debug` | Breakpoints, wait for a break, stack and locals, eval, step. |
| `godot_perf` | Monitors, frame profile with 1% lows, snapshot counts and memory deltas, current `orphans`, spikes and shader stutter. `profile` and `spikes` take `code` to measure a hitch. |
| `godot_ext` | Commands the project defines in `res://mcp/commands.gd` (cheats, test setups). `timeout` defaults to 120 s. |
| `godot_export` | Presets, release, debug, pack and patch builds, export templates. |

## Choosing between tools

- **A node's property** is `godot_node` `set`. **A resource held by that property** (a material,
  a shape, a StyleBox) is `godot_resource` `edit` with `scene`, `node` and `property`. Do not
  replace the resource to change one of its fields.
- **Control layout** is `godot_ui`, not raw anchor and offset properties: a preset sets them
  together, as the editor's layout menu does.
- **A specialised node or resource** (animation, tile map, particles, theme, audio bus) goes to
  its content tool before `godot_node` or `godot_resource`: the content tool knows the type's
  structure.
- **Renames.** One symbol in code is `godot_code` `rename`, which also changes the scene
  connections that call a renamed method. Another name that lives in scenes (node path, signal,
  exported property, `class_name`) is `godot_refactor`.
- **Searching.** Text is `godot_files` `search`; nodes by type, group or script are `godot_scene`
  `find`; code symbols are `godot_code` `references`.
- **Editor state or game state.** `godot_node` changes what is saved; `godot_game` changes the
  running instance. `godot_editor` `screenshot` shows the editor; `godot_capture` shows the game.
- **Unknown API.** `godot_docs` before guessing; `godot_node` `props` before setting a property
  you have not seen.

## Working loop

1. **Orient.** `godot_status {action: "get"}`. Note the engine version: actions that need a newer
   Godot say so.
2. **Read before editing.** Note existing changes so you can recognize them after a save. Use
   `godot_scene` `read` with filters, `godot_node` `get` or `godot_script` `read` with a range.
3. **Edit** through the owning tool. Batch related actions that support `ops`.
4. **Check** the live result with `godot_scene` `read` or `godot_editor` `screenshot`.
5. **Save** live edits once. Then run `godot_validate` on the saved scenes, resources and scripts
   so the check reads the new files.
6. **Run when behaviour matters.** Play-test with `godot_run` → `godot_input` or
   `godot_scenario` → `godot_game`, `godot_capture`, `godot_logs` → stop the run. Release held
   input and lift an input block when the play-test ends, also when it failed. Project code and
   runner scenes run as in rule 4.
7. **Test** with `godot_test` `run` when the project has tests.
8. **Finish.** `godot_session {action: "end"}` when you are done. Tell the developer clearly that
   you are finished and they can edit again. Report what you saved, anything left unsaved,
   `also_saved` and the files Godot rewrote (keep them under rule 6), the files under
   `outside`, and any work outside the tools with the missing action.
