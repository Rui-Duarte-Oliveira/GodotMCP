# godot-mcp: edge cases and version limits

Reference for [SKILL.md](SKILL.md). Read the section for the area you are working in when a call
behaves unexpectedly.

## Setup and stale state

- **Missing addon entries.** Check `project.addon` in `godot_status` for the files, plugin and
  `McpRuntime` autoload. After a stash or branch switch, use `godot_project {action: "install_addon"}`
  to restore missing entries. Updates back up the old addon under `.godot/mcp/`. If
  `godot_status` recommends a restart, wait for the developer to save their work first.
- **A class or autoload that exists on disk is reported unknown** (new `class_name`, new
  autoload): `godot_editor {action: "rescan"}` registers it. If it persists,
  restart the editor once the developer has saved their work.
- **Editor busy or gone.** `godot_status` says when the editor is importing, and how the last one
  ended (a crash comes with its last output).
- **An editor answer with `running`.** The work goes on in Godot. Collect its result with
  `godot_editor {action: "wait"}`, which also gives the error if it fails. The next long call
  drops an uncollected result and only warns if it was an error. For a refused edit, retry later.
  Closing the editor cannot cancel a headless snippet. Cancel that request in your client.
- **Imports after copies.** `godot_files copy_from` lists files already written under `copied`.
  Check `failed_imports` and `failed_scripts` for a partial reload. For a pending reload,
  check `reload_error` and rescan. Restart once for `restart_required`. Leave the copy in place.
  Use `godot_import reimport` for new or existing assets even without
  an editor. Check `failed` for partial success. Use `get` for the available option labels.
  With `values`, `importer` filters a bulk edit. Without `values`, pass `path` and `importer`
  to change the importer. Check references before approving a type change.
- **Godot 4.4 and 4.5.** `godot_exec` with `file` fails on scripts that have a `class_name`.
  Closing a scene after a
  save (`close: true`) needs 4.5.

- **macOS (experimental).** `real: true` input is not available. Use in-engine input, and `Cmd`
  instead of `Ctrl` for Godot's own shortcuts (`Cmd+C`). A `background` game can show and take
  focus while it starts.

## Project copies

- One connection has one open project and one session, and subagents share both. An agent that
  writes in another copy needs its own connection there.
- A folder copy must leave out `.godot/mcp`, or its server connects to the first project's editor.
- To start Godot on a copy from a shell, put `GODOT_MCP_WORKER=1` on that one command. The
  plugin then stays idle, so `project.godot` needs no change. Never set it globally.
- Copies share `user://`, because Godot picks that folder by the project's name.

## Values

- **Dropped packed arrays.** The editor can discard assignments to a non-`@tool` script's
  `@export var codes: PackedStringArray = []`. Declare `@export var codes: PackedStringArray`
  without the initializer. An explicit `PackedStringArray()` also works but can add a redundant
  `codes = null` to saved files. `godot_validate` leaves that `null` out of its warnings.

- **Text properties** (String, StringName, NodePath) take plain text or one literal: `&"JOIN"`,
  `"JOIN"` and `JOIN` all store JOIN. Text that must keep its quotes needs escaping.
- **Lists of nodes** (`Array[Label]`) take scene-root paths: `["UI/Score", "UI/Lives"]`.
- **Enum properties** take the constant's name, with or without its class.
- **Typed arrays** take a plain list (`[preload("res://a.tres")]`); the property types it.
  `"Item.new()"` and `{"type": "Item", …}` items make new sub-resources.
- **Typed dictionaries** as JSON objects read each key as the key type (`"1"`,
  `"preload(\"res://a.tres\")"`) and make new sub-resources from values like typed arrays do.
- **Rewriting a resource file:** `godot_resource create {replace: true}` keeps its uid, so
  references by uid stay valid. Without an editor, a `.res` file needs Godot 4.6+ for this. A file the editor just
  created is known by uid only after its scan (`godot_editor rescan`).

