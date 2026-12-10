@tool
extends RefCounted
## godot_editor: editor state, scene tabs, selection, inspector, main screens, script editor,
## undo/redo, filesystem rescan, screenshots and the Output panel.

const McpContext := preload("res://addons/godot_mcp/core/context.gd")
const Common := preload("res://addons/godot_mcp/editor/content/common.gd")

const SCREENS := ["2D", "3D", "Script", "Game", "AssetLib"]
const MAX_VALUE := 200

var ctx: McpContext


## Sends the close request down the tree the way the window's close button does: node by node,
## skipping sub-windows. propagate_notification() would lock every parent while it runs, and the
## editor removes nodes when it quits ("Parent node is busy adding/removing children").
static func _notify_close(n: Node) -> void:
	n.notification(Window.NOTIFICATION_WM_CLOSE_REQUEST)
	for child in n.get_children(true):
		if is_instance_valid(child) and not child is Window:
			_notify_close(child)


func methods() -> Dictionary:
	return {
		"editor.state": state,
		"editor.open": open,
		"editor.close": close,
		"editor.save": save,
		"editor.save_all": save_all,
		"editor.select": select,
		"editor.inspect": inspect,
		"editor.screen": screen,
		"editor.script": open_script,
		"editor.undo": undo,
		"editor.redo": redo,
		"editor.rescan": rescan,
		"editor.quit": quit,
		"editor.cached_files": cached_files,
	}


## Resource and scene files the editor has loaded. A save also writes any of these it considers
## edited, so the server copies them first (editor/saving.ts savingAlong).
func cached_files(_p: Dictionary) -> Variant:
	return Common.project_files().filter(
		func(path: String) -> bool:
			return (
				path.get_extension() in ["tres", "res", "tscn", "scn"]
				and ResourceLoader.has_cached(path)
			)
	)


func state(_p: Dictionary) -> Variant:
	var root := EditorInterface.get_edited_scene_root()
	var selected: Array = []
	for n: Node in EditorInterface.get_selection().get_selected_nodes():
		selected.append(
			(
				ctx.rel(root, n)
				if root != null and (n == root or root.is_ancestor_of(n))
				else str(n.name)
			)
		)
	return {
		"open":
		Array(ctx.open_scene_paths()).filter(
			func(path: String) -> bool: return not path.is_empty()
		),
		"dirty": _dirty().keys(),
		"current": ctx.current_scene_path(),
		"screen": Common.current_screen(),
		"selected": selected,
		"playing":
		EditorInterface.get_playing_scene() if EditorInterface.is_playing_scene() else "",
	}


func open(p: Dictionary) -> Variant:
	var path := ctx.normalize_path(str(p.get("scene", "")))
	if not path.ends_with(".tscn") and not path.ends_with(".scn"):
		return ctx.err('Pass scene: "res://….tscn" to open.')
	var root: Variant = ctx.scene_root(path)
	if ctx.is_err(root):
		return root
	return {"current": path}


func close(p: Dictionary) -> Variant:
	if not EditorInterface.has_method("close_scene"):
		return ctx.err("Closing scenes requires Godot 4.5+; close the tab in the editor instead.")
	var previous := ctx.current_scene_path()
	var root: Variant = ctx.scene_root(str(p.get("scene", "")))
	if ctx.is_err(root):
		return root
	var path: String = root.scene_file_path
	if _dirty().has(path):
		if not bool(p.get("discard", false)):
			return ctx.err("%s has unsaved changes; save it first or pass discard: true." % path)
		EditorInterface.reload_scene_from_path(path)
	var error := await _close_tab(path)
	if error != OK or ctx.open_scene_paths().has(path):
		return ctx.err(
			(
				"The editor did not close %s (%s); check for an open dialog."
				% [path, error_string(error)]
			)
		)
	# Closing another tab leaves the developer on the scene they were looking at.
	if previous != path and ctx.open_scene_paths().has(previous):
		EditorInterface.open_scene_from_path(previous)
	return {"closed": path, "current": ctx.current_scene_path()}


func save(p: Dictionary) -> Variant:
	var root: Variant = ctx.scene_root(str(p.get("scene", "")))
	if ctx.is_err(root):
		return root
	var path: String = root.scene_file_path
	if path.is_empty():
		return ctx.err(
			"The current scene has never been saved; use godot_scene save_as with a path."
		)
	var others: Array = _edited_by_others([path])
	var error := EditorInterface.save_scene()
	if error != OK:
		return ctx.err(
			"Saving %s failed (%s); check the Output panel." % [path, error_string(error)]
		)
	var out := {"saved": [path]}
	if not others.is_empty():
		out.others = others
	if bool(p.get("close", false)):
		out.closed = await _close_opened([path])
	return out


