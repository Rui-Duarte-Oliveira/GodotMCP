/** A public function of res://mcp/commands.gd. */
export interface Command {
  name: string;
  args?: string;
  returns?: string;
  doc?: string;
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
    let head = line.replace(/^@\w+\s+/, "");
    const start = /^(?:static\s+)?func\s+([A-Za-z_]\w*)\s*\(/.exec(head);
    if (start) {
      while (!/\)\s*(->\s*[^:]+)?:/.test(head) && i + 1 < lines.length) head += " " + lines[++i]!.trim();
      const m = /\((.*)\)\s*(?:->\s*([^:]+?))?\s*:/.exec(head);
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
