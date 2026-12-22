import { outline } from "./gdscript.ts";
import { sceneMaps, scripts } from "./refactor.ts";
import { folderOf, joinRes, type ProjectIndex } from "./refs.ts";
import { parseSections, setAttr } from "./tscn.ts";

/** A scene with its connections to a renamed method changed. */
export interface SceneEdit {
  path: string;
  /** The text the edit was made from. */
  base: string;
  content: string;
  /** 1-based position of each changed method name. */
  spots: Array<{ line: number; column: number }>;
}

/**
 * Renames method `name` in the scene connections that call it on a node whose script gets it from
 * one of `declaring`. Uses that may be meant but cannot be told, or live elsewhere, become warnings.
 */
export function renameConnections(
  index: ProjectIndex,
  declaring: Set<string>,
  name: string,
  to: string,
): { edits: SceneEdit[]; warnings: string[] } {
  const edits: SceneEdit[] = [];
  const warnings: string[] = [];
  const declarer = declarers(index, name);
  for (const path of index.files.filter((f) => /\.(tscn|tres)$/.test(f))) {
    const base = index.cache.get(path) ?? "";
    if (!base.includes(`"${name}"`)) continue;
    const lines = base.split("\n");
    const spots: SceneEdit["spots"] = [];
    for (const c of parseSections(base)) {
      if (c.tag !== "connection" || c.attrs.method !== name) continue;
      const script = scriptAt(index, path, c.attrs.to ?? ".");
      if (!script)
        warnings.push(`${path}:${c.line + 1} connects to ${name} on a node without a known script; not changed`);
      if (!script || !declaring.has(declarer(script) ?? "")) continue;
      spots.push({ line: c.line + 1, column: lines[c.line]!.indexOf(` method="`) + ` method="`.length + 1 });
      lines[c.line] = setAttr(lines[c.line]!, "method", to);
    }
    // A method track names its node by a path the animation alone does not resolve.
    lines.forEach((line, i) => {
      if (new RegExp(`"method": &?"${name}"`).test(line))
        warnings.push(`${path}:${i + 1} calls ${name} from an animation; not changed, so check that track`);
    });
    if (spots.length) edits.push({ path, base, content: lines.join("\n"), spots });
  }
  return { edits, warnings };
}

/** Finds the script that declares method `name` for a script: itself or the nearest one it extends. */
function declarers(index: ProjectIndex, name: string): (script: string) => string | undefined {
  let classes: Map<string, string> | undefined;
  const read = (script: string) => outline(index.cache.get(script) ?? "");
  const baseOf = (script: string, base: string) => {
    const path = /^"([^"]+)"$/.exec(base)?.[1];
    if (path) return index.resolve(path.includes("://") ? path : joinRes(folderOf(script), path));
    classes ??= new Map(scripts(index).map((file) => [read(file).class_name ?? "", file]));
    return classes.get(base);
  };
  return (script) => {
    const seen = new Set<string>();
    for (let at: string | undefined = script; at && !seen.has(at);) {
      seen.add(at);
      const o = read(at);
      if (o.methods.some((m) => new RegExp(`\\b${name}\\(`).test(m.slice(0, m.indexOf("(") + 1)))) return at;
      at = o.extends ? baseOf(at, o.extends) : undefined;
    }
    return undefined;
  };
}

/** The script of the node at `path` in a scene, also when the node or its script is in an instanced scene. */
function scriptAt(index: ProjectIndex, scene: string, path: string, depth = 0): string | undefined {
  if (depth > 20) return undefined;
  const { scriptOf, instanceOf } = sceneMaps(index, parseSections(index.cache.get(scene) ?? ""));
  if (scriptOf.has(path)) return scriptOf.get(path);
  const parts = path === "." ? [] : path.split("/");
  for (let n = parts.length; n >= 0; n--) {
    const instance = instanceOf.get(parts.slice(0, n).join("/") || ".");
    if (instance) return scriptAt(index, instance, parts.slice(n).join("/") || ".", depth + 1);
  }
  return undefined;
}
