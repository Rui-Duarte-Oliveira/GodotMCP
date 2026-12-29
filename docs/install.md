# Installing Godot MCP

Linux or Windows 10/11 (x64), or macOS on Apple silicon (experimental), Godot 4.4 or newer (4.8
recommended), standard (non-.NET) Godot build. Commands are given for a Linux or macOS shell, then
for PowerShell. Below, `<godot-mcp>` stands for the full path of the program:
`~/.local/opt/godot-mcp/godot-mcp` on Linux and macOS,
`%LOCALAPPDATA%\Programs\godot-mcp\godot-mcp.exe` on Windows (if you unpacked it elsewhere, use
that path).

## Codex and ChatGPT Desktop

Download and unpack the [archive for your system](https://github.com/Rui-Duarte-Oliveira/GodotMCP/releases/latest).
Choose one method. If you already registered a standalone `godot` server, disable it before
enabling the plugin so the client sees one set of tools.

From the unpacked folder, run `./godot-mcp --install-plugin` (PowerShell:
`.\godot-mcp.exe --install-plugin`). Restart ChatGPT Desktop, open **Plugins**, select
your personal marketplace and install **Godot MCP**. With a recent Codex CLI on your
`PATH`, add `--codex` to the installer command to do both steps at once. If only a
Windows command wrapper is available, run the `codex plugin add` command the installer prints.

Start a new local chat in the folder containing `project.godot` and ask the agent to
open this project with Godot MCP and install the addon. Restart Godot if the project
was already open. You can skip steps 1–3 below, but read
[Before you hand over to the agent](#before-you-hand-over-to-the-agent). ChatGPT web can't
start this local server.

The installer adds a local entry to `~/.agents/plugins/marketplace.json` and copies the
program, skill, logo and notices to `~/.agents/plugins/godot-mcp/<version>/`. The client
uses its own installed copy. You can delete the download. For an update, repeat the
installation with the new archive and refresh or reinstall the plugin in Desktop.
Uninstall through **Plugins** or `codex plugin remove godot-mcp@personal` (substitute your
marketplace name). This leaves the marketplace entry and the addon in your project.

### GitHub marketplace

If you already maintain `godot-mcp` on your client's `PATH`, you can install the skill
and server configuration from GitHub instead. This option uses your existing executable.

```bash
codex plugin marketplace add Rui-Duarte-Oliveira/GodotMCP --sparse .agents/plugins --sparse plugins/godot-mcp
codex plugin add godot-mcp@godot-tools
```

## MCP bundle

If your client supports local binary MCP bundles, install `godot-mcp-3.3.5.mcpb` from
[Releases](https://github.com/Rui-Duarte-Oliveira/GodotMCP/releases) through the client.
The bundle includes the programs for all three systems. You can skip steps 1–3 below.
In [Claude Desktop](https://support.claude.com/en/articles/10949351-get-started-with-local-mcp-servers-on-claude-desktop),
use **Install Extension** in the advanced extension settings.

1. Select the folder containing `project.godot` when the client asks for your Godot project.
2. Ask your agent to install the Godot MCP addon in that project. The
   `godot_project` action `install_addon` copies the addon and enables it in `project.godot`.
3. Restart Godot if the project was already open. Ask your agent to check `godot_status`.
4. Read [Before you hand over to the agent](#before-you-hand-over-to-the-agent).

To update, install the new bundle through the same client. If the client doesn't support
bundles or you want the smaller download for your system, use the archive below.

## npm

With Node.js 24 or newer, install the server from the GitHub release. Run the second
command in the folder containing `project.godot`.

```bash
npm install -g https://github.com/Rui-Duarte-Oliveira/GodotMCP/releases/latest/download/godot-mcp-npm.tgz
godot-mcp install .
```

Restart Godot if it was open. Use `godot-mcp` as your [client's command](#3-your-agent).
Run the same npm install command to update. For `--install-plugin`, use the
[native archive](#codex-and-chatgpt-desktop).

To try a specific release without a global install, set the client's command to `npx`
and pass these arguments. Replace the last one with your project folder.

```json
["--yes", "https://github.com/Rui-Duarte-Oliveira/GodotMCP/releases/download/v3.3.5/godot-mcp-npm.tgz", "/path/to/project"]
```

Ask the agent to install the addon. If your client can't launch npm commands on
Windows, use the archive below.

## 1. The program

Get the archive for your system from [Releases](https://github.com/Rui-Duarte-Oliveira/GodotMCP/releases),
`godot-mcp-<version>-linux-x64.tar.gz`, `godot-mcp-<version>-macos-arm64.tar.gz` or
`godot-mcp-<version>-windows-x64.zip`. Nothing else is needed: no Node.js, no npm. Unpack it into a
folder of your own:

```bash
mkdir -p ~/.local/opt/godot-mcp && tar -xzf godot-mcp-3.3.5-linux-x64.tar.gz -C ~/.local/opt/godot-mcp
```

On macOS, use the `macos-arm64` archive in that command.

```powershell
Expand-Archive godot-mcp-3.3.5-windows-x64.zip -DestinationPath "$env:LOCALAPPDATA\Programs\godot-mcp"
```

The folder holds the program (`godot-mcp`, or `godot-mcp.exe`), `INSTALL.md` (a short version of
this guide), `LICENSE`, `THIRD_PARTY_NOTICES.md` and `agent-skill/`. Check it with
`<godot-mcp> --version`; `<godot-mcp> --help` lists its commands.

The program carries its addon and the Godot manual and unpacks them into your cache folder
(`~/.cache/godot-mcp/`, on macOS `~/Library/Caches/godot-mcp/`, on Windows `%LOCALAPPDATA%\godot-mcp\`) the first time they are needed.

Run `godot-mcp --check-update` to check GitHub immediately, even when automatic checks are
disabled. It bypasses the 24-hour cache and prints highlights and a download link if a newer
stable version exists. When the server connects to Godot, the editor shows an update once
per new version. Click **View release** in the toast or find the link later in **Output**.
The notice compares the shipped addon and agent skills with your server version, including
skipped releases. It cannot see edits to your own skill copies. If the skills changed, merge
the new `agent-skill/` files into the copies you use.

Updating needs no cleanup: replace the program (close your agents first on Windows). An unpacked
copy that no running server has used for a day is removed when a server next unpacks.

**Windows:** the program is not code-signed, so SmartScreen may show "Windows protected your PC"
the first time: choose **More info → Run anyway**. Antivirus may also scan the program, and the
`koffi.node` file it unpacks, on first use.

**macOS:** the program is not notarized by Apple. If macOS refuses to open it, clear the download
mark once:

```bash
xattr -dr com.apple.quarantine ~/.local/opt/godot-mcp
```

## 2. The addon in your project

```bash
<godot-mcp> install /path/to/your/project
```

This copies `addons/godot_mcp/` into the project and enables it (editor plugin plus the
`McpRuntime` autoload, which does nothing in release exports). If the editor is open, restart it
or enable **Godot MCP** under Project Settings › Plugins.

At startup and when the agent opens a project, `godot-mcp` replaces an installed addon that differs from its bundled copy,
including local edits, unless the project's addon is newer. It saves the old copy under `.godot/mcp/addon-<old version>/`,
adding `-2`, `-3` and so on for later backups. Restart the editor to load the update.
Run `install` to update immediately. Automatic updates skip projects without the addon.

You can commit the addon to your own project. Include the [license](../LICENSE) if you
share it. Get a written agreement before installing it for a company or client, even
in a private repository.

## 3. Your agent

The server finds the project from its argument, the `GODOT_PROJECT` variable, or the folder the
agent runs in (or a single subfolder with a `project.godot`).

**Claude Code** (in the project folder):

```bash
claude mcp add godot -- ~/.local/opt/godot-mcp/godot-mcp
```

```powershell
claude mcp add godot -- "$env:LOCALAPPDATA\Programs\godot-mcp\godot-mcp.exe"
```

Use the program's full path, and on Windows `godot-mcp.exe` itself (no `cmd /c`).
Use `--scope project` to save the configuration in `.mcp.json` if the installation path
is the same on every machine.

**Codex and ChatGPT Desktop** share [local MCP settings](https://developers.openai.com/codex/mcp/).
In the desktop app, go to **Settings → MCP servers → Add server**. Choose **STDIO**,
enter the full path to the executable as the command and your project folder as the
argument. Save and restart. ChatGPT web doesn't read this local configuration.

Alternatively, run `codex mcp add godot -- godot-mcp "/path/to/your/project"` with
the program on your `PATH`, or edit `~/.codex/config.toml` directly:

```toml
[mcp_servers.godot]
command = "/home/you/.local/opt/godot-mcp/godot-mcp"
args = ["/path/to/your/project"]
tool_timeout_sec = 600
```

Codex gives up on a call after 60 seconds by default, and tests, exports and waits for a game to
exit can take longer.

On Windows: `command = 'C:\Users\you\AppData\Local\Programs\godot-mcp\godot-mcp.exe'` (single quotes, so
the backslashes stay literal) and `args = ["C:/path/to/your/project"]`.

**Cursor** (`.cursor/mcp.json` in the project):

```json
{ "mcpServers": { "godot": { "type": "stdio", "command": "godot-mcp", "args": ["/path/to/your/project"] } } }
```

**VS Code** (`.vscode/mcp.json` in the project):

```json
{ "servers": { "godot": { "type": "stdio", "command": "godot-mcp", "args": ["${workspaceFolder}"] } } }
```

In both examples, replace `godot-mcp` with its full path if it isn't on the client's
`PATH`. On Windows, use forward slashes, e.g. `C:/Users/you/AppData/Local/Programs/godot-mcp/godot-mcp.exe`.
For VS Code, open the folder containing `project.godot` as the workspace.

Then teach the agent how to work through the tools instead of editing Godot's files by hand: copy
[`SKILL.md`](agent-skill/SKILL.md) and [`gotchas.md`](agent-skill/gotchas.md) from the archive's
`agent-skill/` folder to `.claude/skills/godot-mcp/` (Claude Code; the folder name must stay
`godot-mcp`), or paste [`AGENTS-snippet.md`](agent-skill/AGENTS-snippet.md) into your project's
`AGENTS.md` (Codex, Cursor):

```bash
mkdir -p .claude/skills/godot-mcp && cp ~/.local/opt/godot-mcp/agent-skill/{SKILL,gotchas}.md .claude/skills/godot-mcp/
```

```powershell
New-Item -ItemType Directory -Force .claude/skills/godot-mcp; Copy-Item "$env:LOCALAPPDATA\Programs\godot-mcp\agent-skill\SKILL.md","$env:LOCALAPPDATA\Programs\godot-mcp\agent-skill\gotchas.md" .claude/skills/godot-mcp/
```

Copy them again after updating `godot-mcp`; check first whether you changed your copies.

The skill tells the agent not to edit scenes and resources as text. To have Claude Code refuse
such edits, add deny rules to `.claude/settings.json` in the project:

```json
{
  "permissions": {
    "deny": ["Edit(*.tscn)", "Edit(*.scn)", "Edit(*.tres)", "Edit(*.res)", "Edit(*.import)", "Edit(*.uid)", "Edit(project.godot)"]
  }
}
```

They cover Claude Code's file-editing tools and the shell commands it recognizes as file edits
(`sed`, `tee`, redirects), at any depth in the project. The `godot_*` tools are not affected.

## 4. Godot

Open your project in the Godot editor as usual. The agent connects to it by itself; a small
**● Agent working (claude) — Stop** indicator appears in the editor toolbar while it works, and
a toast appears when its session ends. Without an open editor, the agent can still do file-level work
(scripts, validation, tests, export) or start an editor itself.

### Before you hand over to the agent

Do this before your first request and each time after:

1. Save your scenes, scripts and resources. Godot MCP expects to be the only one changing the
   project while an agent works.
2. Let the agent finish before you change the project again. Wait for its final answer: the toast
   also appears after two minutes without calls by default. You can watch in the editor, or press
   **Stop** to interrupt it. Work that already started may still finish.
3. Review the changes, then continue.

Several agents can read at the same time. Let only one change the project at a time, also with
tools other than Godot MCP. The program does not lock the project. See
[what it checks](../README.md#editing-with-an-agent).

### Working in project copies

Two agents that both write need two folders, for example a Git worktree or a plain copy.

- **One server per copy.** A client connection has one open project, and its subagents share it.
  Start a client in each copy, or point its server at that folder. The session (its status, `end`
  and `revert`) also belongs to one connection.
- **Leave out `.godot/mcp` when you copy a folder.** Its `editor.json` would connect the
  copy's server to the editor of the first project.
- **Starting Godot yourself.** With `GODOT_MCP_WORKER=1`, an editor process (`--editor`, `--import`,
  `--export-release`) loads the plugin but the plugin does nothing, so you don't have to
  disable it in `project.godot`. Set the variable only for the one command that starts Godot on the
  copy, never for the whole system or in the MCP client's settings.

  ```sh
  GODOT_MCP_WORKER=1 godot --headless --import --path ../game-copy
  ```

  ```powershell
  $env:GODOT_MCP_WORKER = "1"; godot --headless --import --path ..\game-copy; Remove-Item Env:GODOT_MCP_WORKER
  ```

  `godot_editor start` ignores an inherited variable.
- **`user://` is shared.** Godot picks that folder by the project's name, so all copies read and
  write the same saves, settings and logs. `godot_test` uses a temporary folder on Windows and Linux.
  For other runs, use different file names or run them one after another.

### Finding Godot

The server looks for the Godot binary in this order:

1. `"godot"` in `godot-mcp.json` in the project root;
2. the `GODOT_BIN` environment variable;
3. a binary under `~/.local/share/godot-mcp/engines/` (macOS: `~/Library/Application Support/godot-mcp/engines/`,
   Windows: `%APPDATA%\godot-mcp\engines\`)
   matching the project's version (`config/features` in `project.godot`);
4. `godot` on `PATH` (Windows: `godot.exe`, such as winget's link or a Scoop shim).
5. on macOS, `Godot.app` in `/Applications` or `~/Applications`.

On Windows, name the Godot `.exe` itself (`Godot_v4.8-stable_win64.exe`). If you name the
`_console.exe` beside it, the server uses the `.exe` instead: the console wrapper is a separate
process, so the server could not match its pid to the editor.

## Configuration (optional)

`godot-mcp.json` in the project root:

```json
{
  "godot": "/opt/godot/Godot_v4.8-stable_linux.x86_64",
  "run_args": ["--server=http://localhost:8080"],
  "idle_seconds": 120,
  "allow_exec": true,
  "toolsets": ["all"],
  "export_dir": "build"
}
```

| Key | Default | Meaning |
| --- | --- | --- |
| `godot` | found as above | Godot binary (on Windows write `C:/Godot/Godot_v4.8-stable_win64.exe` or escape the backslashes) |
| `run_args` | `[]` | Arguments passed to every game run (after `--`) |
| `idle_seconds` | `120` | The agent's session ends after this many seconds without calls |
| `allow_exec` | `true` | Allow `godot_exec`, `godot_ext call`, `godot_run` with `script` and the `code` of `godot_perf` (every run is logged to `.godot/mcp/exec.log`). Wait conditions, scenario and debug expressions still run code when this is off |
| `toolsets` | `["all"]` | Trim the tool list, e.g. `["core", "scene", "game"]`, or `["code"]` for coding work (core, script, scene, resources, tests, runs and logs) |
| `export_dir` | `build` | Where exports go |

Environment variables: `GODOT_BIN`, `GODOT_PROJECT`, `GODOT_MCP_IDLE_SECONDS`,
`GODOT_MCP_ALLOW_EXEC`, `GODOT_MCP_TOOLSETS`, `GODOT_MCP_EXPORT_DIR`. `GODOT_MCP_WORKER` is only for
single commands on [project copies](#working-in-project-copies).

## Safety, in short

- The editor plugin listens on `127.0.0.1` only and checks a random token stored in
  `.godot/mcp/editor.json` (readable only by you on Linux and macOS; on Windows the file gets the project
  folder's permissions, which under your user folder means only you and administrators).
- Writes stay inside the project (`res://`) and `user://`.
- No shell: the server only runs Godot, with argument lists, and stops what it started.
- These checks catch accidents. They do not make it safe to edit at the same time as the agent.
  The file and script tools refuse to write a file that changed since the agent read it, or a scene,
  script or resource with unsaved changes in an editor that runs the addon. Text in the shader
  editor is not checked. Scenes with unsaved changes are edited live
  in the editor, and saving them writes your changes too. GDScript snippets and edits made outside
  the tools skip these checks and the backups. Stop the editor before using other tools to
  change scripts inside folders marked with `.gdignore`. Godot omits them from the editor index.
- Every editor edit is one undo step named `MCP: …`. The first time a session writes a file,
  the original is copied to `.godot/mcp/backup/<session>/` (also before the agent saves a scene
  in the editor); `godot_session revert` restores it, but never over a change you made after the
  agent wrote the file, nor a scene or resource the agent saved with your unsaved edits in it
  (unless it passes `force`).
- When the agent's session ends, the server releases the input it holds in games and lets your
  own keyboard and mouse back in (`godot_input block`).
- No telemetry. The only external request is a background check of the public GodotMCP
  release on `api.github.com`. It sends no project data or installed version. The server
  caches the result for 24 hours and includes a notice in the next successful tool response
  when a newer stable release is available. Offline failures are silent. Set
  `GODOT_MCP_CHECK_UPDATES=0` in the MCP server environment to disable automatic checks.

## Troubleshooting

- **"No Godot editor is running for this project"**: open the project in Godot, or let the
  agent call `godot_editor {action: "start"}`.
- **"The editor plugin has no method …"**: the editor still runs an older addon; restart it
  (the server updates the project's copy when it starts or opens the project, or run `<godot-mcp> install <project>`).
- **"Could not unpack godot-mcp's files into …"**: the cache folder is not writable or the disk is
  full. Free space, or point `XDG_CACHE_HOME` (Windows: `LOCALAPPDATA`) at a writable folder.
- **"project.godot has no McpRuntime autoload"** (or `godot_status` shows `plugin: false` or
  `autoload: false`): the project.godot lines that enable the addon are gone, for example after a
  stash or a branch switch while the addon folder is not committed. The agent can call
  `godot_project {action: "install_addon"}`, which changes only those two keys; restart the
  editor afterwards if the plugin was off.
- **"Paused by the developer"**: someone pressed Stop in the editor toolbar; press Resume.
- **Real input on Windows** (`real: true`): Windows only lets a program bring a window to the front
  in some situations. If the agent reports that the game window could not get focus, click the
  game window once and let it retry. A game started as administrator only takes real input from
  a server that also runs as administrator.
- Logs from the server go to the agent's MCP log (stderr). The editor plugin prints errors to
  the Godot Output panel.