func save_all(p: Dictionary) -> Variant:
	var dirty := _dirty()
	var paths: Array = (
		dirty.keys()
		if EditorInterface.has_method("get_unsaved_scenes")
		else Array(ctx.open_scene_paths())
	)
	var others: Array = _edited_by_others(paths)
	EditorInterface.save_all_scenes()
	var left := await _dirty_after_save()
	if EditorInterface.has_method("get_unsaved_scenes") and not left.is_empty():
		return ctx.err(
			(
				"These scenes are still unsaved: %s; check the Output panel."
				% ", ".join(PackedStringArray(left.keys()))
			)
		)
	var out := {"saved": paths}
	if not others.is_empty():
		out.others = others
	if bool(p.get("close", false)):
		out.closed = await _close_opened(ctx.opened_by_agent.keys())
	return out


func select(p: Dictionary) -> Variant:
	var root: Variant = ctx.scene_root(str(p.get("scene", "")))
	if ctx.is_err(root):
		return root
	var nodes: Array[Node] = []
	var out: Array = []
	for path in p.get("nodes", []):
		var n: Variant = ctx.node(root, str(path))
		if ctx.is_err(n):
			return n
		nodes.append(n)
		out.append(ctx.rel(root, n))
	var selection := EditorInterface.get_selection()
	selection.clear()
	for n in nodes:
		selection.add_node(n)
	return {"selected": out}


func inspect(p: Dictionary) -> Variant:
	var obj: Object = null
	var label := ""
	var res_path := str(p.get("path", ""))
	if not res_path.is_empty():
		res_path = ctx.normalize_path(res_path)
		if not ResourceLoader.exists(res_path):
			return ctx.err("Resource %s does not exist." % res_path)
		obj = load(res_path)
		label = res_path
	else:
		var root: Variant = ctx.scene_root(str(p.get("scene", "")))
		if ctx.is_err(root):
			return root
		var n: Variant = ctx.node(root, str(p.get("node", ".")))
		if ctx.is_err(n):
			return n
		obj = n
		label = ctx.rel(root, n)
	EditorInterface.inspect_object(obj)
	var verbose := bool(p.get("verbose", false))
	var props := {}
	for info in obj.get_property_list():
		var usage: int = info.usage
		if (
			usage & PROPERTY_USAGE_EDITOR == 0
			or (
				usage & (PROPERTY_USAGE_CATEGORY | PROPERTY_USAGE_GROUP | PROPERTY_USAGE_SUBGROUP)
				!= 0
			)
		):
			continue
		var name: String = info.name
		var value: Variant = obj.get(name)
		if not verbose and _is_default(obj, name, value):
			continue
		var wire: Variant = ctx.out(value)
		if not verbose and typeof(wire) == TYPE_STRING and str(wire).length() > MAX_VALUE:
			wire = str(wire).left(MAX_VALUE) + "…"
		props[name] = wire
	return {"inspected": label, "class": obj.get_class(), "props": props}


func screen(p: Dictionary) -> Variant:
	var name := str(p.get("name", ""))
	var wanted := ""
	for s in SCREENS:
		if s.to_lower() == name.to_lower():
			wanted = s
	if wanted.is_empty():
		return ctx.err(
			'Unknown screen "%s"; use one of %s.' % [name, ", ".join(PackedStringArray(SCREENS))]
		)
	EditorInterface.set_main_screen_editor(wanted)
	var now := Common.current_screen()
	if now != wanted:
		return ctx.err(
			"The editor stayed on %s; the %s screen may be disabled in this editor." % [now, wanted]
		)
	return {"screen": now}


func open_script(p: Dictionary) -> Variant:
	var path := ctx.normalize_path(str(p.get("path", "")))
	if not ResourceLoader.exists(path):
		return ctx.err("Script %s does not exist." % path)
	var script := load(path) as Script
	if script == null:
		return ctx.err("%s is not a script." % path)
	var line := int(p.get("line", 1))
	EditorInterface.set_main_screen_editor("Script")
	EditorInterface.edit_script(script, line, int(p.get("column", 0)))
	var editor := EditorInterface.get_script_editor().get_current_editor()
	var code: Control = editor.get_base_editor() if editor != null else null
	if not code is CodeEdit:
		return ctx.err("The script editor did not open %s." % path)
	return {"opened": path, "line": (code as CodeEdit).get_caret_line() + 1}


func undo(_p: Dictionary) -> Variant:
	return _step(true)


