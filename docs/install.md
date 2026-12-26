# Installing Godot MCP

Linux or Windows 10/11 (x64), or macOS on Apple silicon (experimental), Godot 4.4 or newer (4.8
recommended), standard (non-.NET) Godot build. Commands are given for a Linux or macOS shell, then
for PowerShell. Below, `<godot-mcp>` stands for the full path of the program:
`~/.local/opt/godot-mcp/godot-mcp` on Linux and macOS,
`%LOCALAPPDATA%\Programs\godot-mcp\godot-mcp.exe` on Windows (if you unpacked it elsewhere, use
that path).

## 1. The program

Get the archive for your system from [Releases](https://github.com/Rui-Duarte-Oliveira/GodotMCP/releases),
`godot-mcp-<version>-linux-x64.tar.gz`, `godot-mcp-<version>-macos-arm64.tar.gz` or
`godot-mcp-<version>-windows-x64.zip`. Nothing else is needed: no Node.js, no npm. Unpack it into a
folder of your own:

```bash
mkdir -p ~/.local/opt/godot-mcp && tar -xzf godot-mcp-3.3.2-linux-x64.tar.gz -C ~/.local/opt/godot-mcp
```

On macOS, use the `macos-arm64` archive in that command.

```powershell
Expand-Archive godot-mcp-3.3.2-windows-x64.zip -DestinationPath "$env:LOCALAPPDATA\Programs\godot-mcp"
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

**Codex** (`~/.codex/config.toml`):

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
{ "mcpServers": { "godot": { "command": "/home/you/.local/opt/godot-mcp/godot-mcp" } } }
```

On Windows: `{ "mcpServers": { "godot": { "command": "C:/Users/you/AppData/Local/Programs/godot-mcp/godot-mcp.exe" } } }`.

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
a toast says when it is done. Without an open editor, the agent can still do file-level work
(scripts, validation, tests, export) or start an editor itself.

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
| `allow_exec` | `true` | Allow `godot_exec`, `godot_ext call` and the `code` of `godot_perf` (every run is logged to `.godot/mcp/exec.log`). Wait conditions, scenario and debug expressions still run code when this is off |
| `toolsets` | `["all"]` | Trim the tool list, e.g. `["core", "scene", "game"]`, or `["code"]` for coding work (core, script, scene, resources, tests, runs and logs) |
| `export_dir` | `build` | Where exports go |

Environment variables: `GODOT_BIN`, `GODOT_PROJECT`, `GODOT_MCP_IDLE_SECONDS`,
`GODOT_MCP_ALLOW_EXEC`, `GODOT_MCP_TOOLSETS`, `GODOT_MCP_EXPORT_DIR`.

## Safety, in short

- The editor plugin listens on `127.0.0.1` only and checks a random token stored in
  `.godot/mcp/editor.json` (readable only by you on Linux and macOS; on Windows the file gets the project
  folder's permissions, which under your user folder means only you and administrators).
- Writes stay inside the project (`res://`) and `user://`.
- No shell: the server only runs Godot, with argument lists, and stops what it started.
- A file you changed since the agent read it is never overwritten; scenes you have open with
  unsaved changes are edited live in the editor, never on disk.
- Every editor edit is one undo step named `MCP: …`. The first time a session writes a file,
  the original is copied to `.godot/mcp/backup/<session>/` (also before the agent saves a scene
  in the editor); `godot_session revert` restores it, but never over a change you made after the
  agent wrote the file, nor a scene the agent saved with your unsaved edits in it (unless it passes
  `force`).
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
