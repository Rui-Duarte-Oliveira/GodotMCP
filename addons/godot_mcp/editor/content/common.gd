@tool
extends RefCounted
## Helpers shared by the content modules (resource, animation, animtree, sprites, theme, tilemap).
## Static functions; the modules pass their `ctx`.

const Value := preload("res://addons/godot_mcp/core/value.gd")
const SKIP_PROPS := ["resource_path", "resource_scene_unique_id", "script"]
const SCREEN_CLASSES := {
	"CanvasItemEditor": "2D",
	"Node3DEditor": "3D",
	"ScriptEditor": "Script",
	"GameView": "Game",
	"EditorAssetLibrary": "AssetLib",
}


## Resource addressed by `path` (a res:// file), or by `node` (+ `scene`) and `property` on that
## node. With both `path` and `property`, descends into that sub-resource of the file.
static func target(ctx: Object, p: Dictionary) -> Variant:
	var obj: Object = null
	var label := ""
	var path := str(p.get("path", ""))
	if not path.is_empty():
		path = ctx.normalize_path(path)
		if not ResourceLoader.exists(path):
			return ctx.err("Resource %s does not exist; create it first." % path)
		obj = load(path)
		if obj == null:
			return ctx.err("Resource %s failed to load; check it with godot_validate." % path)
		label = path
	elif p.has("node"):
		var t: Array = ctx.target(p)
		if ctx.is_err(t[0]):
			return t[0]
		obj = t[1]
		label = ctx.rel(t[0], t[1])
	else:
		return ctx.err(
			'Pass path: "res://….tres", or node (and property) for a resource on a scene node.'
		)
	# A script that cannot reload blocks edits (see parse_values), not reading what the editor has.
	var prop := str(p.get("property", ""))
	var checked: Dictionary = ctx.check_script(obj, prop)
	if not prop.is_empty():
		if not has_property(obj, prop):
			if ctx.is_err(checked):
				return checked
			return ctx.err('%s has no property "%s"%s.' % [label, prop, did_you_mean(obj, prop)])
		var sub: Variant = obj.get(prop)
		if not sub is Resource:
			return ctx.err("%s:%s holds no resource; set one first." % [label, prop])
		obj = sub
		ctx.check_script(obj)
		label = "%s:%s" % [label, prop]
	if not obj is Resource:
		var message := (
			"%s is a node, not a resource; pass property: the node property that holds the resource."
			% label
		)
		return ctx.err(message)
	return {"res": obj, "label": label}


static func has_property(obj: Object, prop: String) -> bool:
	return not Value.property_info(obj, prop).is_empty()


static func did_you_mean(obj: Object, prop: String) -> String:
	var best := ""
	var best_score := 0.4
	for info in obj.get_property_list():
		if (
			not int(info.usage) & PROPERTY_USAGE_EDITOR
			and not int(info.usage) & PROPERTY_USAGE_STORAGE
		):
			continue
		var score := prop.similarity(str(info.name))
		if score > best_score:
			best_score = score
			best = str(info.name)
	return "" if best.is_empty() else '; did you mean "%s"' % best


## New instance of a built-in Resource class or a script class (class_name). Returns it or an error.
static func new_resource(ctx: Object, type: String) -> Variant:
	for info in ProjectSettings.get_global_class_list():
		if str(info["class"]) == type:
			var script: Script = load(str(info.path))
			if (
				script == null
				or not ClassDB.is_parent_class(script.get_instance_base_type(), "Resource")
			):
				return ctx.err(
					(
						"Script class %s is not a Resource class or has errors; check %s."
						% [type, info.path]
					)
				)
			# Non-tool scripts cannot run in the editor; a placeholder instance keeps the exports.
			var inst: Object = ClassDB.instantiate(script.get_instance_base_type())
			inst.set_script(script)
			return inst
	if not ClassDB.class_exists(type):
		var message := (
			'Unknown resource class "%s"; use a built-in class like StyleBoxFlat or a class_name.'
			% type
		)
		return ctx.err(message)
	if not ClassDB.is_parent_class(type, "Resource"):
		return ctx.err("%s is not a Resource class." % type)
	if not ClassDB.can_instantiate(type):
		return ctx.err("%s is abstract; pick a concrete subclass." % type)
	return ClassDB.instantiate(type)


## Parses a wire value for `prop` of `obj`. An object {"type": "StyleBoxFlat", …props}, or
## "StyleBoxFlat.new()", makes a new built-in resource, also in a typed array or dictionary of
## resources. Returns {"value": v} or an error.
static func value_for(ctx: Object, obj: Object, prop: String, raw: Variant) -> Dictionary:
	var info: Dictionary = Value.property_info(obj, prop)
	if info.get("type", TYPE_OBJECT) == TYPE_OBJECT:
		var spec: Variant = _spec(raw)
		if spec != null:
			var made: Variant = build(ctx, spec)
			if ctx.is_err(made):
				return made
			return {"value": made}
	var current: Variant = obj.get(prop)
	if (
		typeof(raw) == typeof(current)
		and (
			(current is Array and current.get_typed_builtin() == TYPE_OBJECT)
			or (current is Dictionary and current.get_typed_value_builtin() == TYPE_OBJECT)
		)
	):
		raw = _with_new_resources(ctx, raw)
		if ctx.is_err(raw):
			return raw
	return ctx.parse_for(obj, prop, raw)