## Scenes and saves

- **Discarding a scene.** Use `godot_editor {action: "close", scene, discard: true}` (4.5+)
  only when the developer wants those changes discarded. Moves and deletes refuse dirty tabs.
  On 4.5+, moving a scene or folder reopens saved tabs at their new paths.
  `godot_editor` `state` gives the number of tabs as `open_count`, lists them under `open` with
  `verbose: true`, and always lists tabs whose file is gone under `missing`.
- **Stale scene properties.** A scene keeps values for an `@export` that was removed or renamed;
  Godot drops them on load without a word. `godot_validate` `resources` warns about them, and
  reports connections to methods that no longer exist as errors.
- **`null` stored for a typed export.** A line such as `size = null` for `size: int` can be a lost value;
  Godot loads the default instead. `godot_validate` `resources` warns about them in `.tres` files and
  scenes, but not in `.res` files or on nodes of instanced scenes. Set the right value and save.
- **A closed scene you edit is opened in a tab.** `godot_editor {action: "save", scene, close: true}`
  saves it and closes the tab again. The first such edit of a connection says so (4.5+).
- **Extensions not in lower case.** Godot saves `Main.TSCN` in the text format of a resource, not of
  a scene. It still loads, but `godot_scene` `find` and `diff` cannot read it. Move it to
  another name that ends in `.tscn` before editing.
- **`also_saved`.** Godot can rewrite other loaded resources when saving. Keep and report
  these changes. Compare with the starting diff to identify developer edits before committing.
- **Partial saves.** A resource batch defers `edit` saves until the edits succeed. If saving
  then fails, check the error for files already saved and inspect `godot_session` `status`
  before retrying. Other edits may still be live in the editor.
- **`godot_node` `set_many` on closed scenes** rewrites their files and previews by default.
  Open scenes are edited live. On Godot 4.4, open binary scenes (`.scn`) with a
  UID first so the editor preserves it.
- **`godot_refactor` previews by default.** Repeat the same call with `dry_run: false` to apply.
  A property is renamed from its declaring script; receivers of unknown type are listed, not
  changed.
- **Nodes built in `godot_exec` need an `owner`** to be saved with the scene. Editor runs list
  scenes under `changed` with their node counts. Check for missing children. Changes can also
  come from other writers. Read the file again before editing it.

## Sessions and revert

- `godot_session` `revert` restores the session's backed-up files. It cannot reverse arbitrary
  snippet writes. For an unsaved editor edit, check that the latest action is yours before
  using `godot_editor` `undo`.
- It refuses a file that is open with unsaved changes, a file that changed after you wrote it,
  and a scene or resource you saved together with edits that were not yours.
- Without `session` it reverts your connection's current or last session. A new connection gets
  the ID of the project's newest session instead: pass it only if that work is yours.
- `save` without `scene` refuses when the current scene has no unsaved changes and another one
  has. Pass `scene`.
- A session lasts as long as you keep making calls, so held input stays held until you release
  it or end the session. After a quiet period the editor shows "Agent finished" even if you are
  still working, so tell the developer yourself when you are done.
- `outside` lists observed changes without a session backup, deleted files and `project.godot`
  included. `revert` cannot restore them. It leaves out imported assets such as images.
  `earlier_outside` has those of earlier sessions, also ones that ended after a quiet period.
  `status` and `end` put counts and outside changes first. Large lists show examples and
  folder counts. For earlier sessions, pass `earlier_next_offset` back as `status`'s `offset`.
  Use `paths` with the session ID, `kind: "files"` or `"outside"`, and `offset` from
  `next_offset` to recover all paths. This history lasts until disconnect.
- Once per connection, the first call that changes or captures something also removes old files
  from `.godot/mcp/` and says so. Captures last `days` (7) and fit `max_mb` (256 MiB), but none
  go within a day. Backups, with the deleted files `restore` can bring back, last 30 days, or 15
  when another version of the server made them. Your own sessions and the 10 newest others
  always stay. This is irreversible: copy a capture you need
  for longer with `save`, and `revert` or `restore` old work before other edits.
