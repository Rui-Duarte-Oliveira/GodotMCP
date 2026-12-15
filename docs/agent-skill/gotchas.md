# godot-mcp: edge cases and version limits

Reference for [SKILL.md](SKILL.md). Read the section for the area you are working in when a call
behaves unexpectedly.

## Setup and stale state

- **Missing addon entries.** Check `project.addon` in `godot_status` for the files, plugin and
  `McpRuntime` autoload. After a stash or branch switch, use `godot_project {action: "install_addon"}`
  to restore missing entries. Updates back up the old addon under `.godot/mcp/`. If
  `godot_status` recommends a restart, wait for the developer to save their work first.
- **A class or autoload that exists on disk is reported unknown** (new `class_name`, new
  autoload): `godot_editor {action: "rescan"}` registers it. A changed script alone needs only
  `godot_validate`, which reloads it. If it persists,
  restart the editor once the developer has saved their work.
- **Editor busy or gone.** `godot_status` says when the editor is importing, and how the last one
  ended (a crash comes with its last output).
- **Imports after copies.** With a running editor, `godot_files` `copy_from` waits for import.
  Check `failed_imports`. Use `godot_import reimport` for new or existing assets even without
  an editor. Check `failed` for partial success. Use `get` for the available option labels.
  With `values`, `importer` filters a bulk edit. Without `values`, pass `path` and `importer`
  to change the importer. Check references before approving a type change.
- **Godot 4.4 and 4.5.** `godot_game` `reload` and `godot_exec` with `file` fail on scripts that
  have a `class_name`. Restart the run instead. Closing a scene after a
  save (`close: true`) needs 4.5.

## Values

- **Text properties** (String, StringName, NodePath) take plain text or one literal: `&"JOIN"`,
  `"JOIN"` and `JOIN` all store JOIN. Text that must keep its quotes needs escaping.
- **Lists of nodes** (`Array[Label]`) take scene-root paths: `["UI/Score", "UI/Lives"]`.
- **Enum properties** take the constant's name, with or without its class.
- **Typed arrays** take a plain list (`[preload("res://a.tres")]`); the property types it.
  `"Item.new()"` and `{"type": "Item", …}` items make new sub-resources.
- **Rewriting a resource file:** `godot_resource create {replace: true}` keeps its uid, so
  references by uid stay valid. Without an editor this needs Godot 4.6+. A file the editor just
  created is known by uid only after its scan (`godot_editor rescan`).

## Scenes and saves

- **Discarding a scene.** Use `godot_editor {action: "close", scene, discard: true}` (4.5+)
  only when the developer wants those changes discarded. Moves and deletes refuse dirty tabs.
  On 4.5+, moving a scene or folder reopens saved tabs at their new paths.
  `godot_editor` `state` lists tabs whose file is gone under `missing`.
- **Stale scene properties.** A scene keeps values for an `@export` that was removed or renamed;
  Godot drops them on load without a word. `godot_validate` `resources` warns about them.
- **A closed scene you edit is opened in a tab.** `godot_editor {action: "save", scene, close: true}`
  saves it and closes the tab again.
- **`also_saved`.** Godot can rewrite other loaded resources when saving. Keep and report
  these changes. Compare with the starting diff to identify developer edits before committing.
- **Partial saves.** A resource batch defers `edit` saves until the edits succeed. If saving
  then fails, check the error for files already saved and inspect `godot_session` `status`
  before retrying. Other edits may still be live in the editor.
- **`godot_node` `set_many` on closed scenes** rewrites their files and previews by default.
  Open scenes are edited live. On Godot 4.4 and 4.5, open binary scenes (`.scn`) with a
  UID first so the editor preserves it.
- **`godot_refactor` previews by default.** Repeat the same call with `dry_run: false` to apply.
  A property is renamed from its declaring script; receivers of unknown type are listed, not
  changed.
- **Nodes built in `godot_exec` need an `owner`** to be saved with the scene. Editor runs list
  the scenes they saved with their node count: a scene saved with 1 node lost its children.

## Sessions and revert

- `godot_session` `revert` restores the session's backed-up files. It cannot reverse arbitrary
  snippet writes. For an unsaved editor edit, check that the latest action is yours before
  using `godot_editor` `undo`.
- It refuses a file that is open with unsaved changes, a file that changed after you wrote it,
  and a scene you saved together with edits that were not yours.
- A session lasts as long as you keep making calls, so held input stays held until you release
  it or end the session.