func redo(_p: Dictionary) -> Variant:
	return _step(false)


## Scans the filesystem and waits until the scan, the imports it starts and the script-class
## update are done (10 quiet frames), after reloading scripts changed on disk. Imports run after
## the scan reports done, so waiting for the scan alone returned before new assets could load.
func rescan(_p: Dictionary) -> Variant:
	var fs := EditorInterface.get_resource_filesystem()
	var tree := ctx.plugin.get_tree()
	var imported: Array = []
	var on_imported := func(paths: PackedStringArray) -> void: imported.append_array(Array(paths))
	fs.resources_reimported.connect(on_imported)
	var refreshed: Dictionary = await ctx.server.methods["files.refresh"].call({})
	fs.scan()
	var deadline := Time.get_ticks_msec() + 300000
	var quiet := 0
	var seen := -1
	while quiet < 10:
		await tree.process_frame
		if fs.is_scanning() or imported.size() != seen:
			quiet = 0
			seen = imported.size()
		else:
			quiet += 1
		if Time.get_ticks_msec() > deadline:
			fs.resources_reimported.disconnect(on_imported)
			return ctx.err(
				(
					"The filesystem scan and imports did not finish within 300 s; check the editor"
					+ " (godot_status says whether it answers)."
				)
			)
	fs.resources_reimported.disconnect(on_imported)
	var out := {"rescanned": true}
	if not imported.is_empty():
		out.imported = imported.slice(0, 20) if imported.size() <= 20 else imported.size()
	if not refreshed.reloaded.is_empty():
		out.reloaded = refreshed.reloaded
	var failed := _failed_imports(fs.get_filesystem())
	if not failed.is_empty():
		out.failed_imports = failed.slice(0, 20)
	return out


## Quits the editor the way its window's close button does, after the reply has gone out.
## Unsaved scenes are refused unless `save` (save them) or `discard` (reload them from disk).
func quit(p: Dictionary) -> Variant:
	var dirty := _dirty()
	var saved: Array = []
	var others: Array = []
	if not dirty.is_empty():
		if bool(p.get("save", false)):
			others = _edited_by_others(dirty.keys())
			EditorInterface.save_all_scenes()
			saved = dirty.keys()
			var left := await _dirty_after_save()
			if not left.is_empty():
				return ctx.err(
					(
						"Saving failed for %s; check the Output panel."
						% ", ".join(PackedStringArray(left.keys()))
					)
				)
		elif bool(p.get("discard", false)):
			for path: String in dirty:
				EditorInterface.reload_scene_from_path(path)
		else:
			var message := (
				"Unsaved scenes: %s; pass save: true to save them or discard: true to drop their changes."
				% ", ".join(PackedStringArray(dirty.keys()))
			)
			return ctx.err(message)
	_close_soon.call_deferred()
	var out := {"quitting": true, "saved": saved}
	if not others.is_empty():
		out.others = others
	return out


## Closes saved scene tabs the agent opened (Godot 4.5+) and returns to the scene that was current
## before the agent opened them.
func _close_opened(paths: Array) -> Array:
	var closed: Array = []
	if not EditorInterface.has_method("close_scene"):
		return closed
	var back := ""
	# Callers have just saved these scenes; see _dirty_after_save for engines that cannot tell.
	var dirty := await _dirty_after_save()
	for path: String in paths:
		if (
			not ctx.opened_by_agent.has(path)
			or dirty.has(path)
			or not ctx.open_scene_paths().has(path)
		):
			continue
		var previous: String = ctx.opened_by_agent[path]
		ctx.opened_by_agent.erase(path)
		EditorInterface.open_scene_from_path(path)
		if await _close_tab(path) == OK:
			closed.append(path)
			if back.is_empty() and not paths.has(previous):
				back = previous
	if not back.is_empty() and ctx.open_scene_paths().has(back):
		EditorInterface.open_scene_from_path(back)
	return closed


## Closes the tab of `path`, which the caller has just made current. Godot crashes (signal 11) when
## close_scene() runs in the frame that switched tabs, so it waits until the switch is done.
func _close_tab(path: String) -> int:
	var tree := ctx.plugin.get_tree()
	var deadline := Time.get_ticks_msec() + 5000
	while ctx.current_scene_path() != path and Time.get_ticks_msec() < deadline:
		await tree.process_frame
	if ctx.current_scene_path() != path:
		return ERR_BUSY
	for i in 2:
		await tree.process_frame
	var error: int = EditorInterface.call("close_scene")
	await tree.process_frame
	return error


