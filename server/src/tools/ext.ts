import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { fail } from "../errors.ts";
import { parseCommands } from "../game/commands.ts";
import { syncEditorRuns } from "../game/launch.ts";
import { defineTool } from "./registry.ts";

const COMMANDS = "res://mcp/commands.gd";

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
        const file = ctx.project.abs(COMMANDS);
        if (!existsSync(file))
          fail(`${COMMANDS} does not exist; add functions there (extends Node) to make project commands.`);
        return { commands: parseCommands(readFileSync(file, "utf8")) };
      },
    },
    call: {
      desc: "Call a command in the running game (default) or in the editor (target editor; the script needs @tool). Args as GDScript literals or JSON.",
      params: {
        name: z.string(),
        args: z.array(z.unknown()).optional(),
        target: z.enum(["game", "editor"]).optional(),
        run: z.string().optional(),
      },
      example: { name: "give_item", args: ["sword", 3] },
      run: async (a, ctx) => {
        const params = { name: a.name, args: a.args ?? [] };
        if (a.target === "editor") return ctx.editor.call("ext.call", params, 120000);
        if (!a.run && !ctx.runs.running().length) await syncEditorRuns(ctx);
        return ctx.runs.call(a.run, "ext.call", params, 120000);
      },
    },
  },
});
