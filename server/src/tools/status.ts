import { existsSync } from "node:fs";
import { capped } from "../project/fs_helpers.ts";
import { addonNote, addonState } from "../project/install.ts";
import { versionAtLeast } from "../config.ts";
import { readCommands } from "../game/commands.ts";
import { VERSION } from "../version.ts";
import { editorChecks } from "../lsp/connect.ts";
import { queue, executing } from "./queue.ts";
import { defineTool } from "./registry.ts";

export default defineTool({
  name: "godot_status",
  toolset: "core",
  summary: "Engine, project, editor connection, running games and session in one call.",
  actions: {
    get: {
      desc: "Everything at a glance.",
      run: async (_args, ctx) => {
        const out: Record<string, unknown> = { server: VERSION };
        try {
          const bin = ctx.godotBin();
          const version = ctx.godotVersion();
          // The console wrapper beside a Windows Godot prints to the terminal it runs in.
          const console = bin.replace(/\.exe$/i, "_console.exe");
          out.godot = {
            bin,
            version,
            support: support(version),
            ...(process.platform === "win32" && console !== bin && existsSync(console) ? { console } : {}),
          };
        } catch (error) {
          out.godot = { error: (error as Error).message };
        }
        if (!ctx.hasProject) {
          out.project = null;
          out.hint = 'Call godot_project {action: "open", path} to pick a project.';
          return out;
        }
        const addon = addonState(ctx.project.root);
        out.project = {
          root: ctx.project.root,
          name: ctx.project.name,
          addon,
          ...(addon.files && addon.plugin && addon.autoload
            ? {}
            : {
                addon_hint:
                  'godot_project {action: "install_addon"} enables what is missing (only those project.godot keys change).',
              }),
        };
        const info = ctx.editor.readInfo();
        const note = addon.files ? addonNote(ctx.project.root, info) : undefined;
        if (note) out.addon = note;
        if (queue.running) out.running = queue.running;
        const code = executing();
        if (code.length) out.executing = capped(code, 10);
        const checks = editorChecks(ctx);
        if (checks.length) out.checking = capped(checks, 10);
        // The developer's open editor is found by itself: connect now so the answer is the real state.
        if (info && !ctx.editor.connected) await ctx.editor.connect().catch(() => undefined);
        if (info) {
          const editor: Record<string, unknown> = {
            running: true,
            connected: ctx.editor.connected,
            pid: info.pid,
            version: info.godot_version,
          };
          if (info.headless) editor.headless = true;
          if (ctx.editor.connected) {
            const ping = await ctx.editor.ping(2500, true);
            if (!ping)
              editor.busy =
                "The editor does not answer: its main thread is blocked (an import, a long operation, or a freeze).";
            else {
              if (ping.dialogs?.length) editor.dialogs = ping.dialogs;
              if (ping.scanning) editor.scanning = true;
              if (ping.running)
                editor.working_on = `${ping.running} for ${Math.round((ping.running_ms ?? 0) / 1000)} s`;
            }
          }
          out.editor = editor;
        } else {
          const last = ctx.editor.lastExitText();
          out.editor = {
            running: false,
            ...(last ? { last: last[0]!.toUpperCase() + last.slice(1) } : {}),
            hint: 'godot_editor {action: "start"} opens it.',
          };
        }
        out.games = ctx.runs.running().map((r) => ({ run: r.id, kind: r.kind }));
        // Agents call godot_ext only when they know that the project has commands.
        if (ctx.config.allow_exec && ctx.tools.has("godot_ext")) {
          try {
            const commands = readCommands(ctx.project);
            if (commands?.length)
              out.godot_ext = capped(
                commands.map((c) => c.name),
                40,
              );
          } catch (error) {
            out.godot_ext = { error: (error as Error).message };
          }
        }
        out.session = ctx.session.active
          ? { id: ctx.session.id, files: ctx.session.written.size, paused: ctx.paused }
          : null;
        return out;
      },
    },
  },
});

function support(version: string): string {
  if (versionAtLeast(version, "4.9.0")) return "untested";
  if (versionAtLeast(version, "4.8.0")) return "primary";
  if (versionAtLeast(version, "4.6.0")) return "full";
  if (versionAtLeast(version, "4.4.0")) return "core workflows; newer features need 4.6+";
  return "unsupported (needs Godot 4.4+)";
}
