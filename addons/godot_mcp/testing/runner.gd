extends SceneTree
## Built-in test runner for projects without GUT or GdUnit4:
##   godot --headless --path <project> -s res://addons/godot_mcp/testing/runner.gd --
##       [--file=res://tests/test_x.gd] [--test=test_name] [--skip=id,path,…]
## Runs every test_* method of res://tests/**/test_*.gd. Each test gets a fresh instance; Node
## tests are added to the tree first. Marker lines on stdout tell the server which test was running
## when Godot logged an error (a failed assert, a runtime error or a failed check from
## test_case.gd).

const MARK := "MCP_TEST"
const ROOT := "res://tests"


func _initialize() -> void:
	_run.call_deferred()


func _run() -> void:
	var args := _args()
	var files: Array[String] = []
	var path_filter := str(args.get("file", ROOT))
	if not args.has("file") or DirAccess.dir_exists_absolute(path_filter):
		_collect(path_filter, files)
	else:
		files.append(path_filter)
	var only := str(args.get("test", ""))
	var skip := str(args.get("skip", "")).split(",", false)
	for path in files:
		if skip.has(path):
			continue
		# Errors logged between LOAD and LOADFAIL say why the script did not load.
		print("%s LOAD %s" % [MARK, path])
		var script: Script = load(path) if ResourceLoader.exists(path) else null
		if script == null or not script.can_instantiate():
			print("%s LOADFAIL %s" % [MARK, path])
			continue
		var seen := {}
		for method: Dictionary in script.get_script_method_list():
			var test_name := str(method.name)
			if not test_name.begins_with("test_") or seen.has(test_name):
				continue
			seen[test_name] = true
			var id := "%s::%s" % [path, test_name]
			if (not only.is_empty() and test_name != only) or skip.has(id):
				continue
			await _run_test(script, test_name, id)
	print("%s DONE" % MARK)
	quit()


func _run_test(script: Script, test_name: String, id: String) -> void:
	print("%s BEGIN %s" % [MARK, id])
	var started := Time.get_ticks_usec()
	var instance: Object = script.new()
	var node := instance as Node
	if node != null:
		root.add_child(node)
	if instance.has_method("before_each"):
		await instance.call("before_each")
	await instance.call(test_name)
	if instance.has_method("after_each"):
		await instance.call("after_each")
	if node != null:
		node.queue_free()
		await process_frame
	print("%s END %s %d" % [MARK, id, (Time.get_ticks_usec() - started) / 1000])


func _collect(dir: String, out: Array[String]) -> void:
	for sub in DirAccess.get_directories_at(dir):
		_collect(dir.path_join(sub), out)
	for file in DirAccess.get_files_at(dir):
		file = file.trim_suffix(".remap")
		if file.begins_with("test_") and file.ends_with(".gd"):
			out.append(dir.path_join(file))


func _args() -> Dictionary:
	var out := {}
	for arg in OS.get_cmdline_user_args():
		if arg.begins_with("--") and arg.contains("="):
			out[arg.substr(2, arg.find("=") - 2)] = arg.substr(arg.find("=") + 1)
	return out
