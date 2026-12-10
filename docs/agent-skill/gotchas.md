# godot-mcp: edge cases and version limits

Reference for [SKILL.md](SKILL.md). Read the section for the area you are working in when a call
behaves unexpectedly.

## Setup and stale state

- **Addon entries missing.** `godot_status` reports under `project.addon` whether the addon's
  files, the editor plugin and the `McpRuntime` autoload are present. A stash or branch switch
  can drop the `project.godot` lines; `godot_project {action: "install_addon"}` puts back only
  those keys. Games cannot be driven without the autoload.
- **A class or autoload that exists on disk is reported unknown** (new `class_name`, new
  autoload): `godot_editor {action: "rescan"}` reloads changed scripts. If it persists,
  `godot_editor {action: "restart", save: true}`.
- **Editor busy or gone.** `godot_status` says when the editor is importing, and how the last one
  ended (a crash comes with its last output).
- **Godot 4.4 and 4.5.** `godot_game` `reload` and `godot_exec` with `file` fail on scripts that
  have a `class_name` or a relative `preload`: restart the run instead. Closing a scene after a
  save (`close: true`) needs 4.5.

## Values

- **Text properties** (String, StringName, NodePath) take plain text or one literal: `&"JOIN"`,
  `"JOIN"` and `JOIN` all store JOIN. Text that must keep its quotes needs escaping.
- **Lists of nodes** (`Array[Label]`) take scene-root paths: `["UI/Score", "UI/Lives"]`.
- **Enum properties** take the constant's name, with or without its class.

## Scenes and saves

- **A closed scene you edit is opened in a tab.** `godot_editor {action: "save", scene, close: true}`
  saves it and closes the tab again.
- **`also_saved`.** A save writes every loaded resource Godot considers edited: your unsaved
  `godot_resource` `edit`s, and files Godot rewrites in its own form. They are backed up, and
  `godot_session` `revert` restores them, but a rewrite into Godot's form is not a mistake to
  undo: keep it (SKILL.md rule 5). Revert only work that was wrong.
- **A diff bigger than your edit** after a save (moved sub-resources, new ids or uids, a changed
  `format=` or `load_steps`, dropped default values) is Godot's serializer, not someone else's
  work. Keep it with your change.
- **`godot_node` `set_many` on closed scenes** rewrites their files and previews by default.
  Open scenes are edited live.
- **`godot_refactor` previews by default.** Repeat the same call with `dry_run: false` to apply.
  A property is renamed from its declaring script; receivers of unknown type are listed, not
  changed.
- **Nodes built in `godot_exec` need an `owner`** to be saved with the scene. Editor runs list
  the scenes they saved with their node count: a scene saved with 1 node lost its children.

## Sessions and revert

- `godot_session` `revert` restores every file the session wrote; editor edits that were never
  saved are undone with `godot_editor` `undo`.
- It refuses a file that is open with unsaved changes, a file that changed after you wrote it,
  and a scene you saved together with edits that were not yours.
- A session lasts as long as you keep making calls, so held input stays held until you release
  it or end the session.

## godot_exec

- Every call is appended to `.godot/mcp/exec.log`.
- Helpers go in top-level `func` blocks. `tree`, `scene` and `editor` (game: `root`) are typed, so
  `:=` works on them, but not on a Variant such as `get_node()`: write
  `var hud: Control = scene.get_node("UI/HUD") as Control`.
- Arrays and dictionaries come back as JSON.
- A long builder belongs in a committed script with `func run()`, called with `file`.

## Code

- `godot_validate` uses the project's own warning settings. `path` takes files, folders, globs or
  a list; `session: true` checks the files you wrote. The first `changes` call only takes a
  baseline. Once you changed files, problems in files that nothing changed since the server
  started can reach (your writes, or edits on disk by anyone) are marked `(earlier)` and listed last.
- `godot_code` actions that take `symbol` without `line` point at its first occurrence.
- `godot_deps` `impact` also counts scripts that use a `class_name` or autoload name. On a
  folder it adds up every file in it; `breaks` fail to load or parse, `further` still load.
- `godot_deps` `unused` sees only Godot's own formats; `named_elsewhere` lists files a build
  script or manifest names, which may still be needed.

## Running and play-testing

- **`godot_run` `start`** returns once the current scene has run `_ready`. `replace: true` stops
  the previous run first.
- **Embedded runs.** A start that answers `embedded: true` runs in the editor's Game view, which
  sets the window size. For a check at full resolution, start with `mode: "process"`.
- **Waits.** `godot_game` `wait` and `godot_scenario` waits and asserts evaluate the same
  expressions: `scene`, `tree`, `root`, autoloads by name, the scene's methods bare. Keep a wait
  under about 100 s; clients give up on a call at about 120 s.
- **Timed holds** (`godot_input` `action` or `key` with `seconds`) return at once while the game
  holds the input. Add `wait: true` to return after the release, so the next state read sees the
  effect; without it, follow with a `godot_game` `wait` on a condition.
- **Fast events** (a 0.2 s animation): one game-side `godot_exec` that sends the input and samples
  over awaited frames is more reliable than separate calls.
- **The developer's mouse and keys reach a running game.** Captures say when the mouse moved a
  captured-mouse camera. `godot_input {action: "block"}` keeps their input out until
  `godot_input {action: "block", on: false}` or the session ends. A blocked press can still show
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
- **Timed events** (animations, transitions) are caught by `godot_capture` `frames`.
- **One frame is not a measurement.** `godot_perf` `monitors` with `settle` and `frames` gives
  min, avg and max, and draw calls by pass.

## Docs

- `godot_docs` holds the class reference of the project's exact engine version, and the manual
  closest to it (4.6 or 4.7; 4.4 and 4.5 get 4.6).
