@tool
extends RefCounted
## Resources: read, create, edit (undoable), save, duplicate, diff.

const McpContext := preload("res://addons/godot_mcp/core/context.gd")
const Common := preload("res://addons/godot_mcp/editor/content/common.gd")

var ctx: McpContext


## A new resource of `type` (built-in class or class_name) with `values` set. Shared with the
## editor-less create (core/headless.gd). Returns it or an error.
static func make(c: Object, type: String, values: Dictionary) -> Variant:
	var made: Variant = Common.new_resource(c, type)
	if c.is_err(made):
		return made
	for key in values:
		var e: Variant = Common.set_now(c, made, str(key), values[key])
		if c.is_err(e):
			return e
	return made


func methods() -> Dictionary:
	return {
		"resource.read": read,
		"resource.create": create,
		"resource.edit": edit,
		"resource.save": save,
		"resource.duplicate": duplicate,
		"resource.diff": diff,
	}


func read(p: Dictionary) -> Variant:
	var t: Variant = Common.target(ctx, p)
	if ctx.is_err(t):
		return t
	var res: Resource = t.res
	var out := {"type": res.get_class()}
	var script: Script = res.get_script()
	if script != null:
		var name := str(script.get_global_name())
		out.script = name if not name.is_empty() else script.resource_path
	out.properties = Common.props(ctx, res, bool(p.get("verbose", false)))
	return out


## Saves a new resource file as one undo step (undo deletes the file), so a failed batch leaves
## no file behind. The server backs the path up first (ctx.check_saves).
func create(p: Dictionary) -> Variant:
	var path := ctx.normalize_path(str(p.path))
	if FileAccess.file_exists(path):
		return ctx.err('%s already exists; change it with action "edit".' % path)
	var made: Variant = make(ctx, str(p.type), p.get("values", {}))
	if ctx.is_err(made):
		return made
	var refused := ctx.check_saves([path])
	if not refused.is_empty():
		return refused
	var e: Variant = Common.save(ctx, made, path)
	if ctx.is_err(e):
		return e
	var ur := ctx.begin("create %s" % path)
	ur.add_do_method(self, "_save_new", made, path)
	ur.add_undo_method(self, "_delete_new", path)
	ctx.commit(path, false)
	return {"created": path, "type": str(p.type)}


func edit(p: Dictionary) -> Variant:
	if p.has("property") and typeof(p.get("values")) == TYPE_DICTIONARY and p.values.has("type"):
		var holder: Variant = _holder(p)
		if ctx.is_err(holder):
			return holder
		var obj: Object = holder[0]
		if Common.has_property(obj, str(p.property)) and obj.get(str(p.property)) == null:
			return _create_in(p, obj, str(holder[1]))
	var t: Variant = Common.target(ctx, p)
	if ctx.is_err(t):
		return t
	var res: Resource = t.res
	var parsed: Variant = Common.parse_values(ctx, res, p.get("values", {}), t.label)
	if ctx.is_err(parsed):
		return parsed
	if parsed.is_empty():
		return ctx.err("Pass values: {property: value} to change.")
	var holder: Object = _context(p, res)
	var ur := ctx.begin("edit %s" % t.label, holder)
	Common.add_props(ur, res, parsed)
	ctx.commit(_file_of(holder if holder is Resource else res))
	var changed: Array = parsed.keys().map(
		func(prop: String) -> String: return "%s:%s" % [t.label, prop]
	)
	return {"changed": changed, "saved": false}


## Saves a resource file; a scene path saves that open scene (with its built-in resources).
func save(p: Dictionary) -> Variant:
	var path := ctx.normalize_path(str(p.path))
	if path.get_extension() in ["tscn", "scn"]:
		if not ctx.open_scene_paths().has(path):
			return ctx.err("%s is not open in the editor; nothing to save." % path)
		if ctx.current_scene_path() != path:
			EditorInterface.open_scene_from_path(path)
		var err: Error = EditorInterface.save_scene()
		if err != OK:
			return ctx.err("Could not save %s (%s)." % [path, error_string(err)])
		return {"saved": path}
	if not ResourceLoader.exists(path):
		return ctx.err("Resource %s does not exist; create it first." % path)
	var res: Resource = load(path)
	var e: Variant = Common.save(ctx, res, path)
	if ctx.is_err(e):
		return e
	return {"saved": path}