## Undo/redo through the editor's own Edit menu so its history bookkeeping stays right. The name
## comes from whichever history (current scene or global) changed.
func _step(back: bool) -> Variant:
	var item := _menu_item(
		"editor/undo" if back else "editor/redo", "Ctrl+Z" if back else "Ctrl+Shift+Z"
	)
	if item.is_empty():
		return ctx.err(
			(
				"The editor's Edit menu has no %s item; use Ctrl+%s in the editor."
				% ["Undo" if back else "Redo", "Z" if back else "Shift+Z"]
			)
		)
	var ur := ctx.plugin.get_undo_redo()
	var histories: Array[UndoRedo] = [
		ur.get_history_undo_redo(EditorUndoRedoManager.GLOBAL_HISTORY),
	]
	var root := EditorInterface.get_edited_scene_root()
	if root != null:
		histories.push_front(ur.get_history_undo_redo(ur.get_object_history_id(root)))
	var before: Array = []
	var names: Array = []
	for h in histories:
		before.append(h.get_version())
		names.append(h.get_current_action_name())
	var menu: PopupMenu = item.menu
	menu.id_pressed.emit(int(item.id))
	for i in histories.size():
		if histories[i].get_version() != before[i]:
			var name: String = names[i] if back else histories[i].get_current_action_name()
			return {"undone" if back else "redone": name}
	return ctx.err("Nothing to %s in the current scene." % ("undo" if back else "redo"))


## Imported assets whose last import failed (load() returns null for them). Files imported as
## "Skip File" or "Keep File" have no import on purpose, yet Godot marks them invalid too.
func _failed_imports(root: EditorFileSystemDirectory) -> Array:
	var out: Array = []
	var stack: Array[EditorFileSystemDirectory] = [root]
	while not stack.is_empty():
		var dir: EditorFileSystemDirectory = stack.pop_back()
		for i in dir.get_subdir_count():
			stack.append(dir.get_subdir(i))
		for i in dir.get_file_count():
			var path := dir.get_file_path(i)
			if dir.get_file_import_is_valid(i) or not FileAccess.file_exists(path + ".import"):
				continue
			var meta := ConfigFile.new()
			if (
				meta.load(path + ".import") == OK
				and str(meta.get_value("remap", "importer", "")) in ["skip", "keep"]
			):
				continue
			out.append(path)
	return out


func _close_soon() -> void:
	var tree := ctx.plugin.get_tree()
	for i in 3:
		await tree.process_frame
	_notify_close(tree.root)


## Unsaved scenes once a save has settled. Before Godot 4.7 the editor cannot say which scenes are
## unsaved (files.gd guesses from undo history, which a save does not clear), so a save is trusted.
func _dirty_after_save() -> Dictionary:
	if not EditorInterface.has_method("get_unsaved_scenes"):
		return {}
	var left := _dirty()
	for i in 30:
		if left.is_empty():
			break
		await ctx.plugin.get_tree().process_frame
		left = _dirty()
	return left


## The server keeps the result with the session backup of these scenes (see files.gd).
func _edited_by_others(paths: Array) -> Array:
	return ctx.server.methods["files.edited_by_others"].call({"paths": paths})


func _dirty() -> Dictionary:
	var dirty := {}
	for s: Dictionary in ctx.server.methods["editor.open_scenes"].call({}):
		if s.dirty:
			dirty[s.path] = true
	return dirty


## {menu, id} of the editor menu item bound to the editor shortcut `shortcut_name`
## ("editor/undo"). Godot 4.4 cannot look shortcuts up, so it matches the default keys.
func _menu_item(shortcut_name: String, default_keys: String) -> Dictionary:
	var wanted: Shortcut = null
	var settings := EditorInterface.get_editor_settings()
	if settings.has_method("get_shortcut"):
		wanted = settings.call("get_shortcut", shortcut_name)
	for menu: PopupMenu in EditorInterface.get_base_control().find_children(
		"*", "PopupMenu", true, false
	):
		for i in menu.item_count:
			var shortcut := menu.get_item_shortcut(i)
			if shortcut == null:
				continue
			if (
				(wanted != null and shortcut == wanted)
				or (wanted == null and shortcut.get_as_text() == default_keys)
			):
				return {"menu": menu, "id": menu.get_item_id(i)}
	return {}


func _is_default(obj: Object, name: String, value: Variant) -> bool:
	var script: Script = obj.get_script()
	if script != null:
		for info in script.get_script_property_list():
			if info.name == name:
				return script.get_property_default_value(name) == value
	var default: Variant = ClassDB.class_get_property_default_value(obj.get_class(), name)
	return typeof(default) == typeof(value) and default == value