- `outside` (`status`, `end`) lists files created or changed since the session began that the
  server did not write. They are not backed up, and `revert` cannot restore them. `end` counts
  the files of earlier sessions; `status` lists them.

## godot_exec

- `.godot/mcp/exec.log` records code or the script path, arguments and environment variable
  names. Keep secrets out of the code and arguments.
- Helpers go in top-level `func` blocks. `tree`, `scene` and `editor` (game: `root`) are typed, so
  `:=` works on them, but not on a Variant such as `get_node()`: write
  `var hud: Control = scene.get_node("UI/HUD") as Control`.
- **A snippet is not a node**: `get_tree()`, `get_node()` and `add_child()` on their own fail.
  Call them on the bindings (`tree`, `scene`, `root`).
- Arrays and dictionaries come back as JSON.
- A long builder belongs in a committed script with `func run()`, called with `file`.
- **In the editor, a script without `@tool` is a placeholder.** Run its methods with
  `target: "headless"` or in a game. On Godot 4.4, a failed editor call can return `null`
  without runtime error details. Verify the effect before assuming success.
- **`target: "headless"`** starts a fresh headless Godot of the project per call: autoloads run,
  every script is a real instance, no editor. Bindings: `tree`, `root`, `args` (also
  `OS.get_cmdline_user_args()`); `env` sets environment variables (only their names are logged).
  `tree.quit(n)` ends it without a `value`. A nonzero exit returns `exit_code`. `changed`
  lists up to 20 source files created or modified during the run, including concurrent edits.
  Read them again before writing through the server.
  On 4.6+, `uids_restored` lists files whose original `.tscn` or `.tres` header UID the addon
  put back during `ResourceSaver.save`. Godot can still omit external reference UIDs.
  Prefer editor saves for binary files and older engines. If `uids_lost` lists a path,
  put the listed `uid="uid://…"` back before the closing `]` on the file's first line
  before saving it in the editor, then run `godot_uid check`.
- Snippets list up to ten errors and warnings. `errors_omitted` counts additional entries.
  Snippet line numbers refer to the supplied code. Game log stacks use the generated script.
- Warnings are ignored in snippets, even those the project treats as errors.

## Code

- `godot_validate` uses the project's own warning settings. `path` takes files, folders, globs or
  a list; `session: true` checks the files you wrote. The first `changes` call only takes a
  baseline. After the server writes files, validation lists likely pre-existing issues last
  with `(earlier)`. These fall outside changed files and their dependents. A new problem
  since the last check of a file always counts as new.
- `godot_script patch` type-checks changed scripts after writing, including single edits.
  A batch of `edits` writes every edit or none. After an edit made another way, `godot_validate` alone is
  enough: it reloads scripts changed on disk first (`reloaded`). `godot_editor` `rescan` is for
  assets, imports and files the editor has not scanned. `ignore: ["CODE"]` leaves out a warning
  kind and counts it.
- **Script-editor conflict.** A script with unsaved changes in the script editor is not reloaded
  from disk. Direct writes to it are refused. Scene saves and Play can also save unrelated
  script tabs. If a file changed on disk since the tab loaded or saved it, `rescan` and
  `godot_validate` list the conflict and validation returns `ok: false`. Ask the developer
  which copy to keep. To discard editor edits with their consent, open the tab with
  `godot_editor script` and use `godot_editor dialog` with the reload button ID and `discard: true`.
  `stop {save: true}` saves project scripts. `discard: true` leaves unsaved scripts alone
  and refuses to quit until you resolve them.
  A clean tab can still show old text until Godot regains focus after a script reload.
- `godot_code` actions that take `symbol` without `line` point at its first occurrence in code.
  References and renames skip strings and comments. Check string-based calls separately.
- `godot_deps` `impact` also counts scripts that use a `class_name` or autoload name. On a
  folder it adds up every file in it. `breaks` fail to load or parse. `further` still load.
  `orphans` lose their last path from the game and may still have test callers.
- `godot_deps` `unused` sees only Godot's own formats; `named_elsewhere` lists files a build
  script or manifest names, which may still be needed.

## Tests

- **`godot_test run` can pass with a red CI.** `exit_code` and `warning` appear when the runner
  exited non-zero although no test failed; GdUnit4 exits 101 when tests leave orphan nodes
  (`orphans: N`). Free them, or a CI run fails.
