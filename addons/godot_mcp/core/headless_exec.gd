extends SceneTree
## godot_exec {target: "headless"}: one fresh headless Godot of the project runs a snippet (or a
## script file's run()) with real instances of every script, @tool or not, and its autoloads.
## godot --headless --path <project> -s res://addons/godot_mcp/core/headless_exec.gd -- <args>
## The parameters file comes from GODOT_MCP_EXEC, so the user arguments are exactly the agent's.

const McpSnippet := preload("res://addons/godot_mcp/runtime/handlers/exec.gd")

const TYPES := {"tree": "SceneTree", "root": "Window", "args": "PackedStringArray"}

var _saver := UidSaver.new()
var _id := ""


## Only wrap ResourceSaver writes in this process. A file changed during the run could equally
## have been saved by the developer, and the snippet can quit before returning a result.
class UidSaver extends ResourceFormatSaver:
	const McpCommon := preload("res://addons/godot_mcp/editor/content/common.gd")

	var restored := {}
	var lost := {}
	var _saving := false

	func _recognize(_resource: Resource) -> bool:
		return not _saving and OS.get_thread_caller_id() == OS.get_main_thread_id()

	func _recognize_path(_resource: Resource, path: String) -> bool:
		return (
			path.get_extension() in ["tres", "tscn"]
			and ProjectSettings.localize_path(path).begins_with("res://")
			and FileAccess.file_exists(path)
		)

	func _save(resource: Resource, path: String, flags: int) -> Error:
		var uid := McpCommon.file_uid(path)
		# Let Godot's normal saver handle the format and flags.
		_saving = true
		var err := ResourceSaver.save(resource, path, flags)
		_saving = false
		path = ProjectSettings.localize_path(path)
		if err != OK or uid == ResourceUID.INVALID_ID or McpCommon.file_uid(path) == uid:
			return err
		if (
			ResourceSaver.has_method("set_uid")
			and ResourceSaver.call("set_uid", path, uid) == OK
			and McpCommon.file_uid(path) == uid
		):
			restored[path] = true
		else:
			restored.erase(path)
			lost[path] = ResourceUID.id_to_text(uid)
		return err


func _initialize() -> void:
	# Capture errors logged from here on, so the snippet's own are told apart (Godot 4.5+).
	McpSnippet.logger()
	ResourceSaver.add_resource_format_saver(_saver, true)
	_main()


func _finalize() -> void:
	ResourceSaver.remove_resource_format_saver(_saver)
	# tree.quit() ends a snippet before it returns a value, but its saves still count.
	if not _id.is_empty():
		_print_result({})


func _print_result(result: Dictionary) -> void:
	if not _saver.restored.is_empty():
		result.uids_restored = _saver.restored.keys()
	if not _saver.lost.is_empty():
		result.uids_lost = _saver.lost
	print("@@MCP-RESULT " + _id + " " + JSON.stringify(result))
	_id = ""


func _main() -> void:
	# Autoloads enter the tree before the first frame; snippets expect them there.
	await process_frame
	var text := FileAccess.get_file_as_string(OS.get_environment("GODOT_MCP_EXEC"))
	var p: Variant = JSON.parse_string(text) if not text.is_empty() else null
	var result: Variant = {"_error": "GODOT_MCP_EXEC does not name a parameters file."}
	if typeof(p) == TYPE_DICTIONARY:
		_id = str(p.get("id", ""))
		var bindings := {"tree": self, "root": root, "args": OS.get_cmdline_user_args()}
		result = await McpSnippet.run(p, bindings, TYPES)
	# Let a snippet's quit(n) take effect before setting our exit code.
	await process_frame
	var failed := typeof(result) == TYPE_DICTIONARY and (result as Dictionary).has("_error")
	_print_result(result)
	quit(1 if failed else 0)
