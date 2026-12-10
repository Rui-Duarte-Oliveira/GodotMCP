---
name: godot-mcp
description: Work in a Godot 4 project through the godot_* MCP tools instead of editing its files by hand — scenes, nodes, resources, import and project settings change live in the developer's open editor; run and play-test the game, debug, profile, test and export. Use for any Godot task when the godot_* tools are available, and before changing a .tscn, .tres, .import, .uid or project.godot file.
---

# Godot through godot-mcp

godot-mcp connects you to the developer's Godot editor and to the games it runs. A change made
through a `godot_*` tool is made by Godot itself: it appears in the open editor, is one undo step,
and reaches disk in Godot's own file format. The developer usually has the project open and keeps
working while you do.

This file says which tool owns which job and how the system behaves. It does not list parameters:
`godot_help {tool, action}` returns them, with an example, for any action. Edge cases and
version limits are in [gotchas.md](gotchas.md); read it when a call behaves unexpectedly.

## Rules

### 1. Godot's files are changed by Godot

Do not write these files with generic file tools (`Edit`, `Write`, `sed`, a shell redirect, a
patch). Reading them with any tool is fine.

| File | Change it with |
| --- | --- |
| `.tscn`, `.scn` | `godot_scene`, `godot_node`, `godot_signal`, `godot_ui` and the content tools |
| `.tres`, `.res` | `godot_resource`, or the content tool for its type (`godot_theme`, `godot_sprites`, `godot_tilemap`, `godot_audio`, …) |
| `.import` | `godot_import` |
| `.uid` sidecars, `uid://` references | `godot_uid`; they follow a file in `godot_files move` |
| `project.godot` | `godot_project` |
| `export_presets.cfg` | `godot_project` (`preset_edit`) |
| translation `.csv` | `godot_l10n` |
| anything under `.godot/` | nothing; it is Godot's cache |

Why this is a rule and not a preference:

- **Godot rewrites what you hand-write.** It serializes these files itself: ids, uids, the order of
  sub-resources, default values left out. A hand-edited file is put back into that form on the
  next save, so the developer gets a diff much larger than the change, in a commit that is not
  about it.
- **The editor does not see a text edit.** It works on its copy in memory. A file changed behind
  it gives the developer a reload prompt, or the editor saves its older copy over yours.
- **References break without an error.** Scenes and resources point at each other by `uid://` and
  through sidecar files. Text edits and copies can leave a reference that still parses and loads
  the wrong thing, or nothing.

### 2. Files are moved, renamed and deleted with `godot_files`

Never `mv`, `git mv`, `cp` or `rm` inside the project. `godot_files` `move` takes the `.uid` and
`.import` sidecars along and rewrites every `res://` reference as one change; `delete` refuses
while something still references the file. Check first with `godot_files` `usages` or
`godot_deps` `impact`. To remove many files, pass them together (`delete {paths: [...]}`):
references between them do not block it. `godot_files` `restore` brings back what the server
deleted. A copy is `godot_resource` `duplicate` or `godot_scene` `save_as`, so the
new file gets a uid of its own.

### 3. Scripts are text, but the tools are still the better path

`godot_script` (`.gd`) and `godot_shader` (`.gdshader`) check that the file did not change since
you read it, back it up for the session and reload it in the editor. A generic edit of an
existing script is acceptable. It then needs `godot_editor {action: "rescan"}` when an editor
runs, and `godot_validate` either way, and `godot_session` `revert` does not cover it.

### 4. When no action covers the change

In this order:

1. `godot_exec` in the editor. Godot still does the serializing, and the call is logged.
2. `godot_files` `write`. It is change-checked and backed up, refuses a scene that is open with
   unsaved changes, and reloads the file in the editor.

Never fall back to generic file tools, and tell the developer which tool was missing.

### 5. Save on purpose

Edits are live and unsaved. Save once, when the change is complete, and only what you changed
(`godot_scene` `save`, `godot_resource` `save`). A save can write more than the file you named:
Godot also saves loaded resources it considers edited. Those come back as `also_saved`; report
them.

**Keep what Godot writes.** A save, an import or the editor opening a file can change more than
you edited: lines you did not touch reordered or reformatted, ids and `uid://` references
added, defaults dropped, a new format version, new `.uid` or `.import` sidecars, other files in
`also_saved`. That is Godot putting its files into the form it wants; it is part of your change,
not noise. Do not undo it: no `git checkout`, `git restore`, `git stash` or hand edit to put
those lines back, no `godot_session` `revert` to get rid of them, and do not leave them out of a
commit of your change. Godot would only write them again on its next save. Tell the developer
which files Godot rewrote.

### 6. The developer's work wins

- "Paused by the developer" means they pressed Stop in the editor toolbar. Wait or ask; do not
  retry in a loop.
- A scene open with unsaved changes can only be edited live, never rewritten on disk.
- A file that changed since you read it cannot be overwritten. Read it again and re-apply.
- `force: true` on `godot_session` `revert` discards work that is not yours. Use it only when the
  developer asked for exactly that.