- `godot_session cleanup` previews the same removal. `apply: true` deletes. `days` and `max_mb`
  affect captures only. `backups_of_deleted_files` names the sessions whose copies of deleted
  files would go. Saved project copies, named replays, unknown files and output from other live
  servers stay and do not count towards `max_mb`. `excess_bytes` is how far all of `out/` still
  exceeds it. `skipped` counts what changed or could not be removed.

## godot_exec

- `.godot/mcp/exec.log` records code or the script path, arguments and environment variable
  names, and the arguments of `godot_ext` calls. Keep secrets out of the code and arguments.
- Helpers go in top-level `func` blocks. `tree`, `scene` and `editor` (game: `root`) are typed, so
  `:=` works on them, but not on a Variant such as `get_node()`: write
  `var hud: Control = scene.get_node("UI/HUD") as Control`.
- **A snippet is not a node**: `get_tree()`, `get_node()` and `add_child()` on their own fail.
  Call them on the bindings (`tree`, `scene`, `root`).
- Arrays and dictionaries come back as JSON.
- A long builder belongs in a committed script with `func run()`, called with `file`. A script outside
  the project is refused: pass its text as `code`, or write it under `user://` with `godot_files`.
- **In the editor, a script without `@tool` is a placeholder.** Run its methods with
  `target: "headless"` or in a game. On Godot 4.4, a failed editor call can return `null`
  without runtime error details. Verify the effect before assuming success.
- **`target: "headless"`** starts a fresh headless Godot of the project per call: autoloads run,
  every script is a real instance, no editor. Bindings: `tree`, `root`, `args` (also
  `OS.get_cmdline_user_args()`); `env` sets environment variables (only their names are logged).
  `tree.quit(n)` ends it without a `value`. A nonzero exit returns `exit_code`. `changed`
  lists up to 20 source files created or modified during the run, including concurrent edits.
  Read them again before writing through the server.
  Godot drops UIDs in a headless `ResourceSaver.save`. The addon puts them back in `.tscn` and
  `.tres` files, also those of the files they use, and lists the files in `uids_restored`.
  Save `.scn` and `.res` files in the editor: they lose the UIDs of the files they use, and
  before Godot 4.6 also their own. Restore a file in `uids_lost` from version control.
- Snippets list up to ten errors and warnings. `errors_omitted` counts additional entries.
  Snippet line numbers refer to the supplied code. Game log stacks use the generated script.
- **A snippet that times out in a game** may still be running, because GDScript cannot be
  stopped. The game answers other calls meanwhile. Give loops that `await` an end of their own.
- Warnings are ignored in snippets, even those the project treats as errors.

## Code

- `godot_validate` uses the project's own warning settings. `path` takes files, folders, globs or
  a list; `session: true` checks the files you wrote. The first `changes` call only takes a
  baseline. After the server writes files, validation lists likely pre-existing issues last
  with `(earlier)`. These fall outside changed files and their dependents. A new problem
  since the last check of a file always counts as new.
- **"The language server disconnected during the check"** means that the editor was stopped, or that a
  new class or a changed `project.godot` replaced the headless language server. Run the check again.
- `godot_script patch` type-checks changed scripts after writing, including single edits.
  A batch of `edits` writes every edit or none. After an edit made another way, `godot_validate` alone is
  enough. `godot_editor` `rescan` is for
  assets, imports and files the editor has not scanned. `ignore: ["CODE"]` leaves out a warning
  kind and counts it.