func duplicate(p: Dictionary) -> Variant:
	var t: Variant = Common.target(ctx, p)
	if ctx.is_err(t):
		return t
	var to := ctx.normalize_path(str(p.get("to", "")))
	if FileAccess.file_exists(to):
		return ctx.err('%s already exists; pick another "to" path.' % to)
	var copy: Resource = t.res.duplicate(bool(p.get("deep", false)))
	var e: Variant = Common.save(ctx, copy, to)
	if ctx.is_err(e):
		return e
	ctx.session.count_edit(to)
	return {"created": to}


func diff(p: Dictionary) -> Variant:
	var a: Variant = Common.target(ctx, p)
	if ctx.is_err(a):
		return a
	var b: Variant = Common.target(ctx, {"path": p.get("to", "")})
	if ctx.is_err(b):
		return b
	var changes := {}
	_diff(a.res, b.res, "", changes, 0)
	var out := {"same": changes.is_empty()}
	if a.res.get_class() != b.res.get_class():
		out.type = [a.res.get_class(), b.res.get_class()]
		out.same = false
	if not changes.is_empty():
		out.changes = changes
	return out


func _save_new(res: Resource, path: String) -> void:
	Common.save(ctx, res, path)


func _delete_new(path: String) -> void:
	DirAccess.remove_absolute(ProjectSettings.globalize_path(path))
	EditorInterface.get_resource_filesystem().update_file(path)


## [object, label] of the node or resource file that holds `property`, or an error.
func _holder(p: Dictionary) -> Variant:
	if p.has("path"):
		var t: Variant = Common.target(ctx, {"path": p.path})
		return t if ctx.is_err(t) else [t.res, t.label]
	var t := ctx.target(p)
	return t[0] if ctx.is_err(t[0]) else [t[1], ctx.rel(t[0], t[1])]


## Puts a new resource built from `values` ({"type": …, props}) into the empty `property`.
func _create_in(p: Dictionary, obj: Object, label: String) -> Variant:
	var prop := str(p.property)
	var parsed: Dictionary = Common.value_for(ctx, obj, prop, p.values)
	if ctx.is_err(parsed):
		return ctx.err("%s:%s: %s" % [label, prop, parsed._error])
	var made: Resource = parsed.value
	var info := Common.Value.property_info(obj, prop)
	if int(info.hint) == PROPERTY_HINT_RESOURCE_TYPE and not str(info.hint_string).is_empty():
		var fits := Array(str(info.hint_string).split(",")).any(
			func(cls: String) -> bool: return made.is_class(cls.strip_edges())
		)
		if not fits:
			return ctx.err(
				"%s:%s needs a %s, not a %s." % [label, prop, info.hint_string, made.get_class()]
			)
	var holder: Object = EditorInterface.get_edited_scene_root() if obj is Node else obj
	var ur := ctx.begin("create %s in %s:%s" % [made.get_class(), label, prop], holder)
	ur.add_do_property(obj, prop, made)
	ur.add_do_reference(made)
	ur.add_undo_property(obj, prop, null)
	ctx.commit(_file_of(holder if holder is Resource else made))
	return {"changed": ["%s:%s" % [label, prop]], "saved": false}


func _diff(a: Object, b: Object, prefix: String, out: Dictionary, depth: int) -> void:
	var names := {}
	for obj in [a, b]:
		for info in obj.get_property_list():
			if int(info.usage) & PROPERTY_USAGE_STORAGE and not str(info.name) in Common.SKIP_PROPS:
				names[str(info.name)] = true
	for name in names:
		var va: Variant = a.get(name) if Common.has_property(a, name) else null
		var vb: Variant = b.get(name) if Common.has_property(b, name) else null
		if _builtin(va) and _builtin(vb) and va.get_class() == vb.get_class() and depth < 3:
			_diff(va, vb, prefix + name + "/", out, depth + 1)
			continue
		var ta: Variant = Common.summary(va) if _builtin(va) else ctx.out(va)
		var tb: Variant = Common.summary(vb) if _builtin(vb) else ctx.out(vb)
		if ta != tb:
			out[prefix + name] = [ta, tb]


func _builtin(v: Variant) -> bool:
	return v is Resource and (v.resource_path.is_empty() or v.resource_path.contains("::"))


## Undo history: the scene for node-held resources, else the file. A sub-resource (`property`)
## made this session has no path yet, and as its own context it would land in the open scene's
## history.
func _context(p: Dictionary, res: Resource) -> Object:
	if p.has("node") and not p.has("path"):
		return EditorInterface.get_edited_scene_root()
	return load(ctx.normalize_path(str(p.path))) if p.has("property") else res


func _file_of(res: Resource) -> String:
	var path := res.resource_path
	if path.is_empty():
		return ctx.current_scene_path()
	return path.get_slice("::", 0)