## {"type": X, …} for "X.new()" or a dictionary with "type"; null for any other value.
static func _spec(raw: Variant) -> Variant:
	if typeof(raw) == TYPE_DICTIONARY and raw.has("type"):
		return raw
	if typeof(raw) == TYPE_STRING:
		var regex := RegEx.create_from_string("^\\s*([A-Za-z_][A-Za-z0-9_]*)\\.new\\(\\s*\\)\\s*$")
		var m := regex.search(raw)
		if m != null:
			return {"type": m.get_string(1)}
	return null


## Copy of an array or dictionary with a new resource for each "X.new()" and {"type": X, …} in it,
## or an error.
static func _with_new_resources(ctx: Object, raw: Variant) -> Variant:
	var items: Variant = raw.duplicate()
	for key: Variant in (raw if raw is Dictionary else range(raw.size())):
		var spec: Variant = _spec(raw[key])
		if spec == null:
			continue
		items[key] = build(ctx, spec)
		if ctx.is_err(items[key]):
			return ctx.err("Element %s: %s" % [key, items[key]._error])
	return items


## Resource from {"type": "…", prop: value, …}.
static func build(ctx: Object, spec: Dictionary) -> Variant:
	var made: Variant = new_resource(ctx, str(spec.type))
	if ctx.is_err(made):
		return made
	for key in spec:
		if key == "type":
			continue
		var err: Variant = set_now(ctx, made, str(key), spec[key])
		if ctx.is_err(err):
			return err
	return made


## A non-tool script's editor placeholder can silently discard a valid export. Probe it before
## opening an undo action. Never run a real setter twice or reject its normalization.
static func check_export(ctx: Object, obj: Object, prop: String, value: Variant) -> Dictionary:
	var script: Script = obj.get_script()
	if script == null or script.is_tool() or not Engine.is_editor_hint():
		return {}
	if not script.get_script_property_list().any(
		func(info: Dictionary) -> bool: return info.name == prop
	):
		return {}
	var old: Variant = obj.get(prop)
	obj.set(prop, value)
	var actual: Variant = obj.get(prop)
	obj.set(prop, old)
	if typeof(actual) != typeof(value) or actual != value:
		return ctx.err(
			"Godot dropped %s on %s; declare the typed export without an initializer and retry."
			% [prop, script.resource_path]
		)
	return {}


## Sets a property immediately (on objects not yet in the editor). Returns null or an error.
static func set_now(ctx: Object, obj: Object, prop: String, raw: Variant) -> Variant:
	var checked: Dictionary = ctx.check_script(obj)
	if ctx.is_err(checked):
		return checked
	if not has_property(obj, prop):
		return ctx.err(
			'%s has no property "%s"%s.' % [obj.get_class(), prop, did_you_mean(obj, prop)]
		)
	var parsed := value_for(ctx, obj, prop, raw)
	if ctx.is_err(parsed):
		return parsed
	var rejected := check_export(ctx, obj, prop, parsed.value)
	if not rejected.is_empty():
		return rejected
	obj.set(prop, parsed.value)
	return null


## Parses every value of `values` for `obj`. Returns {prop: value} or an error.
static func parse_values(ctx: Object, obj: Object, values: Dictionary, label: String) -> Variant:
	var checked: Dictionary = ctx.check_script(obj)
	if ctx.is_err(checked):
		return checked
	var out := {}
	for key in values:
		var prop := str(key)
		if not has_property(obj, prop):
			return ctx.err('%s has no property "%s"%s.' % [label, prop, did_you_mean(obj, prop)])
		var parsed := value_for(ctx, obj, prop, values[key])
		if ctx.is_err(parsed):
			return ctx.err("%s:%s: %s" % [label, prop, parsed._error])
		var rejected := check_export(ctx, obj, prop, parsed.value)
		if not rejected.is_empty():
			return rejected
		out[prop] = parsed.value
	return out


## Adds do/undo property pairs for parsed values to the open undo action.
static func add_props(ur: EditorUndoRedoManager, obj: Object, parsed: Dictionary) -> void:
	for prop in parsed:
		ur.add_do_property(obj, prop, parsed[prop])
		ur.add_undo_property(obj, prop, obj.get(prop))


## Stored properties that differ from the class default, as wire values.
static func props(ctx: Object, res: Object, verbose: bool = false) -> Dictionary:
	var out := {}
	var script: Script = res.get_script()
	for info in res.get_property_list():
		var usage := int(info.usage)
		if not usage & PROPERTY_USAGE_STORAGE:
			continue
		var name := str(info.name)
		if name in SKIP_PROPS:
			continue
		var value: Variant = res.get(name)
		if not verbose and is_default(res, script, name, value):
			continue
		if (
			value is Resource
			and (value.resource_path.is_empty() or value.resource_path.contains("::"))
		):
			out[name] = summary(value)
		else:
			out[name] = ctx.out(value)
	return out