- **"The editor still runs the old version of …".** Godot cannot safely reload a script that others
  extend or that objects use: values can move to another variable, new exports can be saved as
  `null` and the editor can crash. So the server refuses calls that load or save project files until
  `godot_editor restart`, also when the old text comes back. Finish all script changes first.
  If a scene or resource was unsaved when a script changed outside the server, those edits cannot be
  saved any more. `restart {discard: true}` drops them, so ask first if they are not yours.
  `godot_editor stop {save: true}` before the changes and `start` after them works too.
  MCP checks its own writes even under `.gdignore`. For changes made outside MCP to scripts the
  editor does not index, stop the editor first. It may miss those changes.
- **A script stays broken after what it uses was fixed**, although `godot_validate` is clean:
  restart the editor.
- **"unexpectedly holds null".** A script reload can leave a typed field in a state that undo
  cannot restore. Node and resource edits refuse the field before assigning values. Avoid saving
  the affected files. Check for unsaved work before `godot_editor restart` and ask before discarding it.
- **Unsaved MeshLibrary.** A rebuild replaces meshes. Save or undo pending changes to the library
  first, checking with the developer if the edits are theirs.
- **Changed exports.** Edits to a resource, or to a node property its script declares, check
  the script and its bases first, even if the old property still exists in the editor.
  Resolve unsaved typing or compilation errors before retrying. Reads and a node's engine
  properties (`position`, theme overrides) work meanwhile. `godot_editor rescan` lists
  `failed_scripts` separately from `reloaded` and `conflicts`.
- **Script-editor conflict.** A script with unsaved changes in the script editor belongs to the
  developer. Direct writes to it are refused. Scene saves and Play can also save unrelated
  script tabs. If a file changed on disk since the tab loaded or saved it, `rescan` and
  `godot_validate` list the conflict and validation returns `ok: false`. Ask the developer
  which copy to keep. To discard editor edits with their consent, open the tab with
  `godot_editor script` and use `godot_editor dialog` with the reload button ID and `discard: true`.
  `stop {save: true}` saves project scripts. `discard: true` leaves unsaved scripts alone
  and refuses to quit until you resolve them. Afterwards the editor needs a restart.
- **Developer's resource changes.** `godot_editor state` names an unsaved one in
  `unsaved_action`. `stop` and `restart` refuse until the developer saves a scene, which also
  saves resources, or undoes the change. `force` does not skip this while the
  editor answers. Until then, writes, moves,
  deletes and session reverts also refuse each loaded `.tres` or `.res` that differs from its file.
- `godot_code` actions that take `symbol` without `line` point at its first occurrence in code.
  References and renames skip strings and comments. Check string-based calls separately. Renaming
  a method also changes the scene connections that call it. Its `warnings` list animation tracks
  that call it and connections it could not resolve.
- `godot_deps` `impact` also counts scripts that use a `class_name` or autoload name. On a
  folder it adds up every file in it. `breaks` fail to load or parse. `further` still load.
  `orphans` lose their last path from the game and may still have test callers.
- `godot_deps unused` finds unreferenced files, including `.ogv` video. A single
  `offset` pages both `unused` and `named_elsewhere` (mentions in manifests or scripts).
  Follow whichever of `next_offset` and `named_elsewhere_next_offset` remains. Compare
  counts with `total` and `named_elsewhere_total`. Keep filters and the project unchanged
  while paging. A second pass with `transitive: true` and no art filter finds whole chains.
  Review runtime paths, directory enumeration, export scripts and unreadable binaries.
  Check `impact` on the proposed group and test the affected flows before deleting anything.
- Use `godot_l10n set_many` with one entry per translation key, for example
  `entries: [{name: "PLAY", values: {en: "Play", es: "Jugar"}}]`. Duplicate keys or unknown
  locales stop the whole batch before writing. Use `add_locale` first for new columns.

## Tests

- **Parallel tests.** Each run gets a separate report folder and temporary Godot user data
  directory on Windows and Linux. macOS uses a temporary HOME where supported. The project,
  import cache, files written under `res://` and any absolute paths remain shared.

