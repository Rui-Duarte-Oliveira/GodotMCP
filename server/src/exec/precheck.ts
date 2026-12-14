import { join } from "node:path";
import type { Ctx } from "../context.ts";
import { fail } from "../errors.ts";
import { languageServer } from "../lsp/connect.ts";

interface Source {
  source: string;
  /** Snippet line of each generated line (0: generated). */
  map: number[];
}

// The language server can catch parse errors without printing them to the editor's Output panel.
export async function precheckSnippet(ctx: Ctx, code: string): Promise<number | undefined> {
  const reply = await ctx.editor.call<{ sources?: Source[] }>("exec.sources", { code }).catch(() => undefined);
  if (!reply?.sources?.length) return undefined;
  const client = await languageServer(ctx).catch(() => undefined);
  if (!client) return undefined;
  const file = join(ctx.project.mcpDir, "exec", "snippet_check.gd");
  for (const [i, source] of reply.sources.entries()) {
    const diagnostics = await client.sync(file, source.source).catch(() => undefined);
    if (!diagnostics) return undefined;
    const error = diagnostics.find((d) => (d.severity ?? 1) === 1);
    if (!error) return i;
    if (i + 1 === reply.sources.length) snippetError(source.map, error.range.start.line, error.message);
  }
}

function snippetError(map: number[], line: number, message: string): never {
  const at = map[line] || Math.max(1, line + 1 - map.filter((n) => n === 0).length);
  const helpers = /Standalone lambdas|not found in base self/.test(message)
    ? " (declare helpers as top-level `func name():` blocks; they see the bindings, not the snippet's local variables)"
    : "";
  fail(`The snippet does not compile at line ${at}: ${message}${helpers}`);
}