- **String diffs** in GdUnit4 messages mark `[-…-]` for characters only in the expected value and
  `{+…+}` for characters only in the actual one: `'' vs 'queued'` reads `but was '[-queued-]'`.
- **Printed output** from a failing test appears in `output` for all three runners.
- **Repeated runs.** Use `repeat: N` to find tests that fail intermittently (`flaky`). Check
  `failed_runs` and `failed_runs_detail` even if the last run passed or the first timed out
  before reporting any tests. A timeout stops the repeats. See `notes` for skipped runs.

## Running and play-testing

- **`godot_run` `start`** returns once the current scene has run `_ready`. `replace: true` stops
  the previous run first.
- **Command-line runs.** With `until_exit: true`, check `exit_code` even when the tool succeeds.
  `output` holds the last 100 lines. Page through the rest with `godot_logs` `read` and `run`.
- **Determinism check.** Run the runner twice with `until_exit` (same seed, or different `args`)
  and compare the line that prints the state hash.
- **New UIDs.** Other processes read `.godot/uid_cache.bin`, which only the editor writes.
  A connected editor scans tool writes automatically. For a new file written without an
  editor, use its path or run `godot_editor start` first. After an outside copy, run
  `godot_editor rescan` before a headless run.
- **Embedded runs.** A start that answers `embedded: true` runs in the editor's Game view, which
  sets the window size. The Game view may float in its own window. For a check at full
  resolution, start with `mode: "process"`.
- `godot_logs read` counts distinct entries towards `limit`. Repeat counts cover one page.
  `skipped` counts older lines. Use `since: 0` and follow the cursor to read from the start.
- **Waits.** `godot_game` `wait` and `godot_scenario` waits and asserts evaluate the same
  expressions: `scene`, `tree`, `root`, autoloads by name, the scene's methods bare. Keep a wait
  under about 100 s; clients give up on a call at about 120 s.
- **Window focus.** Losing focus can release a held action while the session is still active.
  Use a headless process for action timing checks that need no window.
- **Timed holds** (`godot_input` `action` or `key` with `seconds`) return at once while the game
  holds the input. Use in-engine input for timed holds and omit `real`. Add `wait: true` to
  return after release so the next state read sees the effect. Otherwise, follow with a
  `godot_game` `wait` on a condition.
- **Fast events** (a 0.2 s animation): one game-side `godot_exec` that sends the input and samples
  over awaited frames is more reliable than separate calls.
- **The developer's mouse and keys reach a running game.** Captures say when the mouse moved a
  captured-mouse camera. `godot_input {action: "block"}` keeps their input out until
  `godot_input {action: "block", on: false}` or the session ends. This also blocks
  the agent's `real: true` input. In-engine input still works. A blocked press can still show
  in `is_action_just_pressed` for one frame.
- **After a play-test**, also a failed one: `godot_input {action: "release"}`, and lift a block.
- **A game stopped on a script error** says so, with file and line, in every refused call.
  `godot_debug {action: "continue"}` resumes it, even without a debug session.

## Screenshots and measuring

- **Screenshots are the largest results.** A small `max` is enough for framing and diagnosis;
  ask for more only for an acceptance shot. Check positions with `godot_game` `near` first.
- **Staged shots.** `from` (a Marker3D path), or `position` with `look_at`, shoots through a
  temporary camera; the game's own camera and HUD stay as they are. `hide` removes nodes from the
  shot.
- **`frame: "<node>"`** points that camera at a node and fits it in view (3D: from the front,
  20° down; `yaw`, `pitch`, `distance` change it; 2D: centred and zoomed). Hide what stands in
  front with `hide`.
- **A plain pause** for something to happen: `godot_game {action: "wait", seconds: 2}` (real
  seconds, also while paused). `godot_game` `tree {group}` finds a group's nodes anywhere.
- **Timed events** (animations, transitions) are caught by `godot_capture` `frames`.
- **One frame is not a measurement.** `godot_perf` `monitors` with `settle` and `frames` gives
  min, avg and max, and draw calls by pass. `process_max_ms` and `physics_max_ms` are peaks
  from Godot's last one-second interval. Process time includes rendering. Raw time monitors
  such as `time_process` use seconds, and raw memory monitors use bytes. For per-frame
  timings split into processing and rendering, use `godot_perf profile`.

## Docs

- `godot_docs` holds the class reference of the project's exact engine version, and the manual
  closest to it (4.6 or 4.7; 4.4 and 4.5 get 4.6).