## How it works

Three parts, each with its own state:

| Part | Holds | Changed by | Lifetime |
| --- | --- | --- | --- |
| Editor (addon `addons/godot_mcp`) | Open scenes and loaded resources, in memory | Scene, node, resource and content tools | Until saved; every edit is an undo step named `MCP: …` |
| Disk | Project files | Saves, `godot_script`, `godot_files`, `godot_project`, `godot_refactor`, `godot_import` | Backed up once per session; `godot_session` `revert` restores |
| Game (autoload `McpRuntime`, debug runs) | The running scene tree | `godot_game`, `godot_input`, `godot_exec` with `target: "game"` | Gone when the run stops |

- **Editor edits.** A scene tool edits the scene as the editor has it open, and opens it in a tab
  if it was closed. Nothing is on disk until a save. `godot_editor` `undo` takes back the newest
  step; the developer can do the same with Ctrl+Z.
- **Disk edits.** The server writes text files itself and tells the editor, which reloads open
  scenes and scripts that have no unsaved changes. Every write is checked against what you last
  read.
- **Game edits** change the running instance only. To keep a value found by tuning the game,
  write it to the scene or resource with the editor tools.
- **Session.** Your first editor call starts a session: a toolbar indicator with a Stop button,
  and file backups under `.godot/mcp/backup/`. It ends after a quiet period, on
  `godot_session {action: "end"}`, or when you disconnect, with a toast that counts your edits.
  Ending it releases game input you hold or block. Long work spans several sessions: `end` and
  `status` list the files of earlier ones, and `revert` takes one session at a time.
- **Without an editor.** Text and project-level work runs without one: files, scripts, the
  language server, validation, refactors, dependencies, uids, tests, export, docs, and games in
  `process` mode. Scene, node and most resource edits need an editor: connect to the developer's,
  or `godot_editor {action: "start", headless: true}`.
- **Toolsets.** A project can trim the tool list (`toolsets` in `godot-mcp.json`). A tool named
  here that you do not have was turned off there.

## Calling convention

- **One tool per area, one `action` per call.** Arguments are flat and optional.
- **Values are GDScript literals** in a JSON string: `"Vector2(10, 20)"`, `"Color(1, 0, 0, 1)"`,
  `"preload(\"res://ui/theme.tres\")"`, an enum constant by name (`"Control.PRESET_FULL_RECT"`).
  JSON numbers, booleans and strings work as they are. A new resource is `"StyleBoxFlat.new()"`
  or `{"type": "ShaderMaterial", …properties}`.
- **Node paths are relative to the scene root**: `"UI/HUD/Score"`, `"."` for the root. A property
  that holds a node takes such a path too, or `NodePath("../X")` relative to the node itself, as
  the scene file stores it.
- **Files are `res://` paths or `uid://` ids.** Run ids (`"r1"`) and debug ids are the only
  handles.
- **Batches.** Every editing tool takes `ops: [{action, …}, …]`: one undo step per scene, rolled
  back everywhere if one op fails. Arguments beside `ops` apply to each op that does not set its
  own, so several properties of one node are `{action: "set", node, ops: [{property, value}, …]}`.
  Batch related edits; do not send one call per property.
- **Results list only what changed.** `verbose: true` returns more. Large output is paged
  (`limit`, `offset`) or written to a file and returned as a path.
- **Errors are one sentence that says what to do next.** Do that; do not retry the same call.

## Tool map

### Orientation

| Tool | Use it for |
| --- | --- |
| `godot_status` | First call of a task: engine version, project, editor connection, addon state, running games, session. |
| `godot_help` | Parameters and an example of any action. The authority on arguments. |
| `godot_docs` | Offline class reference and manual for the project's engine version; which version has an API. |

### Project and files

| Tool | Use it for |
| --- | --- |
| `godot_project` | Everything in `project.godot`: settings, input actions, autoloads, plugins, export presets, feature tags. `install_addon` repairs the addon's own entries. |
| `godot_files` | List, read and regex-search any file; `move` and `delete` (one path or a set) with sidecars and references; `restore` what the server deleted; `usages` by file; `write` for plain text. |
| `godot_uid` | Resolve `uid://` ↔ path; check and repair sidecars and references. |
| `godot_deps` | Dependency graph, unused assets (`transitive`, `exclude`, `ignore_referrers`, `type: "art"`), missing references, `impact` of a delete: what breaks, what still loads, what becomes unused. |
| `godot_refactor` | Project-wide rename of a node path, signal, `class_name` or property, moving an enum or const to another class (`member`), and resource replacement, across scripts and scenes. Previews first. |

### Editor

| Tool | Use it for |
| --- | --- |
| `godot_editor` | Start, stop, restart, connect; open, close and save scenes; selection, inspector, main screen, viewport camera; undo and redo; `rescan`; editor screenshot, output and errors. |
| `godot_session` | Status, `end`, `revert`. |
| `godot_exec` | GDScript in the editor or the game. For inspection and for what no action covers, not a shortcut around the tools. |

### Scenes