- **Long tests.** A named run returns immediately. Each `godot_test wait` waits up to 45 seconds.
  Cancelling the wait leaves the report available. Collect it once before changing projects or
  disconnecting. Use `godot_test status` to find outstanding names and the most recent test.
- **Several paths.** `path` takes a list of scripts and folders. A script that a listed folder also
  holds runs once. A listed path where nothing ran is named in `warning`, or in `notes` when `name`
  filters the tests. GdUnit4 runs no test at all while a selected file does not compile.
- **Finding tests.** GUT discovery includes `dirs` and `tests` from `.gutconfig.json` unless you pass
  `path`. GUT folder scans match the configured suffix exactly. Pass an uppercase `.GD` file directly
  or use a matching suffix. GdUnit4 requires lowercase extensions.
- **`godot_test run` can pass with a red CI.** `exit_code` and `warning` appear when the runner
  exited non-zero although no test failed; GdUnit4 exits 101 when tests leave orphan nodes
  (`orphans: N`). Free them, or a CI run fails.
- **GdUnit4 strings.** Short comparisons show both values. Longer diffs mark `[-…-]` for
  characters only in the expected value and `{+…+}` for characters only in the actual one.
- **Printed output** from a failing test appears in `output` for all three runners.
- **Repeated runs.** Use `repeat: N` to find tests that fail intermittently (`flaky`). Check
  `passed_per_run`, `failed_runs` and `failed_runs_detail` even if the last run passed or the first timed out
  before reporting any tests. A timeout stops the repeats. See `notes` for skipped runs.

## Running and play-testing

- **`godot_run` `start`** reports `ready` when the runtime helper connects. Check
  `startup_errors` and `first_error` for errors observed by then. Later errors appear in
  `godot_logs`. `replace: true` stops the previous run first.
- **Command-line runs.** With `until_exit: true`, check `exit_code` even when the tool succeeds.
  `output` holds up to 100 lines: early errors and the last lines, with repeats folded. Page
  through the rest with `godot_logs` `read` and `run`.
- **Engine options in `args`** (`--resolution`, `--max-fps`, …) reach only the game. Start with
  `mode: "process"` and set the window, VSync or frame cap in `godot_exec`, for example
  `DisplayServer.window_set_size(Vector2i(1920, 1080))`.
- **Crashes.** The interrupted call and `godot_run` `list` say `crashed` with the signal. Read
  the backtrace with `godot_logs`, or in `.godot/mcp/game-crash.log` for a run in the editor.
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
- **Real input on Windows** needs the game window in front. When Windows refuses that, the call says
  so. Use in-engine input, or ask the developer to leave the desktop free.
- **Window focus.** Losing focus can release a held action while the session is still active.
  Use a headless process for action timing checks that need no window.
- **Timed holds** (`godot_input` `action` or `key` with `seconds`) return at once while the game
  holds the input. Use in-engine input for timed holds and omit `real`. Add `wait: true` to
  return after release so the next state read sees the effect. Otherwise, follow with a
  `godot_game` `wait` on a condition.
- **Fast events** (a 0.2 s animation): one game-side `godot_exec` that sends the input and samples
  over awaited frames is more reliable than separate calls.
- **Click buttons with `godot_input` `mouse`.** Emitting `pressed` skips the input path, so it
  works even when the button is disabled or covered. A click with `node` or `text` returns a
  `warning` when another Control took it. `godot_ui` `audit` lists
  completely `covered` buttons.
- **The developer's mouse and keys reach a running game.** Captures say when the mouse moved a
  captured-mouse camera. `godot_input {action: "block"}` keeps their input out until
  `godot_input {action: "block", on: false}` or the session ends. This also blocks
  the agent's `real: true` input. In-engine input still works. A blocked press can still show
  in `is_action_just_pressed` and `is_action_just_released` for one frame.
