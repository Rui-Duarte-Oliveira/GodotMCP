extends RefCounted
## godot_game reload: hot-reloads changed scripts, shaders and resources into the running game,
## so a code change does not need a restart.

const McpRuntimeCore := preload("res://addons/godot_mcp/runtime/runtime.gd")
const Snippet := preload("res://addons/godot_mcp/runtime/handlers/exec.gd")
const RELOADABLE := [".gd", ".gdshader", ".gdshaderinc", ".tres", ".res", ".tscn", ".scn"]

var rt: McpRuntimeCore
## Files changed after this time are what reload picks up without paths.
var _reloaded_at := 0


func setup() -> void:
	_reloaded_at = int(Time.get_unix_time_from_system())


func methods() -> Dictionary:
	return {"game.reload": reload}


## Hot-reloads changed scripts (keeping their instances' state), shaders and resources into the
## running game: `paths`, or every such project file changed since the game started or the last
## reload.
func reload(p: Dictionary) -> Variant:
	var paths: Array = p.get("paths", [])
	var since := _reloaded_at
	_reloaded_at = int(Time.get_unix_time_from_system())
	if paths.is_empty():
		paths = _changed_since("res://", since)
	var reloaded: Array = []
	var failed: Array = []
	var unused: Array = []
	for raw in paths:
		var path := str(raw)
		if not path.begins_with("res://"):
			path = "res://" + path.trim_prefix("/")
		if not FileAccess.file_exists(path):
			failed.append("%s: no such file" % path)
		elif not ResourceLoader.has_cached(path):
			unused.append(path)
		elif path.ends_with(".gdshader") or path.ends_with(".gdshaderinc"):
			var res := load(path)
			if res is Shader or res is ShaderInclude:
				res.set("code", FileAccess.get_file_as_string(path))
			reloaded.append(path)
		else:
			var problem := _reload_script(path) if path.ends_with(".gd") else _reload_resource(path)
			if problem.is_empty():
				reloaded.append(path)
			else:
				failed.append("%s: %s" % [path, problem])
	var out := {"reloaded": reloaded}
	if not failed.is_empty():
		out.failed = failed
	if not unused.is_empty():
		out.not_loaded = unused.slice(0, 20)
	if reloaded.is_empty() and failed.is_empty() and unused.is_empty():
		out.note = "No scripts, shaders or resources changed since the game started or the last reload."
	return out


## Recompiles a loaded script from disk, keeping the state of its instances. The text is checked on
## a worker thread first: a parse error on the main thread would stop a debugged game.
func _reload_script(path: String) -> String:
	var text := FileAccess.get_file_as_string(path)
	var check := GDScript.new()
	check.source_code = text
	Snippet.as_file(check, path)
	var log := Snippet.logger()
	var start: int = log.call("cursor") if log != null else 0
	if Snippet._reload(check) != OK:
		if log != null:
			for entry: Dictionary in log.call("since", start):
				if entry.kind == "script" or entry.kind == "error":
					return (
						"line %d: %s"
						% [int(entry.line), str(entry.text).trim_prefix("Parse Error: ")]
					)
		return "does not compile"
	var script: GDScript = load(path)
	script.source_code = text
	var error := script.reload(true)
	return "" if error == OK else error_string(error)


## Loads a resource again from disk into the loaded copy, so everything using it sees the new data.
## A failed CACHE_MODE_REPLACE load still returns the loaded copy, so the file is loaded on its own
## first; if that fails, the loaded copy stays as it was.
func _reload_resource(path: String) -> String:
	var log := Snippet.logger()
	var start: int = log.call("cursor") if log != null else 0
	if ResourceLoader.load(path, "", ResourceLoader.CACHE_MODE_IGNORE) == null:
		if log != null:
			for entry: Dictionary in log.call("since", start):
				if entry.kind == "error":
					# Text resources report "<path>:<line> - <message>".
					var text := str(entry.text)
					var at := text.trim_prefix(path + ":").split(" - ", true, 1)
					if text.begins_with(path + ":") and at.size() == 2:
						return "line %s: %s" % [at[0], at[1].trim_prefix("Parse Error: ")]
					return text
		return "does not load; check it with godot_validate"
	ResourceLoader.load(path, "", ResourceLoader.CACHE_MODE_REPLACE)
	return ""


## Project files of reloadable kinds modified at or after `since` (unix seconds).
func _changed_since(dir: String, since: int) -> Array:
	var out: Array = []
	if dir == "res://addons/godot_mcp" or FileAccess.file_exists(dir.path_join(".gdignore")):
		return out
	for sub in DirAccess.get_directories_at(dir):
		if not sub.begins_with("."):
			out.append_array(_changed_since(dir.path_join(sub), since))
	for file in DirAccess.get_files_at(dir):
		var path := dir.path_join(file)
		if (
			RELOADABLE.any(func(ext: String) -> bool: return file.ends_with(ext))
			and FileAccess.get_modified_time(path) >= since
		):
			out.append(path)
	return out
