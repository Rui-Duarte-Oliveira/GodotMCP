@tool
extends RefCounted
## godot_exec in the editor: runs a GDScript snippet (or a script file's run()) as a @tool script
## with `editor` (EditorInterface), `scene` (edited scene root) and `tree` bound.

const McpContext := preload("res://addons/godot_mcp/core/context.gd")
const Snippet := preload("res://addons/godot_mcp/runtime/handlers/exec.gd")

const TYPES := {"editor": "EditorInterface", "scene": "Node", "tree": "SceneTree"}

var ctx: McpContext


func setup() -> void:
	# Start capturing now so godot_editor errors sees what happened since the editor started.
	Snippet.logger()


func teardown() -> void:
	Snippet.release_logger()


func methods() -> Dictionary:
	return {"exec.run": run}


func run(p: Dictionary) -> Variant:
	var bindings := {
		"editor": EditorInterface,
		"scene": EditorInterface.get_edited_scene_root(),
		"tree": ctx.plugin.get_tree(),
	}
	if p.has("file"):
		return await Snippet.run_file(str(p.file), bindings)
	return await Snippet.run(str(p.get("code", "")), bindings, TYPES)
