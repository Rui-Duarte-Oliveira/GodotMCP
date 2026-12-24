import { z } from "zod";
import { fail } from "../errors.ts";
import { COMMANDS, readCommands } from "../game/commands.ts";
import { defineTool } from "./registry.ts";

export default defineTool({
  name: "godot_ext",
  toolset: "game",
  summary:
    "Project-defined commands: public functions of res://mcp/commands.gd (## comments are their docs); list and call.",
  actions: {
    list: {
      desc: "Commands with their arguments and docs.",
      params: {},
      run: async (_a, ctx) => {
        const commands = readCommands(ctx.project);
        if (!commands) fail(`${COMMANDS} does not exist; add functions there (extends Node) to make project commands.`);
        return { commands };
      },
    },
    call: {
      desc: "Call a command in the running game (default) or in the editor (target editor; the script needs @tool). Commands and snippets run in order per game. Args as GDScript literals or JSON.",
      params: {
        name: z.string(),
        args: z.array(z.unknown()).optional(),
        target: z.enum(["game", "editor"]).optional(),
        run: z.string().optional(),
        timeout: z.number().min(1).max(600).optional().describe("Seconds to wait (default 120)"),
      },
      example: { name: "give_item", args: ["sword", 3] },
      // Commands are project code an agent can write, so the rules of godot_exec apply.
      edits: true,
      execution: "game",
      run: async ({ name, args = [], target = "game", run, timeout = 120 }, ctx) => {
        const runId = target === "game" ? run : undefined;
        ctx.appendLog(
          "exec.log",
          `--- ${new Date().toISOString()} command ${target}${runId ? ` ${runId}` : ""}\n${JSON.stringify(name)} ${JSON.stringify(args)}\n`,
        );
        const params = { name, args };
        if (target === "editor") return ctx.editor.call("ext.call", params, timeout * 1000);
        return ctx.runs.call(runId, "ext.call", params, timeout * 1000);
      },
    },
  },
});
