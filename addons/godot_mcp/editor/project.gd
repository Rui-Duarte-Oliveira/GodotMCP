@tool
extends RefCounted
## Project settings, input actions, autoloads and plugins changed through the running editor, so
## its in-memory ProjectSettings stay the truth and it never writes stale values back.

const McpContext := preload("res://addons/godot_mcp/core/context.gd")

var ctx: McpContext


func methods() -> Dictionary:
	return {
		"project.get": get_setting,
		"project.set": set_settings,
		"project.autoload": autoload,
		"project.plugin": plugin_enabled,
		"project.reload": reload,
	}


func get_setting(p: Dictionary) -> Variant:
	var key := str(p.get("key", ""))
	if not ProjectSettings.has_setting(key):
		return {"key": key, "value": null, "set": false}
	var value: Variant = ProjectSettings.get_setting(key)
	var out := {"key": key, "value": ctx.out(value)}
	if (
		ProjectSettings.property_can_revert(key)
		and value == ProjectSettings.property_get_revert(key)
	):
		out["default"] = true
	return out


## settings: [{key, value}] with value as GDScript literal text, or null to erase.
func set_settings(p: Dictionary) -> Variant:
	var changes: Array = p.get("settings", [])
	var parsed: Array = []
	for item: Dictionary in changes:
		var key := str(item.get("key", ""))
		var raw: Variant = item.get("value")
		var value: Variant = null
		if raw != null:
			value = str_to_var(str(raw))
			if value == null and str(raw).strip_edges() != "null":
				return ctx.err("Cannot parse %s for %s; pass a GDScript literal." % [raw, key])
		var old: Variant = (
			ProjectSettings.get_setting(key) if ProjectSettings.has_setting(key) else null
		)
		parsed.append([key, value, old])
	var ur := ctx.begin(str(p.get("what", "project settings")))
	# One call per direction: batch undo runs ops in reverse, and the save must follow the restore.
	ur.add_do_method(self, "_apply", parsed.map(func(c: Array) -> Array: return [c[0], c[1]]))
	ur.add_undo_method(self, "_apply", parsed.map(func(c: Array) -> Array: return [c[0], c[2]]))
	ctx.commit("res://project.godot")
	return {"changed": parsed.map(func(c: Array) -> String: return c[0])}


func autoload(p: Dictionary) -> Variant:
	var name := str(p.get("name", ""))
	var key := "autoload/" + name
	var path := str(p.get("path", ""))
	var old: Variant = (
		ProjectSettings.get_setting(key) if ProjectSettings.has_setting(key) else null
	)
	var ur := ctx.begin("autoload " + name)
	if bool(p.get("remove", false)):
		ur.add_do_method(self, "_autoload", name, "", false)
		ur.add_undo_method(self, "_apply", [[key, old]])
	elif bool(p.get("singleton", true)):
		ur.add_do_method(self, "_autoload", name, path, true)
		if old == null:
			ur.add_undo_method(self, "_autoload", name, "", false)
		else:
			ur.add_undo_method(self, "_apply", [[key, old]])
	else:
		ur.add_do_method(self, "_apply", [[key, path]])
		ur.add_undo_method(self, "_apply", [[key, old]])
	ctx.commit("res://project.godot")
	return {"changed": [key]}


func plugin_enabled(p: Dictionary) -> Variant:
	var path := str(p.get("path", ""))
	var enabled := bool(p.get("enabled", true))
	var ur := ctx.begin(("enable " if enabled else "disable ") + path.get_base_dir().get_file())
	ur.add_do_method(self, "_plugin", path, enabled)
	ur.add_undo_method(self, "_plugin", path, not enabled)
	ctx.commit("res://project.godot")
	if EditorInterface.is_plugin_enabled(path) != enabled:
		return ctx.err(
			(
				"Godot did not %s %s; check the Output panel for plugin errors."
				% ["enable" if enabled else "disable", path]
			)
		)
	return {"changed": ["editor_plugins/enabled"]}


## Applies project.godot from disk to the in-memory ProjectSettings (after a revert), so the editor
## does not save the old values back over the restored file.
func reload(p: Dictionary) -> Variant:
	var cfg := ConfigFile.new()
	if cfg.load("res://project.godot") != OK:
		return ctx.err("Cannot read project.godot.")
	var in_file := {}
	var changed: Array = []
	for section in cfg.get_sections():
		for key in cfg.get_section_keys(section):
			var full: String = key if section.is_empty() else section + "/" + key
			in_file[full] = true
			var value: Variant = cfg.get_value(section, key)
			if full == "editor_plugins/enabled":
				_sync_plugins(value)
			if not ProjectSettings.has_setting(full) or ProjectSettings.get_setting(full) != value:
				ProjectSettings.set_setting(full, value)
				changed.append(full)
	for prop in ProjectSettings.get_property_list():
		var name: String = prop.name
		if in_file.has(name) or not (int(prop.usage) & PROPERTY_USAGE_STORAGE):
			continue
		if not (
			name.begins_with("input/")
			or name.begins_with("autoload/")
			or name.begins_with("editor_plugins/")
		):
			if (
				not ProjectSettings.property_can_revert(name)
				or ProjectSettings.get_setting(name) == ProjectSettings.property_get_revert(name)
			):
				continue
		if name.begins_with("input/ui_") and ProjectSettings.property_can_revert(name):
			continue
		if name == "editor_plugins/enabled":
			_sync_plugins(PackedStringArray())
		var reverted: Variant = (
			ProjectSettings.property_get_revert(name)
			if ProjectSettings.property_can_revert(name)
			else null
		)
		ProjectSettings.set_setting(name, reverted)
		changed.append(name)
	if p.get("save_project", false) and ProjectSettings.save() != OK:
		return ctx.err("Could not save project.godot; check its permissions.")
	return {"changed": changed}


## Sets [[key, value], …] (null erases) and saves project.godot.
func _apply(pairs: Array) -> void:
	for pair: Array in pairs:
		ProjectSettings.set_setting(pair[0], pair[1])
	ProjectSettings.save()


func _autoload(name: String, path: String, add: bool) -> void:
	if add:
		ctx.plugin.add_autoload_singleton(name, path)
	else:
		ctx.plugin.remove_autoload_singleton(name)
	ProjectSettings.save()


func _plugin(path: String, enabled: bool) -> void:
	EditorInterface.set_plugin_enabled(path, enabled)
	ProjectSettings.save()


func _sync_plugins(wanted: Variant) -> void:
	var want: PackedStringArray = wanted if wanted is PackedStringArray else PackedStringArray()
	var have: PackedStringArray = ProjectSettings.get_setting(
		"editor_plugins/enabled", PackedStringArray()
	)
	for path in have:
		if not want.has(path) and not path.contains("/godot_mcp/"):
			EditorInterface.set_plugin_enabled(path, false)
	for path in want:
		if not have.has(path):
			EditorInterface.set_plugin_enabled(path, true)