- **A covered game window can almost stop on Linux.** The desktop hardly draws a window nobody
  sees, so timers and animations barely advance while seconds pass.
  `godot_game {action: "wait", seconds: 1}` then reports almost no `frames`. Turn VSync off before you call a game slow or frozen:
  `godot_exec {action: "run", target: "game", code: "DisplayServer.window_set_vsync_mode(DisplayServer.VSYNC_DISABLED)\nEngine.max_fps = 60"}`,
  or start the game with `background: true`, which does this by itself. A game that turns VSync
  on later, for example from its saved options, needs the call again.
- **A long `godot_exec` or `godot_ext` call in a game the editor started** holds up every editor
  call, also `godot_run stop`, until it ends or times out. Keep `timeout` short there, or start the
  game with `mode: "process"`.
- **After a play-test**, also a failed one: `godot_input {action: "release"}`, and lift a block.
- **A game stopped on a script error** says so, with file and line, in every refused call.
  `godot_debug {action: "continue"}` resumes it, even without a debug session.

- For a drag, pass viewport coordinates. On an 80 × 40 grid starting at the origin,
  `pos: "Vector2(440, 220)", to: "Vector2(120, 60)"` moves from cell (5, 5) to (1, 1)
  at native and quarter window scale. Compare the release event's position with the cell
  your handler selects. Check focus before using `real: true`.
- For a missed 3D ray, check collision shapes, face orientation, layer and query mask.
  Compare the same `intersect_ray` call with and without `await tree.physics_frame`
  in `godot_exec` targeting the game. Both hit a stationary unit box at the origin with
  a ray from (0, 2, 0) to (0, −2, 0) and layer and mask set to 4.

## Screenshots and measuring

- For game and scenario screenshots, `max` fits only the inline JPEG (960 by default,
  0 for no resizing). `width` and `height` describe the preview. The PNG under `out/`
  and any `save` copy keep the full crop from the same frame. `png` gives its dimensions
  when different. `source` is the viewport before cropping. Allow space for larger files.
  Frame sequences and movies still use their own sizing rules.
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
  timings use `godot_perf profile`. It lists the costliest script functions only for a game
  started from the editor, not with `mode: "process"`.
- **The editor's 3D camera** can focus a node or switch to a fixed view, but Godot has no way to
  place it freely. For a chosen angle, run the game and pass `godot_capture` a `from` node.
- **Lightmaps** bake only in a visible editor on a machine with a Vulkan GPU.
- `frame_ms` measures wall time between process frames. `fps` is frames divided by
  elapsed seconds. The p99 uses the sorted frame at zero-based index `floor(0.99 × frames)`.
  With 100+ frames, `fps_1pct_low` is 1,000 divided by the mean ms of the slowest 1%,
  rounding the count up (`slow_frames`). The default 120 frames use just two. Compare
  1,000+ after warm-up at the same resolution, renderer, VSync, frame cap and workload.
  For late frames at 60 FPS, use `spikes` with `threshold_ms: 16.6667`.
- `render_ms` measures draw submission. GPU execution time needs separate measurement.
  Use a rendered run. `capped: true` means sampling reached 20,000 frames. For timed
  requests the editor estimates 60 frames per second for script profiling. Check
  `script_frames` when sample counts differ or choose a fixed frame count.
- Compare `snapshot` and `diff` across repeated work and cleanup. `memory_bytes` reports
  Godot's static allocation and available rendering counters, with signed deltas and
  `null` for unavailable measurements. Process memory can differ. Resource counts are
  included in non-node objects. Use `orphans` for current examples outside the tree
  (debug builds on 4.6+). Pooled nodes and nodes waiting for deletion can appear too.
  Reuse snapshot names or `clear` a run. The connection holds up to 128 snapshots.
  After exit pass the run ID and both snapshot names to `diff`.

## Docs

- `godot_docs` holds the class reference of the project's exact engine version, and the manual
  closest to it (4.6 through 4.8). Godot 4.4 and 4.5 get 4.6. The default `diff` compares
  4.7 and 4.8. Pass `from` and `to` for other versions.
