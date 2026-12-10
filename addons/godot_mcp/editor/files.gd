@tool
extends RefCounted
## File-level coordination with the server: which scenes are open/dirty, and picking up files
## the server changed on disk.

const McpContext := preload("res://addons/godot_mcp/core/context.gd")
const Common := preload("res://addons/godot_mcp/editor/content/common.gd")

var ctx: McpContext
## Before Godot 4.7 the editor cannot list unsaved scenes. Like the editor itself, a scene counts as
## unsaved when its undo history's version moved since its last save: {path: version at save}.
var _saved_versions := {}


func setup() -> void:
	ctx.plugin.scene_saved.connect(_on_scene_saved)
	ctx.plugin.scene_closed.connect(_forget_saved)


func teardown() -> void:
	if ctx.plugin.scene_saved.is_connected(_on_scene_saved):
		ctx.plugin.scene_saved.disconnect(_on_scene_saved)
	if ctx.plugin.scene_closed.is_connected(_forget_saved):
		ctx.plugin.scene_closed.disconnect(_forget_saved)


func methods() -> Dictionary:
	return {
		"editor.open_scenes": open_scenes,
		"files.changed": files_changed,
		"files.refresh": refresh,
		"files.backed_up": backed_up,
		"files.settle": settle,
		"files.edited_by_others": edited_by_others,
		"files.stale_uids": stale_uids,
	}


## Which of these open scenes may hold edits the agent did not make; a save writes those too, so
## revert must ask before it discards them. Only the current scene's undo history can be read, so
## any other open scene counts as edited by someone else.
func edited_by_others(p: Dictionary) -> Variant:
	var out: Array = []
	for path: String in p.get("paths", []):
		var history := _history_of(path)
		if history == null:
			out.append(path)
			continue
		for i in history.get_current_action() + 1:
			if not history.get_action_name(i).begins_with("MCP: "):
				out.append(path)
				break
	return out


## Waits until a running filesystem scan has applied what it found. It may write the .uid of a new
## script, which would bring back a .uid the server is about to delete, and until it ends the
## editor ignores update_file().
func settle(_p: Dictionary) -> Variant:
	var fs := EditorInterface.get_resource_filesystem()
	var tree := ctx.plugin.get_tree()
	var deadline := Time.get_ticks_msec() + 30000
	while fs.is_scanning() and Time.get_ticks_msec() < deadline:
		await tree.process_frame
	await tree.process_frame
	return {}


## Runs `method` with `params` once the server has backed up `paths`, which its edits may then
## save (ctx.check_saves).
func backed_up(p: Dictionary) -> Variant:
	var method := str(p.get("method", ""))
	if not ctx.server.methods.has(method):
		return ctx.err(
			(
				"The editor plugin has no method %s; update the addon with `godot-mcp install`."
				% method
			)
		)
	ctx.saves_backed_up = PackedStringArray(p.get("paths", []))
	var result: Variant = await ctx.server.methods[method].call(p.get("params", {}))
	ctx.saves_backed_up = PackedStringArray()
	return result


## [{path, dirty, current}] for every scene tab.
func open_scenes(_p: Dictionary) -> Variant:
	var out: Array = []
	var current := ctx.current_scene_path()
	var unsaved := _unsaved_scenes()
	for path in ctx.open_scene_paths():
		out.append({"path": path, "dirty": unsaved.has(path), "current": path == current})
	return out


## Re-imports/re-reads files changed on disk by the server and reloads open scenes and scripts
## that are not dirty, so the editor never shows stale content or a reload prompt.
func files_changed(p: Dictionary) -> Variant:
	var fs := EditorInterface.get_resource_filesystem()
	# During a scan update_file() skips every file and scan() does nothing, so a file written now
	# would stay unknown (no .uid) until some later scan.
	await settle({})
	var paths: Array = p.get("paths", [])
	var open := ctx.open_scene_paths()
	var dirty := _unsaved_scenes()
	var reloaded: Array = []
	var conflicts: Array = []
	# A snippet may have saved an open scene through the editor itself; reloading that tab would
	# throw away its undo history. Open scenes changed behind the editor's back get its own prompt.
	var from_snippet := bool(p.get("refresh_cache", false))
	for path in paths:
		path = str(path)
		if not path.begins_with("res://"):
			continue
		# The editor keeps a file's uid cached until the file itself is updated; scene saves write
		# that cached uid, not the one in a .uid sidecar written since.
		if path.ends_with(".uid"):
			if FileAccess.file_exists(path.trim_suffix(".uid")):
				fs.update_file(path.trim_suffix(".uid"))
			continue
		if FileAccess.file_exists(path):
			fs.update_file(path)
		if from_snippet and open.has(path):
			if dirty.has(path):
				conflicts.append(path)
		elif open.has(path) and not dirty.has(path) and FileAccess.file_exists(path):
			# Reloading a scene whose file was deleted (a revert removing a scene it created) crashes 4.4.
			# The reload starts a new history; a version saved in the old one means nothing there.
			_forget_saved(path)
			EditorInterface.reload_scene_from_path(path)
			reloaded.append(path)
		elif path.ends_with(".gd") or path.ends_with(".gdshader"):
			reload_from_disk(path)
		elif (
			(from_snippet or path.ends_with(".tres") or path.ends_with(".res"))
			and ResourceLoader.has_cached(path)
			and FileAccess.file_exists(path)
		):
			# Written behind the cache's back (a snippet's ResourceSaver, a server write or reference
			# rewrite): later loads must see the file. update_file() above records the new
			# modification time, so the scan would not reload it.
			ResourceLoader.load(path, "", ResourceLoader.CACHE_MODE_REPLACE)
	# project.godot lives in ProjectSettings; without this the editor would save the old values back.
	if paths.has("res://project.godot") and ctx.server.methods.has("project.reload"):
		ctx.server.methods["project.reload"].call({})
	fs.scan()
	return {"reloaded": reloaded, "conflicts": conflicts}