## One-line summary of a built-in sub-resource: "<StyleBoxFlat: bg_color, corner_radius_top_left>".
static func summary(res: Resource) -> String:
	var changed: PackedStringArray = []
	var script: Script = res.get_script()
	for info in res.get_property_list():
		var name := str(info.name)
		if (
			int(info.usage) & PROPERTY_USAGE_STORAGE
			and not name in SKIP_PROPS
			and not is_default(res, script, name, res.get(name))
		):
			changed.append(name)
	if changed.size() > 6:
		changed = changed.slice(0, 6)
		changed.append("…")
	return (
		"<%s%s>" % [res.get_class(), (": " + ", ".join(changed)) if not changed.is_empty() else ""]
	)


static func is_default(obj: Object, script: Script, name: String, value: Variant) -> bool:
	var def: Variant = null
	if obj.property_can_revert(name):
		def = obj.property_get_revert(name)
	elif script != null and script.get_property_default_value(name) != null:
		def = script.get_property_default_value(name)
	else:
		def = ClassDB.class_get_property_default_value(obj.get_class(), name)
	if typeof(def) != typeof(value):
		return typeof(value) == TYPE_NIL
	return def == value


## Saves `res` to `path` and tells the editor filesystem. `uid`, when valid, is the uid the file
## must keep: a save outside the editor drops it. Returns null or an error.
static func save(
	ctx: Object, res: Resource, path: String, uid: int = ResourceUID.INVALID_ID
) -> Variant:
	path = ctx.normalize_path(path)
	if not path.get_extension() in ["tres", "res"]:
		return ctx.err("Save resources as .tres or .res, not %s." % path.get_file())
	DirAccess.make_dir_recursive_absolute(path.get_base_dir())
	var err := ResourceSaver.save(res, path)
	if err != OK:
		return ctx.err("Could not save %s (%s)." % [path, error_string(err)])
	if uid != ResourceUID.INVALID_ID and file_uid(path) != uid:
		if not ResourceSaver.has_method("set_uid"):
			return ctx.err("%s lost its uid when rewritten; keeping it needs Godot 4.6+." % path)
		err = ResourceSaver.call("set_uid", path, uid)
		if err != OK:
			return ctx.err("Could not keep the uid of %s (%s)." % [path, error_string(err)])
	if res.resource_path != path:
		res.take_over_path(path)
	# Without an editor (core/headless.gd) there is no filesystem dock to tell.
	if Engine.is_editor_hint():
		EditorInterface.get_resource_filesystem().update_file(path)
	return null


## The uid a resource file declares, read from its header: outside the editor ResourceLoader
## knows only uids an import scan registered.
static func file_uid(path: String) -> int:
	var f: FileAccess = (
		FileAccess.open(path, FileAccess.READ) if path.get_extension() in ["tres", "tscn"] else null
	)
	if f == null:
		return ResourceLoader.get_resource_uid(path)
	var m := RegEx.create_from_string('\\buid="(uid://[^"]+)"').search(f.get_line())
	return ResourceUID.text_to_id(m.get_string(1)) if m != null else ResourceUID.INVALID_ID


## Index of `raw` in `names` (accepts the number too). Returns -1 when unknown.
static func enum_value(names: Array, raw: Variant) -> int:
	if typeof(raw) == TYPE_INT or typeof(raw) == TYPE_FLOAT:
		return int(raw) if int(raw) >= 0 and int(raw) < names.size() else -1
	return names.find(str(raw).to_lower())


## res:// paths of every file the editor's filesystem knows.
static func project_files() -> Array:
	var out: Array = []
	var stack: Array[EditorFileSystemDirectory] = [
		EditorInterface.get_resource_filesystem().get_filesystem(),
	]
	while not stack.is_empty():
		var dir: EditorFileSystemDirectory = stack.pop_back()
		for i in dir.get_subdir_count():
			stack.append(dir.get_subdir(i))
		for i in dir.get_file_count():
			out.append(dir.get_file_path(i))
	return out


static func current_screen() -> String:
	# In 4.8 the legacy main screen container is empty. Detached docks can be visible too.
	if EditorInterface.has_method("get_dock_by_name"):
		for label in SCREEN_CLASSES.values():
			var dock: Control = EditorInterface.call("get_dock_by_name", label)
			if dock != null and dock.visible and dock.get_parent().is_class("EditorMainScreen"):
				return label
		return ""
	for child in EditorInterface.get_editor_main_screen().get_children():
		if child is Control and (child as Control).visible:
			# Godot 4.7 wraps some screens (Script, Game) in a WindowWrapper.
			var candidates: Array[Node] = [child]
			candidates.append_array(child.get_children())
			for n in candidates:
				for cls in SCREEN_CLASSES:
					if n.is_class(cls):
						return SCREEN_CLASSES[cls]
			return str(child.name)
	return ""
