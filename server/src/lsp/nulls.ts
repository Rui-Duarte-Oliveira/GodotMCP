import { readFileSync } from "node:fs";
import { parseAttrs } from "../project/tscn.ts";

/**
 * [sub-resource id or "", property, line] of every `property = null` in the resources of a .tres or
 * .tscn. Loading hides them: Godot replaces such a value with the default. Nodes are read from the
 * loaded scene instead.
 */
export function storedNulls(abs: string): [string, string, number][] {
  if (!/\.(tres|tscn)$/i.test(abs)) return [];
  const text = readFileSync(abs, "utf8");
  if (!/ = null\r?$/m.test(text)) return [];
  const out: [string, string, number][] = [];
  let id: string | undefined;
  let inString = false;
  for (const [i, line] of text.split(/\r?\n/).entries()) {
    if (!inString) {
      const header = /^\[(sub_resource|resource|node)\b(.*)\]\s*$/.exec(line);
      if (header) id = header[1] === "resource" ? "" : header[1] === "node" ? undefined : parseAttrs(header[2]!).id;
      const property = /^([^\s=;[][^=]*?) = null$/.exec(line)?.[1];
      // Godot quotes names with letters outside ASCII.
      if (id !== undefined && property) out.push([id, property.replace(/^"(.*)"$/, "$1"), i + 1]);
    }
    for (const token of line.matchAll(/\\.|"/g)) if (token[0] === '"') inString = !inString;
  }
  return out;
}

/** The end of the headless checker (validate.ts): warns about null for a variable whose type has none. */
export const NULL_CHECKER = `

func _check_nulls(path: String, res: Resource, nulls: Array) -> void:
	for entry: Array in nulls:
		var id: String = entry[0]
		var holder: Resource = res
		var where: String = str(path, ":", int(str(entry[2])), " - ")
		if not id.is_empty():
			holder = ResourceLoader.get_cached_ref(path + "::" + id)
			where += "sub-resource " + id + " "
		if holder != null:
			_warn_null(where, holder.get_script() as Script, str(entry[1]))


func _warn_null(where: String, script: Script, prop: String) -> void:
	if not script is GDScript:
		return
	for info: Dictionary in script.get_script_property_list():
		var type: int = info.type
		var usage: int = info.usage
		if info.name != prop or not usage & PROPERTY_USAGE_STORAGE or type in [TYPE_NIL, TYPE_OBJECT]:
			continue
		# The editor cannot evaluate a default such as PackedStringArray() and saves null for it.
		if script.get_property_default_value(prop) == null or _takes_null(script, prop):
			return
		var owner_name: String = script.get_global_name()
		if owner_name.is_empty():
			owner_name = script.resource_path
		printerr(
			"WARNING: ", where, "stores ", prop, " as null, but ", owner_name, " declares it as ",
			type_string(type), ", so Godot loads the default; set the right value and save"
		)
		return


## "@export var count = 1" lists the type of its default, but the variable takes null.
func _takes_null(script: Script, prop: String) -> bool:
	var untyped: RegEx = RegEx.create_from_string("(?m)^(?:@.*\\\\s)?var\\\\s+%s\\\\s*=" % prop)
	while script != null:
		if untyped.search(script.source_code) != null:
			return true
		script = script.get_base_script()
	return false
`;