## Brings every loaded script and shader in line with the disk, like the editor does when its
## window regains focus. `classes` ({name: path} from the files on disk) are registered and
## waited for when the editor's class list lacks them. Returns the paths reloaded.
func refresh(p: Dictionary) -> Variant:
	var fs := EditorInterface.get_resource_filesystem()
	var reloaded: Array = []
	for path: String in Common.project_files():
		if (path.ends_with(".gd") or path.ends_with(".gdshader")) and reload_from_disk(path):
			fs.update_file(path)
			reloaded.append(path)
	var wanted: Dictionary = p.get("classes", {})
	var missing := _missing_classes(wanted)
	if not missing.is_empty():
		for name: String in missing:
			fs.update_file(str(wanted[name]))
		var tree := ctx.plugin.get_tree()
		var deadline := Time.get_ticks_msec() + 2000
		while not _missing_classes(wanted).is_empty() and Time.get_ticks_msec() < deadline:
			await tree.process_frame
		# update_file ignores files in folders the editor has not scanned yet; a scan finds them.
		if not _missing_classes(wanted).is_empty():
			fs.scan()
			deadline = Time.get_ticks_msec() + 15000
			await tree.process_frame
			while (
				(fs.is_scanning() or not _missing_classes(wanted).is_empty())
				and Time.get_ticks_msec() < deadline
			):
				await tree.process_frame
	return {"reloaded": reloaded}


## Files whose .uid sidecar holds another uid than the editor has cached for them (a sidecar fixed
## by hand). The editor reads a sidecar again only when its file's modification time changes, so
## the server touches these before a rescan; until then scene saves write the cached uid.
func stale_uids(_p: Dictionary) -> Variant:
	var out: Array = []
	for path: String in Common.project_files():
		if not FileAccess.file_exists(path + ".uid"):
			continue
		var on_disk := ResourceLoader.get_resource_uid(path)
		if (
			on_disk != ResourceUID.INVALID_ID
			and on_disk != ResourceSaver.get_resource_id_for_path(path)
		):
			out.append(path)
	return out


## Reloads a loaded script or shader whose text differs from the file; scripts with unsaved edits in
## the script editor are left alone (the editor asks the developer about those). True if reloaded.
func reload_from_disk(path: String) -> bool:
	if (
		not ResourceLoader.has_cached(path)
		or not FileAccess.file_exists(path)
		or _unsaved_in_script_editor(path)
	):
		return false
	var res := ResourceLoader.load(path)
	var text := FileAccess.get_file_as_string(path)
	# GDScript keeps its own source cache, so a reload alone would recompile the old text.
	if res is Script and (res as Script).source_code != text:
		(res as Script).source_code = text
		(res as Script).reload(true)
		return true
	if res is Shader and (res as Shader).code != text:
		(res as Shader).code = text
		return true
	return false


## Paths of open scenes with unsaved changes.
func _unsaved_scenes() -> Dictionary:
	var dirty := {}
	if EditorInterface.has_method("get_unsaved_scenes"):
		for path in EditorInterface.call("get_unsaved_scenes"):
			dirty[_real_scene_path(path)] = true
		return dirty
	# Only the current scene's history can be read. One not saved while this plugin ran counts as
	# dirty if it has undo history, so an agent never writes over edits the developer may not have
	# saved.
	var current := EditorInterface.get_edited_scene_root()
	var history := _history_of(current.scene_file_path if current != null else "")
	if history != null:
		var path := current.scene_file_path
		var unsaved: bool = (
			history.get_version() != _saved_versions[path]
			if _saved_versions.has(path)
			else history.has_undo()
		)
		if unsaved:
			dirty[path] = true
	return dirty


## The undo history of `path` if it is the current scene (other tabs' histories cannot be reached).
func _history_of(path: String) -> UndoRedo:
	var root := EditorInterface.get_edited_scene_root()
	if path.is_empty() or root == null or root.scene_file_path != path:
		return null
	var ur: EditorUndoRedoManager = ctx.plugin.get_undo_redo()
	return ur.get_history_undo_redo(ur.get_object_history_id(root))


func _on_scene_saved(path: String) -> void:
	var history := _history_of(path)
	if history != null:
		_saved_versions[path] = history.get_version()
	else:
		_saved_versions.erase(path)


func _forget_saved(path: String) -> void:
	_saved_versions.erase(path)


## Names in `wanted` ({name: path}) that the editor's global class list lacks or maps elsewhere.
func _missing_classes(wanted: Dictionary) -> Array:
	var known := {}
	for info: Dictionary in ProjectSettings.get_global_class_list():
		known[str(info["class"])] = str(info.path)
	return wanted.keys().filter(
		func(name: String) -> bool: return known.get(name, "") != str(wanted[name])
	)


func _unsaved_in_script_editor(path: String) -> bool:
	var scripts := EditorInterface.get_script_editor().get_open_scripts()
	var editors := EditorInterface.get_script_editor().get_open_script_editors()
	for i in mini(scripts.size(), editors.size()):
		if scripts[i] != null and scripts[i].resource_path == path:
			var code := editors[i].get_base_editor() as TextEdit
			return code != null and code.get_version() != code.get_saved_version()
	return false


## The real path for a path an engine list of open scenes gives (see ctx.open_scene_paths).
func _real_scene_path(listed: String) -> String:
	var engine := EditorInterface.get_open_scenes()
	var real := ctx.open_scene_paths()
	var at := engine.find(listed)
	if at < 0 or engine.count(listed) > 1 or engine.size() != real.size():
		return listed
	return real[at]
