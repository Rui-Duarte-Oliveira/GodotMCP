# Installing Godot MCP

Follow these steps in order. They are written for a person or an AI agent that has only this
unpacked folder.

## 1. What this is

`godot-mcp` (on Windows `godot-mcp.exe`) is an MCP server for Godot 4 projects. An MCP client
(Claude Code, Codex, Cursor, …) starts it over stdio and talks to it. Do not run it by hand,
except for `install`, `--install-plugin`, `--check-update`, `--version` and `--help`. Otherwise it waits for MCP messages.

This folder holds:

- the program, `godot-mcp` or `godot-mcp.exe` (it carries the Godot addon and the Godot manual);
- `INSTALL.md`, this guide;
- `agent-skill/`: `SKILL.md`, `gotchas.md` and `AGENTS-snippet.md`, which teach an agent to work
  through the tools;
- `LICENSE` and `THIRD_PARTY_NOTICES.md`.

## 2. Requirements

Linux or Windows 10/11 (x64), or macOS on Apple silicon (experimental), and a standard (non-.NET)
Godot 4.4 or newer; 4.8 is recommended.
Nothing else: no Node.js, no npm.

## Codex and ChatGPT Desktop plugin

From this folder, run `./godot-mcp --install-plugin` or, in Windows PowerShell,
`.\godot-mcp.exe --install-plugin`. Restart ChatGPT Desktop and install **Godot MCP**
from your personal marketplace under **Plugins**. To install through a recent Codex CLI
in the same command, add `--codex`.

