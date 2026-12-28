import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Absolute paths of project files with one of `exts` (".gd"), skipping hidden entries and this
 * server's own addon. Godot skips folders with `.gdignore`, while scene tools can read them on disk.
 * "A.TRES" counts too, because Godot loads it.
 */
export function projectFiles(root: string, exts: string[], { includeIgnored = false } = {}): string[] {
  const out: string[] = [];
  const visit = (dir: string) => {
    if (!includeIgnored && existsSync(join(dir, ".gdignore"))) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const full = join(dir, entry.name);
      const name = entry.name.toLowerCase();
      if (entry.isDirectory()) {
        if (full === join(root, "addons", "godot_mcp")) continue;
        visit(full);
      } else if (exts.some((e) => name.endsWith(e))) {
        out.push(full);
      }
    }
  };
  visit(root);
  return out.sort();
}
