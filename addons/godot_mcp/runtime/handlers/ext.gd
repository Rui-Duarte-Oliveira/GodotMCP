extends RefCounted
## Project commands: functions in res://mcp/commands.gd, called inside the running game.
## The script is instantiated per call; a Node script is added under the runtime node so that
## get_tree() and absolute node paths work, then freed.

const McpRuntimeCore := preload("res://addons/godot_mcp/runtime/runtime.gd")
const Value := preload("res://addons/godot_mcp/core/value.gd")
const COMMANDS := "res://mcp/commands.gd"

var rt: McpRuntimeCore


func methods() -> Dictionary:
	return {"ext.call": call_command}


## Loads the script fresh (so edits apply without restarting the game) and calls `name`.
func call_command(p: Dictionary) -> Variant:
	var name := str(p.get("name", ""))
	var raw_args: Variant = p.get("args", [])
	if not ResourceLoader.exists(COMMANDS):
		return {"_error": "%s does not exist; create it with functions to call." % COMMANDS}
	var script: Script = ResourceLoader.load(COMMANDS, "", ResourceLoader.CACHE_MODE_IGNORE)
	if script == null or not script.can_instantiate():
		return {"_error": "%s failed to load; check it with godot_validate." % COMMANDS}
	var args: Array = []
	if typeof(raw_args) != TYPE_ARRAY:
		return {"_error": "args must be an array of values."}
	for item in raw_args:
		var parsed := Value.from_json(item)
		if parsed.has("_error"):
			return parsed
		args.append(parsed.value)
	var instance: Object = script.new()
	if not instance.has_method(name) or name.begins_with("_"):
		_free(instance)
		return {
			"_error":
			'%s has no command "%s"; godot_ext {action: "list"} shows them.' % [COMMANDS, name],
		}
	if instance is Node:
		rt.add_child(instance)
	var result: Variant = await instance.callv(name, args)
	_free(instance)
	return {"result": Value.to_json(result)}


func _free(instance: Object) -> void:
	if instance is Node:
		(instance as Node).queue_free()
	elif not instance is RefCounted:
		instance.free()
