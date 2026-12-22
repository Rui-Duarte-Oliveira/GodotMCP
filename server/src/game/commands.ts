import { existsSync, readFileSync } from "node:fs";
import type { Project } from "../project/paths.ts";

export const COMMANDS = "res://mcp/commands.gd";

/** A public function of res://mcp/commands.gd. */
export interface Command {
  name: string;
  args?: string;
  returns?: string;
  doc?: string;
}

const FUNCTION = /^(?:static\s+)?func\s+([A-Za-z_]\w*)\s*\(/;
/** The line that ends a function's header: "…) -> Type:". */
const HEADER_END = /\)\s*(->\s*[^:]+)?:/;

/** The project's commands, or undefined without a commands script. */
export function readCommands(project: Project): Command[] | undefined {
  const file = project.abs(COMMANDS);
  return existsSync(file) ? parseCommands(readFileSync(file, "utf8")) : undefined;
}

/**
 * Public functions of a commands script with their `##` doc comments. Functions starting with
 * "_" are private helpers. Multi-line parameter lists are joined.
 */
export function parseCommands(source: string): Command[] {
  const lines = source.split(/\r?\n/);
  const out: Command[] = [];
  let doc: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^##/.test(line)) {
      doc.push(line.replace(/^##\s?/, "").trim());
      continue;
    }
    if (/^@/.test(line) && !/^@\w+\s+func\b/.test(line)) continue;
    const head = [line.replace(/^@\w+\s+/, "")];
    const start = FUNCTION.exec(head[0]!);
    if (start) {
      // An unclosed parameter list must not swallow the functions after it.
      while (!HEADER_END.test(head.at(-1)!) && i + 1 < lines.length && !FUNCTION.test(lines[i + 1]!))
        head.push(lines[++i]!.trim());
      const m = HEADER_END.test(head.at(-1)!) ? /\((.*)\)\s*(?:->\s*([^:]+?))?\s*:/.exec(head.join(" ")) : null;
      const name = start[1]!;
      if (!name.startsWith("_")) {
        const cmd: Command = { name };
        const args = m?.[1]?.replace(/\s+/g, " ").replace(/,\s*$/, "").trim();
        if (args) cmd.args = args;
        const returns = m?.[2]?.trim();
        if (returns && returns !== "void") cmd.returns = returns;
        if (doc.length) cmd.doc = doc.join(" ").trim();
        out.push(cmd);
      }
    }
    doc = [];
  }
  return out;
}
