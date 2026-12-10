/**
 * Wire values ⇄ GDScript literal text as Godot writes it in project.godot and .cfg files.
 * Wire: JSON null/bool/number/string as is; other Godot values as literal text ("Vector2(1, 2)").
 */

/** Godot string literal: only `\` and `"` are escaped (newlines stay raw, as Godot writes them). */
export function godotString(text: string): string {
  return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function unquoteGodot(literal: string): string {
  const body = literal
    .trim()
    .replace(/^[&^]?"/, "")
    .replace(/"$/, "");
  return body.replace(/\\(.)/g, (_m, c: string) => ({ n: "\n", t: "\t", r: "\r" })[c] ?? c);
}

const LITERAL =
  /^(?:true|false|null|-?\d+(?:\.\d*)?(?:e[-+]?\d+)?|-?inf|nan|[A-Z]\w*\([\s\S]*\)|\[[\s\S]*\]|\{[\s\S]*\}|[&^]?"[\s\S]*")$/;

export function looksLiteral(text: string): boolean {
  return LITERAL.test(text.trim());
}

/**
 * Literal text for a wire value. `current` (the literal already stored) decides ambiguous cases:
 * a string replacing a string is quoted, a whole number replacing a float keeps the ".0".
 */
export function toLiteral(value: unknown, current?: string): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean") return String(value);
  if (typeof value === "number") {
    if (Number.isInteger(value) && current !== undefined && /^-?\d+\.\d*$|e/.test(current.trim())) return `${value}.0`;
    return String(value);
  }
  if (typeof value === "string") {
    const isString = current !== undefined && /^"/.test(current.trim());
    if (isString || !looksLiteral(value)) return godotString(value);
    return value.trim();
  }
  if (Array.isArray(value)) {
    if (current?.trim().startsWith("PackedStringArray(")) {
      return `PackedStringArray(${value.map((v) => godotString(String(v))).join(", ")})`;
    }
    return `[${value.map((v) => toLiteral(v)).join(", ")}]`;
  }
  if (typeof value === "object") {
    const parts = Object.entries(value as Record<string, unknown>).map(
      ([k, v]) => `${godotString(k)}: ${toLiteral(v)}`,
    );
    return `{\n${parts.join(",\n")}\n}`;
  }
  return godotString(String(value));
}

/** Wire value for stored literal text: plain JSON where possible, literal text otherwise. */
export function fromLiteral(literal: string): unknown {
  const text = literal.trim();
  if (text === "true" || text === "false") return text === "true";
  if (text === "null") return null;
  if (/^-?\d+(?:\.\d*)?(?:e[-+]?\d+)?$/.test(text)) return Number(text);
  if (/^&?"/.test(text) && text.endsWith('"') && !/[^\\]"\s*[,:]/.test(text.slice(1, -1))) return unquoteGodot(text);
  return text;
}
