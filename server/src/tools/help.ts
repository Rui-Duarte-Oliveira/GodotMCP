import { z } from "zod";
import { fail } from "../errors.ts";
import { defineTool, type Tool } from "./registry.ts";
import { helpFor } from "./schema.ts";

/** godot_help, built over the active tool list. */
export function helpTool(tools: Tool[]): Tool {
  return defineTool({
    name: "godot_help",
    summary:
      'Without action: every action of a tool with its parameters. With action: that one, e.g. {tool: "godot_node", action: "set"}.',
    actions: {},
    direct: {
      params: { tool: z.string(), action: z.string().optional() },
      run: async ({ tool, action }: { tool: string; action?: string }) => {
        const name = tool.startsWith("godot_") ? tool : `godot_${tool}`;
        const found = tools.find((t) => t.name === name);
        if (!found) fail(`No tool ${name}; tools: ${tools.map((t) => t.name).join(", ")}.`);
        return helpFor(found, action);
      },
    },
  });
}
