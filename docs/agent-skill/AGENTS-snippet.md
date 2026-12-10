## Godot (godot-mcp tools)

This project is a Godot 4 game. Work in it through the `godot_*` MCP tools: a change made through
them is made by Godot itself, live in the developer's open editor, undoable, and saved in Godot's
own file format.

- **Do not edit Godot's files as text.** `.tscn`, `.tres`, `.import`, `.uid`, `project.godot` and
  `export_presets.cfg` are changed with their tools (`godot_scene`, `godot_node`,
  `godot_resource`, `godot_import`, `godot_uid`, `godot_project`). Godot rewrites a hand-edited
  file on its next save, which produces a large unrelated diff, and the open editor does not see
  the change. Reading them is fine.
- **Move, rename and delete with `godot_files`**, never `mv` or `rm`: sidecars and references
  move with the file.
- **Scripts** (`.gd`, `.gdshader`): prefer `godot_script` and `godot_shader`. After a plain text
  edit, call `godot_editor {action: "rescan"}` and `godot_validate`.
- **No action for the change?** `godot_exec` in the editor first, then `godot_files` `write`.
  Never a generic file tool.
- Start with `godot_status {action: "get"}`. Parameters of any action: `godot_help {tool, action}`.
- Values are GDScript literals (`"Vector2(10, 20)"`, `"preload(\"res://x.tres\")"`). Node paths
  are relative to the scene root. Batch related edits with `ops: [...]`.
- Edits are live and unsaved. Save once, when the change is complete (`godot_scene` `save`), and
  report the `also_saved` files a save lists.
- **Keep what Godot writes.** A save or import can change lines and files you did not edit
  (reordering, ids, uids, sidecars, `also_saved`). That is Godot's own format, part of your
  change: do not revert it with git, `godot_session` `revert` or a hand edit, and do not leave it
  out of a commit.
- Scene and resource edits change what is saved; `godot_game` changes only the running game.
- "Paused by the developer" means they pressed Stop: wait or ask, do not retry in a loop. A file
  that changed since you read it must be read again before you write it.
- Play-test with `godot_run` → `godot_input` or `godot_scenario` → `godot_capture`,
  `godot_logs`. Afterwards `godot_input {action: "release"}` and lift any input block.
- When done, `godot_session {action: "end"}`. `godot_session {action: "revert"}` restores the
  files the session wrote; pass `force: true` only when the developer asks for that.
