## Godot (godot-mcp tools)

Start with `godot_status {action: "get"}`. Check the project and editor before changing anything.
Use `godot_help {tool}` for the available actions and their parameters.

- Expect to be the only one changing the project until you finish. If you meet unsaved work
  you did not make, or a file changed by someone else, stop and ask the developer.
- Several agents can read at the same time. Let only one change the project at a time, also with
  other tools: a scene save, undo, revert or restart acts on everyone's edits. Save before you
  hand over. On your turn, read files again before editing and always pass `scene`. Give parallel
  jobs separate output paths.
- Use the `godot_*` tools for every project change and run. If no tool covers
  a job, name the missing action before going outside the tools and in your final report.
- **Do not edit Godot's files as text.** `.tscn`, `.tres`, `.import`, `.uid`, `project.godot` and
  `export_presets.cfg` are changed with their tools (`godot_scene`, `godot_node`,
  `godot_resource`, `godot_import`, `godot_uid`, `godot_project`). Reading is fine.
  A text edit can conflict with the editor's in-memory copy.
- **Move, rename and delete with `godot_files`** so moves include sidecars and references.
- Use `godot_script` for `.gd` and `godot_shader` for `.gdshader`. For several script edits,
  use `godot_script` `patch` with `edits`. After any outside script edit, run `godot_validate`.
- **Save, change all scripts, restart the editor once, continue.** The open editor keeps the old
  version of a script it has loaded and refuses scene and resource work until `godot_editor restart`.
- Run project code with `godot_exec` and `target: "headless"`, runner scenes with
  `godot_run start {mode: "process", until_exit: true}`, and tests with `godot_test`.
- If no action covers an editor change, use `godot_exec`. Snippets have no automatic undo
  or backup. Use `godot_files` `write` for plain text.
  Never bypass a pause, a refused overwrite or disabled execution.
- Values are GDScript literals (`"Vector2(10, 20)"`, `"preload(\"res://x.tres\")"`). Node paths
  are relative to the scene root. Use `ops` for actions marked `batchable` in `godot_help`.
- Script and file writes reach disk immediately. Save live edits with `godot_scene` `save` or
  `godot_resource` `save`, then validate the saved files.
- **Keep what Godot writes.** Keep reordering, formatting, IDs, dropped defaults, sidecars and
  rewrites in `also_saved`, even in files you never edited directly. Never discard them with
  Git, `godot_session` `revert` or a hand edit. Report them and include them in any requested
  commit. Preserve unrelated developer edits separately.
- Scene and resource edits change what is saved; `godot_game` changes only the running game.
- "Paused by the developer" means they pressed Stop: wait or ask, do not retry in a loop. If a
  file changed since you read it and you can explain the change, read it again before you write.
- Play-test with `godot_run` → `godot_input` or `godot_scenario` → `godot_capture`,
  `godot_logs`. Afterwards `godot_input {action: "release"}` and lift any input block.
- When done, `godot_session {action: "end"}` and tell the developer clearly that you are finished
  and what is unsaved. `godot_session {action: "revert"}` restores the files backed up for that
  session. Use `force: true` only at the developer's explicit request.