| Tool | Use it for |
| --- | --- |
| `godot_scene` | Read a tree (filtered, paged); create, save, save as; instance and inherit scenes; diff two scene files; find nodes in every scene. |
| `godot_node` | Add, delete, duplicate, rename, reparent, reorder; get, set and reset properties (`props` lists what a node has); groups, metadata, script, owner, editable children, unique names; `set_many` across nodes and scenes. |
| `godot_signal` | Connections saved in a scene: connect, disconnect, list; the project-wide signal graph. |
| `godot_ui` | Control layout: anchor presets, size flags, theme overrides, focus neighbours; the off-screen and overlap audit. |

### Code

| Tool | Use it for |
| --- | --- |
| `godot_script` | Read, create from a typed template, patch, write; comment out or remove functions by name; the `class_name` index and where classes are used (`uses`); a script's outline. |
| `godot_code` | Language server: symbols, hover, definition, references, rename, completion. |
| `godot_validate` | Type-check scripts, compile shaders, load-check scenes and resources; `changes` gives only what is new since the last check. |
| `godot_test` | Discover and run GUT, GdUnit4 or built-in tests. |

### Content

| Tool | Use it for |
| --- | --- |
| `godot_resource` | Any `.tres`, and a resource held by a node property: read, create, edit, save, duplicate, diff; scaffold a custom `Resource` class. |
| `godot_theme` | Theme items, StyleBox, LabelSettings and Font properties; apply a theme to Controls. |
| `godot_animation` | AnimationPlayers, libraries, tracks and keys; retime and copy; pose at a time and screenshot. |
| `godot_animtree` | AnimationTree state machines and blend trees. |
| `godot_sprites` | SpriteFrames and AtlasTextures from folders, sheets or atlas JSON. |
| `godot_tilemap` | TileMapLayer cells, patterns and terrains; TileSet sources and layers. |
| `godot_shader` | `.gdshader` files, ShaderMaterial uniforms, VisualShader graphs. |
| `godot_particles` | GPU and CPU particles and their process material. |
| `godot_audio` | Buses and effects, AudioStreamPlayers, missing and unused audio. |
| `godot_l10n` | Translation keys, locales, the per-locale text overflow audit. |
| `godot_3d` | Meshes, materials, lights, Environment, cameras, CSG, GridMap, bakes. |
| `godot_physics` | Bodies, collision shapes, layers and masks by name, navigation. |
| `godot_import` | Import options with a real reimport, importer defaults, audio loops, image metadata. |

### Run and observe

| Tool | Use it for |
| --- | --- |
| `godot_run` | Start, stop, list and wait for games: in the editor, or as a process of their own. |
| `godot_game` | The running tree: get, set, call, emit, pause, step, watch, wait, `near`; `reload` hot-reloads changed scripts and resources. |
| `godot_input` | Actions, keys, mouse, touch, text, click by text; record and replay; `block` and `release`. |
| `godot_scenario` | Input, waits, asserts and screenshots in one call; `soak` repeats it with an error, FPS and leak report. |
| `godot_capture` | Game screenshots, tiles, frame sequences, recordings, visual baselines. |
| `godot_logs` | Game output and errors with script stacks, since the last read. |
| `godot_debug` | Breakpoints, wait for a break, stack and locals, eval, step. |
| `godot_perf` | Monitors, frame profile, object snapshots and leak diff, spikes, shader stutter. |
| `godot_ext` | Commands the project defines in `res://mcp/commands.gd` (cheats, test setups). |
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
- **Renames.** One symbol in code is `godot_code` `rename`. A name that also lives in scenes (node
  path, signal, exported property, `class_name`) is `godot_refactor`.
- **Searching.** Text is `godot_files` `search`; nodes by type, group or script are `godot_scene`
  `find`; code symbols are `godot_code` `references`.
- **Editor state or game state.** `godot_node` changes what is saved; `godot_game` changes the
  running instance. `godot_editor` `screenshot` shows the editor; `godot_capture` shows the game.
- **Unknown API.** `godot_docs` before guessing; `godot_node` `props` before setting a property
  you have not seen.

## Working loop

1. **Orient.** `godot_status {action: "get"}`. Note the engine version: actions that need a newer
   Godot say so.
2. **Read before editing.** `godot_scene` `read` with filters, `godot_node` `get`, `godot_script`
   `outline`. Prefer a narrow read to a whole file.
3. **Edit** through the owning tool, batched with `ops`. Prefer small edits to regenerating a
   scene or script.
4. **Check.** `godot_validate` for code and for scenes that must still load; `godot_scene` `read`
   or `godot_editor` `screenshot` for the result.
5. **Save** what you changed, once.
6. **Run when behaviour matters.** `godot_run` → `godot_input` or `godot_scenario` →
   `godot_game`, `godot_capture`, `godot_logs` → stop the run. Release held input and lift an
   input block when the play-test ends, also when it failed.
7. **Finish.** `godot_session {action: "end"}` when you are done. Tell the developer what you
   saved, including `also_saved` and the files Godot rewrote, and keep those changes (rule 5).
