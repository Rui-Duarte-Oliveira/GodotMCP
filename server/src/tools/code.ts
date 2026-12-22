import { z } from "zod";
import {
  completion,
  definition,
  hover,
  references,
  rename,
  symbols,
  workspaceSymbols,
  type Spot,
} from "../lsp/code.ts";
import { defineTool } from "./registry.ts";

const spot = {
  path: z.string().describe("res:// script"),
  line: z.number().min(1).optional().describe("1-based line; without it, symbol's first occurrence in code"),
  column: z.number().min(1).optional().describe("1-based column; or give symbol"),
  symbol: z
    .string()
    .optional()
    .describe("text on that line to point at, instead of column; alone, its first occurrence in the file"),
};

export default defineTool({
  name: "godot_code",
  toolset: "script",
  summary: "GDScript language server: symbols, hover, definition, references, rename, completion, workspace symbols.",
  actions: {
    symbols: {
      desc: "Members of a script (name, kind, line, signature).",
      params: { path: z.string() },
      run: async ({ path }: { path: string }, ctx) => symbols(ctx, path),
    },
    hover: {
      desc: "Signature and docs of the name at a position.",
      params: spot,
      example: { path: "res://main.gd", line: 15, symbol: "add" },
      run: async (a: Spot, ctx) => hover(ctx, a),
    },
    definition: {
      desc: "Where the name at a position is declared ({path, line, column}).",
      params: spot,
      run: async (a: Spot, ctx) => definition(ctx, a),
    },
    references: {
      desc: "Find uses of the identifier across project scripts, excluding strings and comments.",
      params: { ...spot, limit: z.number().min(1).optional() },
      run: async (a: Spot & { limit?: number }, ctx) => references(ctx, a, a.limit),
    },
    rename: {
      desc: "Preview a rename in code and, for a method, in the scene connections that call it; strings and comments stay. Use apply:true to write the edits.",
      params: { ...spot, name: z.string().describe("new identifier"), apply: z.boolean().optional() },
      example: { path: "res://math_util.gd", line: 6, symbol: "add", name: "plus", apply: true },
      edits: true,
      run: async (a: Spot & { name: string; apply?: boolean }, ctx) => rename(ctx, a, a.name, a.apply ?? false),
    },
    completion: {
      desc: "Completion labels at a position (column right after the typed prefix).",
      params: { ...spot, limit: z.number().min(1).optional() },
      run: async (a: Spot & { limit?: number }, ctx) => completion(ctx, a, a.limit),
    },
    workspace: {
      desc: "Find classes, functions, variables and signals by name across all scripts.",
      params: { pattern: z.string().describe("case-insensitive substring"), limit: z.number().min(1).optional() },
      run: async ({ pattern, limit }: { pattern: string; limit?: number }, ctx) =>
        workspaceSymbols(ctx, pattern, limit),
    },
  },
});
