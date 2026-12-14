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
	return {"exec.run": run, "exec.sources": sources}


func run(p: Dictionary) -> Variant:
	var bindings := {
		"editor": EditorInterface,
		"scene": EditorInterface.get_edited_scene_root(),
		"tree": ctx.plugin.get_tree(),
	}
	return await Snippet.run(p, bindings, TYPES)


func sources(p: Dictionary) -> Variant:
	return {"sources": Snippet.sources(str(p.code), TYPES)}
