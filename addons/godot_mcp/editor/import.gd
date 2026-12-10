@tool
extends RefCounted
## Reimport barrier: reimports files and waits until the editor filesystem is idle again.

const McpContext := preload("res://addons/godot_mcp/core/context.gd")

var ctx: McpContext


func methods() -> Dictionary:
	return {"import.reimport": reimport}


func reimport(p: Dictionary) -> Variant:
	var fs := EditorInterface.get_resource_filesystem()
	var paths := PackedStringArray()
	for path in p.get("paths", []):
		var res := ctx.normalize_path(str(path))
		if not FileAccess.file_exists(res + ".import"):
			return ctx.err("%s has no .import file." % res)
		paths.append(res)
	await _idle(fs)
	fs.reimport_files(paths)
	await _idle(fs)
	return {"reimported": Array(paths)}


func _idle(fs: EditorFileSystem) -> void:
	var tree := ctx.plugin.get_tree()
	await tree.process_frame
	while fs.is_scanning() or (fs.has_method("is_importing") and fs.call("is_importing")):
		await tree.process_frame
