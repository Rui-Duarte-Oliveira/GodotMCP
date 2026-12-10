import { fail } from "../errors.ts";

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const FIELD = /^(?:([^/:=]+)\/)?\s*([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([A-Za-z_][A-Za-z0-9_\[\], ]*?)\s*(?:=\s*(.+))?$/;

/** Default literal for common types, so every export has a typed initial value. */
const DEFAULTS: Record<string, string> = {
  int: "0",
  float: "0.0",
  bool: "false",
  String: '""',
  StringName: '&""',
  Vector2: "Vector2.ZERO",
  Vector2i: "Vector2i.ZERO",
  Vector3: "Vector3.ZERO",
  Color: "Color.WHITE",
};

/**
 * Source of a custom Resource class following the GDScript style guide. Fields are
 * "name: Type = default", optionally prefixed with "Group/" for @export_group.
 */
export function resourceScript(className: string, base: string, fields: string[], doc?: string): string {
  if (!IDENT.test(className))
    fail(`Class name "${className}" is not a valid identifier; use PascalCase like WeaponData.`);
  if (!IDENT.test(base)) fail(`Base class "${base}" is not a valid identifier.`);
  const groups = new Map<string, string[]>();
  for (const raw of fields) {
    const m = FIELD.exec(raw.trim());
    if (!m) fail(`Field "${raw}" must look like "name: Type = default" or "Group/name: Type".`);
    const [, group = "", name, type, value] = m;
    const init = value?.trim() ?? (type!.startsWith("Array") ? "[]" : DEFAULTS[type!]);
    const line = `@export var ${name}: ${type!.trim()}${init !== undefined ? ` = ${init}` : ""}`;
    const key = group.trim();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(line);
  }
  const out = [`class_name ${className}`, `extends ${base}`];
  if (doc) out.push(...doc.split("\n").map((l) => `## ${l}`.trimEnd()));
  out.push("");
  const ungrouped = groups.get("") ?? [];
  if (ungrouped.length) out.push(...ungrouped, "");
  for (const [group, lines] of groups) {
    if (!group) continue;
    out.push(`@export_group("${group}")`, ...lines, "");
  }
  return out.join("\n").replace(/\n+$/, "\n");
}
