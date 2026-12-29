# Changelog

## [3.3.5] - 2026-12-29

- For long test suites, give `godot_test run` a `result_name`. It returns immediately. Check
  progress with `status`, collect the report with `wait` or stop that run with `cancel`.
  The report stays available on the same connection for ten minutes after the tests finish.
- `godot_files copy_from` reports the paths written to disk even when the editor needs a restart.
  Check `reload` and `failed_imports` before retrying. Failed imports no longer count as imported.
- `godot_editor start` now imports assets before opening a fresh checkout even when it contains
  `.import` files. Large projects have time to build their local cache before the editor timeout starts.
- `godot_run start` accepts a `script` for standalone SceneTree and MainLoop validators. It runs
  headless by default and returns the exit code and output.
- `godot_game wait` now waits the full number of real seconds requested, even when a single
  frame takes longer than the wait or the game is paused.
- Updated [ws to 8.23.4](https://github.com/advisories/GHSA-37g9-w4hg-h9qr) and
  [Zod to 4.6.7](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) to address memory exhaustion
  in WebSocket replies and collection validation. Refreshed indirect dependencies.

## [3.3.4] - 2026-12-28

### Saved values and links

- `godot_refactor property` also renames the values stored in resources embedded in a `.tscn` or
  `.tres`. They fell back to the script's default before, and the next save removed them from the file.
- Renaming a property leaves a nested class's member of the same name alone, and follows the type
  of a local variable in each function.
- `godot_resource create` with `replace: true` keeps open scenes linked to the file. They kept the old
  resource before, and the next save stored that copy inside the scene. While the editor has the old
  resource loaded, replacing it with another type or script is refused; close the editor first.
- `godot_node set` and `reset` refuse a node inside an instance whose children are not editable,
  because Godot would not save the change. They reported success before. The error names the instance
  for `godot_node editable` and the scene to edit instead.
- A headless save that restores UIDs no longer overwrites and removes a file that happens to be named
  like the saved file with `.mcp-tmp` added.

### Tests

- `godot_test` finds GdUnit4 suites that extend `GdUnitTestSuite` through your own base classes.
  Discovery left them out before, and a run with `name` skipped them without a warning, so it could
  pass while one of them failed.

### Installation

- With Node.js 24 or newer, you can [install Godot MCP with npm](https://github.com/Rui-Duarte-Oliveira/GodotMCP/blob/v3.3.4/docs/install.md#npm)
  or use it directly from your MCP client with `npx`.

## [3.3.3] - 2026-12-28

- Save your work before you hand the project to an agent, and wait until it finishes before you
  change the project again. Editing at the same time as an agent is no longer supported. The checks
  for unsaved work and changed files, the session backups and `godot_session revert` remain as
  safety nets, but the program does not lock the project. Several agents can still read at the same
  time, but let only one change the project at a time.
- Codex and ChatGPT Desktop users can install the server and skill together with
  `godot-mcp --install-plugin`. Add `--codex` to install through the Codex CLI.
- Clients that support MCP bundles can install Godot MCP from a single `.mcpb` file.
  Choose your project folder and ask your agent to install the addon. The smaller
  downloads for each operating system are still available.

### Changed scripts need an editor restart

- The server no longer reloads a script that the open editor uses. Godot cannot do that safely:
  values moved to another variable, saves wrote `null` for new exports, and the editor could crash.
  Save, change all scripts, then run `godot_editor restart` once. MCP also checks loaded scripts
  it writes under `.gdignore`, where the editor file index misses them.
- Writing, moving, deleting or reverting such a script refuses while the editor holds unsaved work,
  and names it. After the change, calls that load or save project files refuse until the restart.
  `godot_validate`, tests, headless snippets and separate game runs keep working.
- `godot_game reload` still reloads shaders and resources. When the game uses a changed script, it
  reloads nothing and asks you to restart the run.
- `godot_editor script` brings up Godot's question about a script that changed on disk and in its
  tab, so `godot_editor dialog` can answer it.

### Unsaved work

- `godot_editor stop` and `restart` refuse while a resource has an unsaved change made outside
  the tools, such as in the Inspector. `force` can still kill an unresponsive editor or one that
  agreed to quit and then hung without showing a dialog. Unsaved changes are lost in either case.
- Writing, moving, deleting, replacing or reverting a loaded resource refuses while it has such a
  change. These calls dropped the change before. `godot_editor state` names it in `unsaved_action`.
- `godot_3d meshlib` checks for unsaved changes before replacing any mesh in a loaded library.
- `godot_session revert` refuses a resource that a save wrote together with changes made outside
  the tools. It removed those changes before. `force: true` discards them.
- `godot_session revert` without `session` only reverts work of the same connection. A new agent
  could undo another agent's finished work before. The error names the newest session.
- `godot_scene save` and `godot_editor save` without `scene` can no longer write another scene
  because an agent reads one meanwhile. They ask for `scene` when the current scene has no unsaved
  changes and another one has.

### Tests

- `godot_test run` reports GUT and GdUnit4 test files that do not compile as failures, with the
  error and its line. GUT runs passed without them before.
- `godot_test run` warns when the project hides Godot's errors (`run/disable_stderr`), because
  broken test files can then go unnoticed.
- `godot_test run` accepts a list of test files and folders in `path` and starts Godot once for all
  of them. A file that a listed folder also contains runs once.
- `godot_test discover` returns the number of tests per file in `tests`. Pass `path` or
  `verbose: true` for the names, which are now in `names`. It always listed every name before.
- GUT discovery includes files listed in `.gutconfig.json` under `tests`, counting each file once.
- `godot_script`, the built-in test runner and explicit GUT test paths accept `.GD`. For an
  explicit uppercase script path that GdUnit4 would skip, the server asks for a lowercase extension.
- `godot_test run` finds GUT test files with a comma or an equals sign in their path.

### Checks

- Script checks that run at the same time each get their own result. A broken script could be
  reported as clean before.
- A script check that loses Godot's language server says so at once and asks to be run again. It
  failed after ten seconds with an internal error about an unrelated file before.
- `godot_editor stop` and `restart` refuse while a script check on the same connection uses the
  editor. `godot_status` lists those checks.
- Checking many scripts is much faster while the editor is in the background.
- `godot_validate resources` warns about `null` stored for a typed export and names the file and
  the property.
- `godot_validate` names the right file when its path contains spaces, and checks `.GD` scripts.

### UIDs and undo

- `ResourceSaver.save` in a headless `godot_exec` keeps the UIDs of the files that a `.tscn` or
  `.tres` uses. Godot dropped them without a warning, and `godot_uid check` still answered `ok`.
  Files saved this way before still load by path. Save them in the editor to get the UIDs back.
- Such a save now also keeps the file's own UID on Godot 4.4 and 4.5, and for `.res` files on 4.6+.
- `godot_resource create` without an editor writes the UIDs of the files the resource uses.
- Redo can no longer bring back part of a batch that failed and was undone.

### Other tools

- `godot_node set`, `reset`, `set_many` and `godot_resource edit` refuse edits to typed `@tool` fields
  that unexpectedly hold `null` after a reload. Testing a new value on the live object could
  leave a rejected edit behind for a later scene save.
- `godot_editor state` returns the number of open scenes as `open_count`. Pass `verbose: true` for
  the list `open`, which every answer included before.
- The first edit that opens a scene tab says how to save and close it.
- `godot_files usages` accepts several `paths`.
- A batch lists the wrong parameters of all its ops at once, and says to leave out a shared
  parameter that no op takes, such as `dry_run`.
- `godot_animation add_library` adds an existing `AnimationLibrary` file to a player.
- `godot_exec` explains how to run a script from outside the project.
- Scenes and mesh libraries with upper-case extensions, such as `Main.TSCN`, can be opened and saved.
- `godot_editor start` works when the server inherited `GODOT_MCP_WORKER`.
- The install guide explains how to work in several project copies.

## [3.3.2] - 2026-12-26

- The server checks GitHub for new stable releases and lets you know in Godot and through
  your agent. You still install updates yourself.
- Run `godot-mcp --check-update` to check now. Background checks cache the result for 24 hours.
  Set `GODOT_MCP_CHECK_UPDATES=0` to disable them.
- Update notices tell you whether the addon or agent skills changed, even if you skipped a release.
- The README has a new logo and puts installation instructions near the top.

## [3.3.1] - 2026-12-24

### Editor and files

- Edits that set an exported value refuse one that Godot's editor would silently drop, such as
  a packed array on a non-`@tool` script whose export has an initializer. They reported success
  before. The error says how to declare the export.
- Saves no longer count files that someone else wrote meanwhile as their own in `also_saved`,
  so `godot_session revert` leaves those files alone. A save that fails keeps its own error.
- Batches that create resources or themes back up every file they replace before the first edit.
- `godot_editor rescan` and `godot_validate` register new classes before they reload scripts, so
  a script that extends a new class loads the first time. Scripts that still fail come with their
  first error in `script_errors`.
- `godot_script patch` says when the patch was written but its scripts could not be checked or
  reloaded. A script that could not be checked counts as an error, not a warning.
- A missing resource in a value is named in the error, also inside arrays.
- `godot_files move` accepts `from` as another name for `path`.

### Running code, games and tests

- Headless snippets no longer wait for editor edits, and snippets and commands queue per game, so
  one game does not hold up another. `godot_status` lists them under `executing`. Projects cannot
  be switched while they run.
- Cancelling a call in the client drops it if it has not started, and stops the Godot process of
  a headless snippet.
- `godot_exec` in the editor lists the files that changed while it ran under `changed`, which was
  `saved`. They can include edits made by others. Repeated errors are folded with a count.
- `godot_run start` reports errors logged before the game was ready in `startup_errors` and
  `first_error`. A failed start names the first error instead of the last one.
- The output of a game that exited keeps its early errors when many lines follow them, and folds
  repeated errors.
- `godot_test` runs no longer share report folders or `user://` data, so several can run at once.
  `repeat` lists the passes of each run in `passed_per_run`.
- GdUnit4 failures show short strings as they are instead of as a marked diff, and keep the
  spaces inside quoted values.
- `godot_input text` with `real: true` on Linux types characters missing from the keyboard layout
  correctly into slow games. They could come out wrong or not at all.

### Agent guidance

- Tool descriptions name the actions that accept `ops`. The agent skill covers work shared
  between several agents.

## [3.3.0] - 2026-12-22

### macOS (experimental)

- The server runs on macOS with Apple silicon. It uses Godot's Library folders, finds
  `Godot.app` in the Applications folders or behind Homebrew's `godot` link, and exports and
  runs `.app` builds. Real desktop input (`real: true`) is not available there.

### Editor and files

- Files moved, restored or reverted with no editor open load in the next game or headless
  run. Godot's uid and class caches still held the old paths, so moved scripts were not found.
- `godot_code rename` of a method also changes the scene connections that call it, and warns
  about animation tracks that do. `godot_validate` reports connections to missing methods.
- `godot_project` edits with an open editor keep what someone else wrote to `project.godot`
  since the editor read it. The editor's save dropped it, also on undo.
- `godot_sprites` no longer leaves an existing file marked as unsaved, which blocked every
  later scene save and could write a deleted file back.
- Node and resource property edits reload changed GDScripts and their bases before
  looking up exports. Removed properties, unsaved typing and scripts that do not
  compile stop the edit. Reads and a node's engine properties, such as `position`,
  still work. `godot_editor rescan` lists scripts that failed to reload.
- `godot_files move` keeps links in open scenes and loaded resources when the script of
  their class moves. With `@tool` scripts the next save dropped them. A script open in
  the script editor follows its file.
- Typed dictionaries given as JSON objects take keys such as `"1"` or
  `"preload(\"res://a.tres\")"`, and `{"type": …}` or `X.new()` for new resources as
  values. Untyped ones take `preload("…")` keys, which were saved as text.
- Closing or moving a scene no longer crashes Godot 4.7 while the inspector shows a
  resource that the scene uses.
- 3D camera moves wait for the editor to finish easing before reporting the transform.
- `godot_audio` edits work when the project stores its bus layout as a `uid://`. They no
  longer leave the layout marked as unsaved. `godot_session revert` restores the live
  buses too, and they follow a layout that `godot_files move` moves.
- Closed binary scene previews now flag the same UID restriction as saves. On
  4.4, open these scenes in the editor first. Godot 4.5 can preserve the UID.
- Long imports, bakes, editor starts and rescans answer within 45 seconds that they are still
  running, before clients such as Codex give up. `godot_editor wait` returns the result,
  and the same call made again joins the one that runs. Other edits are refused meanwhile
  with the name of what runs, which `godot_status` shows too. Imports in an open editor
  have no time limit, and those without one get an hour. `godot_editor stop` with
  `force: true` ends either.
- `godot_import set` with an open editor imports each file once instead of twice.
- `godot_editor stop` and `restart` no longer wait for a save prompt after
  `godot_project set`.
- `godot_status` shows the server version and says what to do when the project's addon or
  the one the open editor loaded is another version. `godot_project open` updates the
  addon, as a server start does, and says so. Neither replaces an addon newer than the
  server.
- `godot_session status` and `end` put unbacked changes first, also those of earlier
  sessions (`earlier_outside`). They now include deleted files and `project.godot`. Use
  `paths` to read complete lists by session ID until disconnect.
- `godot_deps unused` pages both result lists and includes Ogg Theora videos.
  `godot_l10n set_many` validates translation keys and locales before a single
  CSV write and reimport.

### Running games and snippets

- `godot_ext call` fails when the command gets wrong arguments or hits a script error, and
  lists other errors it caused (Godot 4.5+). Both used to return `null`, like a command that
  worked. Arrays and dictionaries come back as JSON.
- `godot_ext call` follows the rules of `godot_exec`: `allow_exec: false` disables it, calls are
  logged to `.godot/mcp/exec.log`, and it is refused while the developer has paused the agent. It
  takes a `timeout` (default 120 s, up to 600). `godot_status` names the project's commands.
- A server that connects while the developer has paused the agent stays paused. It could still
  run code in games.
- `godot_debug eval` fails for an expression Godot cannot evaluate instead of returning
  `null`. A breakpoint whose condition fails stops and says so instead of never stopping.
- `godot_exec` keeps the exact text of strings that span lines. Errors in project code
  also name the snippet line, or the file and line, that led to them.
- A snippet or wait that times out no longer blocks later calls to that game. The error
  tells a snippet that may still be running from a frozen game.
- A game that crashes says so, with the signal and the start of the backtrace, in the call
  it interrupted. `godot_run list` shows `crashed (…)`.
- Games started with `background: true` run at full speed on Linux desktops that hardly draw
  windows nobody sees. They ran at under one frame per second. VSync is off in these games unless
  they turn it on themselves, with a limit of 60 FPS unless the project sets its own.
- `godot_run start` warns when `args` holds engine options such as `--resolution`, which
  only the game receives.
- `godot_input mouse` warns when another Control took a click meant for `node` or `text`.
  `godot_ui audit` lists buttons `covered` by one.

### Capture and performance

- Game and scenario screenshots save the full cropped PNG. `max` fits the inline
  JPEG only, with a default of 960 pixels. PNGs can take more disk space.
- The server cleans up `.godot/mcp` once per connection and says what it removed: captures
  after 7 days or over 256 MiB, also those of older versions, and session backups after 30
  days, or 15 when another version made them. The 10 newest always stay. The first run in an old project can free
  hundreds of MB. Deleted files that only an expired backup held can no longer be restored.
  Named replays and files with other names stay.
- `godot_session usage` reports disk use. `cleanup` previews what would go.
- `godot_session revert` changes nothing when files are missing from the backup.
- `godot_perf profile` reports 1% lows for samples of at least 100 frames. Timed
  samples flag the frame cap and differences in script profiler sample counts.
- Snapshot comparisons show signed memory deltas and exclude orphan nodes from
  non-node growth. Inspect current examples with `orphans`. Reuse names or
  `clear` snapshots for a run when approaching the 128-snapshot limit.

### Godot 4.8

- Bundle the 4.8 manual and import choices. Use the correct export template
  directory and compare 4.7 with 4.8 by default in `godot_docs diff`.
- Support the new editor docks, script reload dialog, mesh and collision shape
  choices, placeholder errors and language server warning codes.

## [3.2.1] - 2026-12-15

- `godot_node set_many` keeps existing external resource IDs when editing closed
  `.tscn` scenes, so unrelated references stay out of the diff.
- Closed `.scn` scenes keep their binary format, compression setting and UID.
  On Godot 4.4 and 4.5, open binary scenes with a UID before using `set_many`.
- Previews now flag and skip closed scenes that have changed on disk since the last read.
  Read it again with `godot_files read` to acknowledge the change, including for binary scenes.

## [3.2.0] - 2026-12-14

### Editor and files

- Check open scenes for outside changes before saving and playing. Back up files saved
  by Play, verify scene, resource and project settings writes, and keep failed edits open
  for retry. Clean read-only tabs no longer block Play. Save As creates missing folders.
- Report dirty background tabs on 4.6 and reload all rewritten tabs before 4.7. Moving
  an autoload no longer prompts a project reload. `also_saved` omits identical rewrites.
- Report frozen editors and open dialogs. Reply to recognized prompts by button ID.
- `godot_editor state` lists `unsaved_scripts`, `unsaved_resources` and `changed_on_disk`.
  `godot_editor stop` saves or discards scenes and resources, and `save: true` also saves
  project scripts. Resolve script conflicts between tab and disk in the editor first.
- `godot_resource read` warns about a stale editor copy and keeps the disk change protected
  until `read {reload: true, discard: true}` or `save {overwrite: true}`. `godot_resource
  diff` compares stored values, including scripts and nested resources.
- `godot_files delete` closes saved scenes and refuses dirty ones. `godot_files move`
  reopens saved scene tabs at their new paths on 4.5+ and refuses dirty ones, including
  scenes whose references it would rewrite. `godot_editor state` lists open scenes missing
  from disk. New scenes have a UID before the first editor scan. Moving files that open
  scenes depend on no longer crashes the editor.
- `godot_files copy_from` copies files, folders and sidecars from another project into
  `res://`. It skips version control, editor caches and secrets, rejects duplicate UIDs
  and escaping links, and requires `overwrite: true` to replace files.
  `godot_uid fix` and `copy_from` keep track of the scripts and `.import` files they rewrite.
- `godot_session status` and `end` list outside edits. For earlier sessions, `status`
  lists files and `end` gives counts.

### Scripts and tests

- Apply `godot_script patch` edits across scripts. Single and multi-script patches
  type-check the changed files.
  Failed patches and copies roll back partial writes and report files they could not restore.
- `godot_validate` reloads changed scripts, accepts warning codes to `ignore` and flags
  stale scene properties. Validation and rescan report unsaved script conflicts.
  The server refuses to overwrite these scripts.
- `godot_exec` can run project code in a fresh headless Godot with autoloads, `args` and
  `env`. It reports output, errors, nonzero exits and files changed during the run.
  The log records environment variable names only. On Godot 4.6+ it restores the header
  UIDs that `ResourceSaver.save` drops from existing `.tres` and `.tscn` files and lists
  them in `uids_restored`; `uids_lost` says how to restore the rest by hand.
- Snippets ignore warnings. The language server checks editor snippets for syntax errors
  before compilation when available. On Godot 4.5+, `godot_exec` explains placeholder
  scripts in the editor and suggests bindings for game snippets that call `get_tree()`.
  Relative preloads work before 4.6 in file snippets and script reloads. `godot_exec`
  returns the first 10 errors and counts the rest in `errors_omitted`.
- Preserve control characters in replies and handle colour codes in output and debug
  messages. Collect final output even when another process inherits Godot's pipes.
- Test failures preserve paths with spaces and include printed output. GdUnit4 diffs mark
  expected-only text with `[-…-]` and actual-only text with `{+…+}`. Check `warning` and
  `exit_code` for runner failures such as leftover orphan nodes.
- `godot_test run` lists the slowest tests on long runs. Use `repeat` (1–20) to find flaky
  tests. `failed_runs_detail` includes earlier failures and timeouts before the first result.
  `path` also takes a test folder with all three runners.
- Report stale script patches before matching text. `godot_code` references and renames
  skip comments and strings. Script conflicts make validation return `ok: false`, and the
  messages say how to resolve them.

### Assets and games

- Discover assets, reimport unchanged files headlessly, set options in bulk by name
  or number and switch importers. Skip unsupported files in mixed folders, report failures
  per asset and restore failed edits.
- Preview resources and compare unsaved edits with disk. Use `edit` with `save: true`
  to save after all edits succeed, or `save` with several paths. A partial failure lists
  saved files and keeps their backups.
- `godot_resource create` supports `replace: true` to keep an existing UID and `verbose: true`
  to inspect assigned values. Headless creation assigns new UIDs on 4.6+.
- Accept typed array and dictionary constructors with resources, packed string arrays
  and new sub-resources in typed lists. Edit standalone animation graphs and blend-space
  points, paint mixed tiles in one edit and find dependency cycles. Typed dictionary
  entries are checked one by one instead of Godot dropping them all.
- Start muted background games or pass `env` to a process run. `until_exit: true` returns
  the exit code, elapsed time and last 100 lines, without `ready`. **`godot_run wait` now
  returns `exit_code` instead of `code`** when waiting for exit.
- List visible controls, diagnose visibility, query navigation paths and filter the game
  tree by group. Blocking input releases held buttons. Timed waits work while paused.
  Path queries on maps without navigation regions say so. `godot_ui audit` uses the project
  theme and defaults to the project viewport size.
- `godot_input block` also blocks `real: true` input, which then fails with a message.
  Real input on Windows keeps working after switching projects.
- Frame a node with a temporary camera and enable debug drawing for screenshots.
  `godot_perf profile` accepts seconds. Both `profile` and `spikes` can run code in the
  first sampled frame. Verbose spike reports include all frame times. **`godot_perf
  monitors` names its one-second peaks `process_max_ms` and `physics_max_ms`**, gives units
  for raw monitors and keeps microsecond precision in time averages.
- Fold repeated editor errors and game log lines into entries with counts and rates.
  Log `limit` counts distinct entries.

### Setup

- Include `INSTALL.md` in the archive and support `--help`. At startup or install, back up
  and update an existing addon if it differs. `godot_status` flags editors that need a
  restart and reports the Windows console wrapper. The addon ships its script `.uid`
  sidecars, and an update keeps a project's existing ones. `godot_uid check` no longer
  expects `.cs.uid` files, which standard Godot does not write.
- Add the `code` tool preset and clarify tool summaries, `godot_help` and the agent guide.
  `godot_docs search` ranks a class and member named together, as in "play animation",
  and suggests manual sections when a multiword query finds nothing.

## [3.1.1] - 2026-12-10

### First public release

- Allow individuals, non-profits and schools to use Godot MCP for free, including individuals'
  commercial games. Companies need a separate written agreement.
- Build the executable directly from the minified bundle without obfuscation.
- Build the Linux and Windows downloads with GitHub Actions from the published source.

### Fixed

- `godot_deps` `impact` on a folder said `safe_to_delete: true` while files in it were still
  used. It now adds up the references to every file in the folder (and takes `paths` for a set).
- `godot_deps` `unused` listed files that are in use: a shader's relative `#include "…"` and the
  relative icon and library paths of a `.gdextension` now count as references.
- `godot_editor` `rescan` left out files changed on disk that the editor had not loaded. It now
  lists them as `changed`.
- On Windows and macOS a path spelled in another case (`res://ACTORS` for `res://actors`) missed
  every reference, so `impact` called the folder safe to delete and `delete` removed it. Paths
  given to a tool, and paths written in project files, now take the spelling on disk.
- References by a relative path in scripts (`preload("x.tres")` and `extends "x.gd"` from the
  script's folder, `load("x.tres")` from `res://`) now count even when the path follows a
  comment on another line. Text scenes resolve relative paths from their own folder, so moving
  an unrelated file at the project root does not change the scene. Binary dependencies without
  a known UID are checked against both their folder and `res://`.
- `godot_deps` and `godot_files` `usages` did not see what binary scenes and resources (`.scn`,
  `.res`, compressed or not) load, nor their uids. They now read them; `unread` lists any that
  could not be read, and `delete` refuses while there are any (unless `force`). `godot_uid
  repair` and `godot_refactor resource` never edit them as text and say so; `repair` keeps a
  duplicated uid for the file a binary file loads by it.
- `godot_files` `move` left relative references (a shader's `#include`, a preload next to the
  script) and differently spelled paths pointing at the old place. It now rewrites them, and
  refuses to move a file a binary file loads by path only.
- `godot_capture` `screenshot` with a node named twice in `hide` (or two paths to the same node)
  left that node hidden in the game afterwards. Hidden nodes are now shown again in reverse order.
- `godot_3d` `bake` of lightmaps and occluders could not find the editor's bake button when the
  editor runs in another language.

### Changed

- `godot_files` `usages`, and the refusal of `delete`, group references by file: a count, the
  lines and what each file uses (`Sound.play`, or the file of a folder). `impact`'s `direct` has
  the same shape.
- `godot_deps` `impact` splits what used to be `indirect` into `breaks` (fails to load or parse:
  a script naming or preloading a broken script, a scene loading a broken scene) and `further`
  (still loads, such as a scene whose script breaks, or `project.godot`), follows uses by
  `class_name`, and lists `orphans`, the files that would become unused (also those only an
  unused file used).
- `godot_files` `delete` on a folder says how many files and sidecars went with it.
- `godot_validate` marks as `(earlier)`, and lists last, problems in files that nothing changed
  since the server opened the project can reach (by path, uid or name, through any number of
  files, also by a class_name a written script had before): neither the server's writes and
  deletes nor files changed, created or deleted on disk by others. A problem the previous check of
  its file did not have is never `(earlier)`. The first `changes` call lists the others as
  `may_be_new`.
- `godot_session` `end` and `status` list the files of earlier sessions of the server (a session
  ends after `idle_seconds`, so long work spans several, and `revert` takes one at a time); `end`
  does so also once the session is over.

### Added

- `godot_deps` `unused`: `transitive` (also files used only by unused files), `exclude` (folders
  or globs), `ignore_referrers` (files whose references do not count, such as a shader warm-up
  scene), `type: "art"` (images, audio, fonts, shaders, SpriteFrames) and `named_elsewhere` (files
  no Godot file uses but a build script or manifest names).
- `godot_files` `delete {paths: [...]}` checks a set as one: references from outside block it,
  references inside do not. `godot_files` `restore` brings back files the server deleted (with
  the sidecars deleted along with them, or a whole folder, empty folders included) as the newest
  delete that removed each left them; `godot_session revert` undoes a restore, folders too.
- `godot_script` `comment_out` and `remove` take functions by name with their `##` docs and
  annotations; `stub` keeps the signature with a body in the script's indentation (`"auto"` picks
  one that parses: `0 as Mode` for an enum, `OK` for `Error`, `null` for a class, also one of a
  preloaded script).
- `godot_script` `uses` lists the code that uses class_names (comments and strings skipped, and
  locals, parameters and inner-class members of the same name): a list of names, or every class
  declared under a folder, also one the server deleted.
- `godot_refactor` `member` moves a top-level enum or const to another class and rewrites
  `A.Name` to `B.Name` across the project, leaving alone names a script declares itself
  (parameters too, also over several lines) and the values of other enums; `retype` writes a type (such as `int`) where an enum was used as one
  (`var x: Mode`, `-> Mode`, `Array[Mode]`), not where it is a value.
- `godot_input` `action` and `key` take `wait: true` with `seconds`: the call returns after the
  game released the hold, so the next call sees its effect.
- A tool with a single action (`godot_status`, `godot_exec`) runs it when the call leaves
  `action` out.

## [3.1.0] - 2026-11-13

### Changed

- Godot MCP is now shared as one program per system: `godot-mcp-<version>-linux-x64.tar.gz`
  (program `godot-mcp`) or `godot-mcp-<version>-windows-x64.zip` (`godot-mcp.exe`), each with
  `LICENSE`, `THIRD_PARTY_NOTICES.md` and the agent skill. The program carries its own Node
  runtime and the server's code, bundled, minified and obfuscated, so no Node.js, npm or source
  files are needed on the user's machine. The tools, `godot-mcp.json`, `godot-mcp install
  <project>` and the supported Godot versions are unchanged.
- The program unpacks its addon, the Godot manual and koffi's native module into the per-user
  cache (`~/.cache/godot-mcp/`, `%LOCALAPPDATA%\godot-mcp\`) the first time they are needed,
  and removes copies that no server has used for a day (a copy in use is never touched, so
  servers of different versions can run side by side). If it cannot unpack, the error names the
  folder and says how to point it elsewhere; `godot-mcp install` then leaves the project's addon
  as it was, and real input reports that error instead of a missing koffi module.
- The npm tarball is no longer shared and `npm run tarball` is gone. `npm run build` makes the
  program and its archive for the system it runs on.
- `docs/install.md` and the README install from the archive: the program's full path in every
  agent's configuration, no `cmd /c` on Windows, and a note on the SmartScreen warning for the
  unsigned program.
- `THIRD_PARTY_NOTICES.md` carries the full license texts of Node.js, every npm package in the
  program, javascript-obfuscator and the packages compiled into koffi's native module.
- An error that is one sentence (such as a failed unpack during `godot-mcp install`) is printed
  without a stack trace.

### Added

- `scripts/check-binary.mjs` checks the program: `--version`, only protocol bytes on stdout, and
  a `tools/list` equal to the source server's.

## [3.0.5] - 2026-11-13

### Changed

- The agent skill is rewritten around one rule: Godot's files (`.tscn`, `.tres`, `.import`,
  `.uid`, `project.godot`) are changed through the tools, never as text. It gives the rules with
  their reasons, how editor, disk and game state relate, a map of every tool and how to choose
  between tools that overlap. Parameters are left to `godot_help`. Edge cases and version limits
  moved to `docs/agent-skill/gotchas.md`, which is installed beside `SKILL.md`.
- The server's instructions state the same rule in one sentence, and `docs/install.md` shows
  Claude Code deny rules that refuse text edits of those files.
- Godot MCP is proprietary (LICENSE).

### Fixed

From field sessions on real projects:

- `godot_files move` is one change: every destination and rewrite is checked first, sidecars move
  before their files, the editor is told once, and everything is put back if a step fails. Moved
  scripts used to get new uids from the editor's scan.
- The editor's uids and cached resources stay in step with the disk: a changed `.uid` sidecar is
  read again, and cached `.tres`/`.res` files the server writes are reloaded.
- A save through the editor backs up the resource files Godot writes along with the scene and
  lists them as `also_saved`.
- Open scenes are listed by their tabs' roots. After a save as on Godot 4.7, state showed the old
  file and `godot_files write` could overwrite the unsaved copy.
- Closing a scene tab no longer crashes Godot (it ran in the frame that switched tabs), and the
  editor quits without busy-parent errors.
- Edits run one at a time, and ops in a batch take the call's `action` when they set none.
- Node values are converted by the target's type: text properties unwrap one literal, int
  properties take constant names, node exports and typed node arrays take scene-root paths or
  `NodePath` literals, resource properties take `"Class.new()"` or `{"type": …}`. A failed
  conversion is an error.
- `godot_resource create` can be batched (undo deletes the file) and works without an editor;
  `edit` creates a resource in an empty property. `godot_theme create` uses the same path.
- `godot_run start` returns once the current scene has run `_ready`, fails at once without the
  `McpRuntime` autoload, and answers `embedded: true` in the editor's Game view. `godot_status`
  reports the addon's files, plugin and autoload separately; `godot_project install_addon` puts
  back only the missing keys.
- `godot_game wait`/`watch` and `godot_scenario` waits and asserts share one evaluator, and a
  pattern or type filter without depth searches the whole tree.
- `godot_validate` takes folders, globs, lists or the session's files, with paging; the first
  `changes` call only takes a baseline. `godot_uid check` takes a path and pages, with totals per
  category.
- `godot_deps impact` and `unused`, `godot_files usages` and the delete check count scripts that
  use a `class_name` or an autoload name.
- `godot_signal list` counts connections that end inside instanced scenes; `deep: true` matches
  a subtree.
- `godot_refactor` renames `node_paths` entries with a property and explains receivers of unknown
  type. `godot_code` points at a symbol's first occurrence when `line` is left out.
- The `.tscn` reader no longer loops forever on `binds= [...]`, and a comment inside an enum no
  longer hides the rest of a script's outline.
- `godot_editor rescan` ignores Skip File and Keep File imports in its failures, `godot_exec`
  explains how to type a variable it cannot infer, and a crash of an editor the developer started
  is reported.

## [3.0.2] - 2026-11-01

### Fixed

From a review of the agent skill:

- `godot_session revert` no longer discards later work. It refuses files changed after the session
  wrote them (`force: true` discards those changes too) and scenes open in the editor with unsaved
  changes.
- When a session ends (`godot_session end`, the idle timeout, the server stopping), the agent's
  held game input is released and `godot_input block` is lifted, so the developer is never locked
  out of a game the agent left running.
- A tool call that runs longer than `idle_seconds` (a soak, a test run) no longer ends the session
  in the middle.
- Reverting a scene the session created while it is open in an editor tab no longer crashes
  Godot 4.4.
- Scene saves through the editor (`godot_scene save`/`save_as`, `godot_editor save`/`save_all`,
  `stop`/`restart` with `save`) are backed up like any agent write, so revert restores them. A
  scene saved with edits the agent did not make (undo steps not named "MCP: …", or another open
  scene the editor cannot inspect) is reverted only with `force: true`.
- Before Godot 4.7 (no `get_unsaved_scenes`), the current scene no longer counts as unsaved right
  after a save: like the editor, the addon compares its undo version with the one at the last save.
  Writes and reverts were refused for any scene with undo history.
- The agent skill: `godot_refactor` applies with `dry_run: false` (it has no `apply`); it says which
  manual `godot_docs` uses and what hot reload cannot do on 4.4 and 4.5, and asks agents to release
  and unblock input after a play-test.

- Arguments given beside `ops` (`scene`, `node`, …) apply to every op that takes them; a batch
  naming another scene used to edit the current one instead. An argument no op takes is refused.
- A preset created with `godot_project preset_edit {platform}` gets options, so Godot's export
  no longer logs `Cannot get keys from nonexistent section "preset.N.options"`; editing an older
  preset without options adds them.
- A headless Godot run with the addon (an export in CI, `--quit`) no longer ends with "7 ObjectDB
  instances were leaked" and "2 resources still in use": the toolbar session held itself through
  two signal lambdas. The server's own exports also run the plugin as a worker, without an agent
  endpoint.
- `godot_tilemap add_source` and `godot_theme set` with a new stylebox no longer log "UndoRedo
  history mismatch" in the Output panel; `godot_theme edit` and `godot_resource edit {property}` on
  an item made this session keep their undo step with the resource instead of the open scene, which
  they used to mark modified.

## [3.0.1] - 2026-11-01

### Fixed

- File safety:
  - `godot_session revert` takes only session ids, so it can no longer delete a folder outside
    the backups; malformed manifests are refused.
  - Writes go through a fresh, exclusively created temporary file, never an existing file or
    symlink at the old fixed `.mcp-tmp` name.
  - Export output can no longer reach outside `export_dir` through a symlink inside it.
- Folder deletes and reverts:
  - Deleting a folder checks every file in it (changed since read, open with unsaved changes).
  - A deleted folder is backed up file by file, so revert restores the session's earliest
    originals, its empty subfolders and nothing newer.
  - Revert no longer stops with `EISDIR`.
  - A moved file keeps its changed-since-read protection.
  - Revert removes the `.uid`/`.import` Godot made for a file the session created, and waits for
    the editor's running scan so the `.uid` is not written back.
  - A file the server writes while the editor is scanning is registered (and gets its `.uid`) at
    once; the editor used to skip it until some later scan.
- Editor edits:
  - A failed `ops` batch is undone in every scene it changed, not only the last one.
  - Undoing a script detach or replace gives back the node's script property values.
  - Edits that save a resource file of their own (a physics shape or material in a `.tres`, a
    visual shader) back it up and track it in the session first, also inside batches.
  - The localization overflow audit checks labels that inherit auto-translation from a
    translated parent.
- Project switching: `godot_project open` drops the old project's language server, debugger and
  session history.
- `user://` resolves to the folder Godot really uses for project names with `:`, `/`, `\`,
  quotes, trailing dots or no name, and for custom user dirs.
- Refactoring:
  - `godot_refactor property`/`signal` rename `.name` only on receivers known to be the script
    (typed variables and parameters, preloads, the class or autoload name, `as` casts); other
    receivers are reported.
  - `godot_refactor node` leaves `$Name` text inside strings and comments alone.
- Runtime and games:
  - `godot_perf monitors` over several frames works in headless runs (it waited for a drawn
    frame forever and blocked the run's queue).
  - A `godot_run wait {for: "ready"}` sees a game that connects during the wait.
  - Real-input mouse by `text` clicks the text; real input without a target is refused instead
    of going to (0, 0).
  - An older timed hold no longer releases a newer press.
  - `godot_input block` also releases blocked keys, buttons and gamepad presses in polled
    `Input` state.
  - The runtime hub ignores or closes malformed and unauthenticated packets instead of crashing
    the server.
- Hot reload and exec:
  - From Godot 4.6, `godot_game reload` accepts scripts with a `class_name` or a relative
    `preload`, and `godot_exec {action: "run", file}` compiles a script under its own path.
  - A resource that no longer loads is reported under `failed` with the loader's error.
- Validation and tests:
  - Concurrent `godot_validate` calls each check their own files.
  - A built-in test script that does not load counts as a failure.
  - Test paths with spaces keep their ids and timings.
- Tools and docs:
  - `tools/list` advertises, for a parameter several actions share, what any of them accepts
    (`godot_capture movie seconds` up to 600, `godot_perf profile frames` up to 5000, …).
  - The npm package ships `docs/` with the agent skill, and docs/install.md says how to copy it
    from the installed package.
  - The skill's `godot_exec` file example now includes its `action`.

## [3.0.0] - 2026-10-31

### Added

- Windows 10/11 (x64). The server follows Godot's Windows layout (`%APPDATA%\Godot` for export
  templates and `user://`, `%LOCALAPPDATA%` for the docs cache, `%APPDATA%\godot-mcp\engines`),
  finds `godot.exe` on `PATH` (winget's link, a Scoop shim) and always runs the Godot `.exe`
  itself, never its `_console.exe` wrapper. Agents start it with `cmd /c godot-mcp`
  (docs/install.md).
- Real desktop input on Windows (`real: true`) through SendInput: keys with scan codes, Unicode
  text, mouse, drag and wheel, sent only to the game window.

### Fixed

- Godot output with `\r\n` line ends; `project.godot` and `export_presets.cfg` with CRLF line
  ends (kept CRLF when edited); Windows paths in the language server, debugger breakpoints, test
  discovery, docs pages, export output and exported `.exe` builds; Windows crash codes read as
  `0xC0000005`.
- Without a preset name, export picks the preset for this machine (Windows Desktop on Windows).
- `npm run tarball` works on a fresh checkout.

## [2.0.0]

### Added

- `godot-mcp` 2.0: one Node MCP server (`server/`) and one Godot addon (`addons/godot_mcp/`) with
  42 tools: live undoable editing next to the developer
  (indicator, Stop/Resume, finish toast, session revert), runs, live game state, input,
  scenarios and soak runs, screenshots and visual compare, debugger, language server,
  validation, profiling, tests, export and offline docs.
- Install with `godot-mcp install <project>` (no build step).
- From sessions on real games:
  - `godot_editor stop` and `restart`: close the editor through its own close path (unsaved
    scenes saved or refused), `force` for a frozen one; restart clears stale script classes,
    autoloads and language-server state.
  - `godot_exec {file}` runs a script's `run()` fresh from disk; snippets take helper `func`s
    and have typed `tree`/`scene`/`editor`/`root` bindings.
  - `godot_game reload` hot-reloads changed scripts (keeping state), shaders and resources.
  - `godot_capture` `from`/`position`/`look_at`/`fov` shoot through a temporary camera in a
    viewport sharing the game's world; `hide` hides nodes for the shot.
  - `godot_input` `seconds` holds an action or key, released by the game; `block` keeps the
    developer's real mouse and keyboard out of the game.
  - `godot_perf monitors` `frames`/`settle` (min/avg/max) and draw calls, primitives and objects
    by pass (visible, shadow, canvas).
  - `godot_run start {replace}`; `godot_editor save/save_all {close}` closes tabs the agent opened.

### Fixed

- A lost editor is reported as crashed (with its last output from `.godot/mcp/editor.log`),
  quit, stopped or plugin-reloaded, during the call and in later calls and `godot_status`;
  status says when the editor's main thread is blocked; timeouts name an open dialog.
- `godot_editor start` imports new assets headless first, never reports a dead or exiting pid,
  and says `already_running` instead of `started: false`.
- `rescan` waits for the imports it starts (a `load()` right after works), reloads scripts
  changed on disk and lists what it imported; validation refreshes the editor's scripts and
  class list first and restarts a stale headless language server.
- `godot_exec`: arrays and dictionaries come back as JSON; only errors the snippet caused are
  listed (no editor renderer noise), errors of scripts it runs keep their own location; editor
  snippets list the scenes they saved with their node count and refresh the resource cache, so
  a later `load()` is never stale; a runtime error in a snippet no longer leaves a debugged game
  stopped; a game error right after a snippet is reported with it.
- A game stopped on a script error names the error and file:line in every refusal;
  `godot_debug` wait/stack/continue work on a break from before attaching, or with no session.
- Game calls refuse to fall back to an older run after a failed `godot_run start`.
- `godot_logs` returns what an editor-started game printed before the agent connected.
- Wait conditions also accept GDScript (casts, `^"…"`), with clearer help.
- `godot_node set` takes `preload()`/`load()` inside dictionary and array literals, typed
  dictionaries included; the 2D editor camera honours `scene` and lands on the first call.
- `save`/`save_all` list every file written; `godot_editor state` has no empty open scene;
  `path` works where an action takes `scene`; `godot_capture save` takes a bare name; validation
  no longer reports the checker's exit-time leak message against the last file.
- Screenshots default to 960 px; the agent skill explains cheaper captures, holds, reloads and
  restarts.
- Editor screenshots and animation seek captures no longer hang on an idle editor (low-processor
  mode draws nothing until something changes); game captures do the same for games that enable it.
- A request the server gave up on no longer blocks every later editor call: the server cancels
  it and the editor moves on.
- Game screenshots are inlined as JPEG (the PNG stays on disk) and `godot_scenario run` inlines
  only the newest or failure screenshot, so long play-tests stay small.
- `godot_script create` gives typed method stubs a `return` so the script validates.
- Writes succeed even when the editor does not confirm its refresh in time; editor timeouts say
  the change may still have applied.
- `godot_game tree` accepts globs as well as regular expressions; validation lists at most 10
  warnings with totals; debugger objects show as `<Class>`; any tool call keeps the session alive.
- `godot_session revert` no longer restores the `.uid` Godot made for a script the
  session created; breakpoint requests no longer trigger Godot "Dictionary::operator[]" engine
  errors; object ids inside arrays are compacted; `verbose` is advertised where it does something.

### Changed

- Rewritten from scratch: one process and one addon that attach to the developer's open editor
  by themselves, with minimal safety and Godot 4.7.x first.