The installer adds the server and skill to your personal marketplace in `~/.agents/plugins/`.
You can delete the download. If you already have a manual `godot` server, disable it
before enabling the plugin. Start a new local chat in your Godot project and ask the
agent to open this project and install the Godot MCP addon. Restart Godot if already open.
You can skip the manual setup below, but read
[Before you hand over to the agent](#before-you-hand-over-to-the-agent).

## 3. Put the program somewhere permanent

Move this folder to a place it can stay, for example `~/.local/opt/godot-mcp/` on Linux and macOS or
`%LOCALAPPDATA%\Programs\godot-mcp\` on Windows. Below, `<godot-mcp>` is the program's full path
there. Check it:

```bash
~/.local/opt/godot-mcp/godot-mcp --version
```

```powershell
& "$env:LOCALAPPDATA\Programs\godot-mcp\godot-mcp.exe" --version
```

Windows may show "Windows protected your PC" the first time (the program is not code-signed):
choose **More info → Run anyway**.

If macOS refuses to open it (the program is not notarized by Apple), clear the download mark once:

```bash
xattr -dr com.apple.quarantine ~/.local/opt/godot-mcp
```

## 4. Add it to a Godot project

```bash
<godot-mcp> install /path/to/your/project
```

This copies `addons/godot_mcp/` into the project and enables it (the editor plugin and the
`McpRuntime` autoload, which does nothing in release exports). If the project is open in the
Godot editor, restart the editor, or enable **Godot MCP** under Project Settings › Plugins.

## 5. Register it with the client

Use the program's full path. On Windows, name `godot-mcp.exe` itself, not `cmd /c`.

**Claude Code**, run in the project folder:

```bash
claude mcp add godot -- ~/.local/opt/godot-mcp/godot-mcp
```

```powershell
claude mcp add godot -- "$env:LOCALAPPDATA\Programs\godot-mcp\godot-mcp.exe"
```

**Codex and ChatGPT Desktop** share local MCP settings. In the desktop app, open
**Settings → MCP servers → Add server**, choose **STDIO** and enter the program's full
path as the command and your project folder as the argument. Save and restart.
ChatGPT web doesn't read these settings.

Alternatively, configure the same server in `~/.codex/config.toml`:

```toml
[mcp_servers.godot]
command = "/home/you/.local/opt/godot-mcp/godot-mcp"
args = ["/path/to/your/project"]
tool_timeout_sec = 600
```

Codex gives up on a call after 60 seconds by default, and tests, exports and waits for a game to
exit can take longer.

On Windows: `command = 'C:\Users\you\AppData\Local\Programs\godot-mcp\godot-mcp.exe'` (single
quotes keep the backslashes) and `args = ["C:/path/to/your/project"]`.

**Cursor**, in `.cursor/mcp.json` in the project:

```json
{ "mcpServers": { "godot": { "type": "stdio", "command": "/home/you/.local/opt/godot-mcp/godot-mcp", "args": ["/path/to/your/project"] } } }
```

**VS Code**, in `.vscode/mcp.json` with the project folder open:

```json
{ "servers": { "godot": { "type": "stdio", "command": "/home/you/.local/opt/godot-mcp/godot-mcp", "args": ["${workspaceFolder}"] } } }
```

On Windows: `"command": "C:/Users/you/AppData/Local/Programs/godot-mcp/godot-mcp.exe"`.

The server finds the project from its argument, the `GODOT_PROJECT` variable, or the folder the
client runs in (or its one subfolder with a `project.godot`). It finds Godot through `"godot"` in
`godot-mcp.json` in the project, the `GODOT_BIN` variable, or `godot` on `PATH`. Godot is not
part of this download (get it from <https://godotengine.org/download>). The surest way is a
`godot-mcp.json` file in the project folder with Godot's full path, written with forward slashes:

```json
{ "godot": "C:/Godot/Godot_v4.8-stable_win64.exe" }
```

On Windows either the `.exe` or its `_console.exe` works. On macOS, name `Godot.app`; it is found
by itself in `/Applications`.

## 6. Teach the agent

- **Claude Code:** copy `agent-skill/SKILL.md` and `agent-skill/gotchas.md` to
  `.claude/skills/godot-mcp/` in the project (the folder name must stay `godot-mcp`).
- **Codex, Cursor:** paste `agent-skill/AGENTS-snippet.md` into the project's `AGENTS.md`.

Optionally, merge these Claude Code rules into the project's `.claude/settings.json` to
prevent direct text edits to Godot files. Keep any existing rules.

```json
{
  "permissions": {
    "deny": ["Edit(*.tscn)", "Edit(*.scn)", "Edit(*.tres)", "Edit(*.res)", "Edit(*.import)", "Edit(*.uid)", "Edit(project.godot)"]
  }
}
```

## 7. Check it

Restart the client, then have the agent call `godot_status {action: "get"}`. Expect the Godot
version, the project with `addon: {files: true, plugin: true, autoload: true}`, and the editor
(running or not). When something is missing, the answer's `hint` or `error` says what to do.

The agent reaches the editor you open on the project (Godot's editor, with the plugin enabled) by
itself. Without one open, `godot_editor {action: "start"}` opens it; `godot_status` then shows
`editor: {connected: true, …}`.

### Before you hand over to the agent

Do this before the first request and each time after:

1. Save your scenes, scripts and resources. Godot MCP expects to be the only one changing the
   project while an agent works. It does not lock the project.
2. Let the agent finish before you change the project again. You can watch in the editor, or press
   **Stop** in its toolbar to interrupt the agent. Work that already started may still finish.
3. Review the changes, then continue.

Several agents can read at the same time. Let only one change the project at a time, also with
tools other than Godot MCP.

## 8. Update and remove

Run `godot-mcp --check-update` to check GitHub now. The server also checks for a newer stable
release in the background and caches the result for 24 hours. It asks your agent to share
highlights and a download link once per connection. In Godot, click **View release** on the
toast or find the link and highlights in **Output**. The editor shows these once per release
when the server connects. Notices identify changes to the addon and agent skills since your
server version. The check never downloads or replaces the program. To disable automatic checks, set
`GODOT_MCP_CHECK_UPDATES=0` in the MCP server environment.

An update is not a clean install. For each project that uses Godot MCP:

1. Replace the program with the new one (on Windows, close your agents first).
2. **The addon.** The program updates `addons/godot_mcp/` in the project itself the next time it
   starts there, when the copy differs from its own (local changes included) and is not newer. The old copy is
   kept in `.godot/mcp/addon-<old version>/`. Further backups get a numeric suffix starting at
   `-2`. While the editor still runs the old copy, `addon` in `godot_status` says to restart it.
   `<godot-mcp> install <project>` updates the addon immediately and prints the backup path.
3. **The skill** stays manual. If it changed, compare the installed `SKILL.md` and `gotchas.md` (or the section
   in `AGENTS.md`) with the new `agent-skill/` files. Keep your local changes and merge in the
   new text.
4. Restart the Godot editor of that project, so it loads the new addon.

To remove it from a project, disable **Godot MCP** under Project Settings › Plugins, remove the
`McpRuntime` autoload, and delete `addons/godot_mcp/`.

## 9. License

Free for individuals, non-profits and schools, including individuals' commercial games.
Companies, and anyone working for one, need a written agreement first. See `LICENSE`.

## 10. The full guide

<https://github.com/Rui-Duarte-Oliveira/GodotMCP/blob/main/docs/install.md> covers
configuration, safety and troubleshooting.
