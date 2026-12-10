@tool
extends RefCounted
## Agent sessions as the developer sees them: a small toolbar indicator while agents work
## ("● Agent working (claude) — Stop") and a toast when an agent finishes.

const McpServer := preload("res://addons/godot_mcp/core/server.gd")

## Requests that only look and must not show the agent as working.
const PASSIVE_METHODS := ["session.state", "ping"]

var server: McpServer
## The last finish message shown, for godot_session status.
var last_toast := ""
var _bar: HBoxContainer
var _label: Label
var _button: Button
var _sessions := {}  # peer_id -> {agent, edits, files: {path: true}}


func setup(plugin: EditorPlugin, mcp_server: McpServer) -> void:
	server = mcp_server
	_bar = HBoxContainer.new()
	_bar.name = "McpIndicator"
	_label = Label.new()
	_button = Button.new()
	_button.flat = true
	_button.pressed.connect(_on_button)
	_bar.add_child(_label)
	_bar.add_child(_button)
	plugin.add_control_to_container(EditorPlugin.CONTAINER_TOOLBAR, _bar)
	# Methods, not lambdas: a lambda keeps this RefCounted alive, and with `server` pointing back
	# the pair would leak at editor exit.
	server.agent_disconnected.connect(_on_agent_disconnected)
	server.request_started.connect(_on_request_started)
	server.notified.connect(_on_notified)
	_refresh()


func teardown(plugin: EditorPlugin) -> void:
	if _bar != null:
		plugin.remove_control_from_container(EditorPlugin.CONTAINER_TOOLBAR, _bar)
		_bar.queue_free()
		_bar = null


func begin(peer_id: int) -> void:
	if _sessions.has(peer_id):
		return
	var agent := "agent"
	for name in server.agents():
		agent = name
	if server._peers.has(peer_id):
		agent = server._peers[peer_id].agent
	_sessions[peer_id] = {"agent": agent, "edits": 0, "files": {}}
	_refresh()


## Counts one undoable edit; `file` is the scene/resource it changed.
func count_edit(file: String) -> void:
	var peer_id: int = server._in_flight.get("peer", -1)
	if not _sessions.has(peer_id):
		begin(peer_id)
	_sessions[peer_id].edits += 1
	if not file.is_empty():
		_sessions[peer_id].files[file] = true


func end(peer_id: int, server_files: Array, reason: String) -> void:
	if not _sessions.has(peer_id):
		return
	var s: Dictionary = _sessions[peer_id]
	_sessions.erase(peer_id)
	for f in server_files:
		s.files[str(f)] = true
	var message := "Agent finished (%s) — %d edits in %d files" % [s.agent, s.edits, s.files.size()]
	if s.edits == 0 and s.files.is_empty():
		message = "Agent finished (%s) — no changes" % s.agent
	if reason == "disconnect":
		message += " (disconnected)"
	_toast(message)
	_refresh()


## What the developer currently sees: indicator text, pause state, last finish toast.
func state(_p: Dictionary = {}) -> Dictionary:
	return {
		"indicator": _label.text if _bar != null and _bar.visible else "",
		"paused": server.paused,
		"agents": _sessions.size(),
		"last_toast": last_toast,
	}


func _on_agent_disconnected(peer_id: int) -> void:
	end(peer_id, [], "disconnect")


func _on_request_started(peer_id: int, method: String) -> void:
	if method not in PASSIVE_METHODS:
		begin(peer_id)


func _on_notified(peer_id: int, method: String, params: Dictionary) -> void:
	match method:
		"session.begin":
			begin(peer_id)
		"session.end":
			end(peer_id, params.get("files", []), str(params.get("reason", "explicit")))


func _on_button() -> void:
	if server.paused:
		server.resume()
	else:
		server.pause()
	_refresh()


func _refresh() -> void:
	if _bar == null:
		return
	var names: PackedStringArray = []
	for s in _sessions.values():
		if not names.has(s.agent):
			names.append(s.agent)
	_bar.visible = not names.is_empty() or server.paused
	if server.paused:
		_label.text = "‖ Agent paused (%s)" % ", ".join(names)
		_label.modulate = Color(1, 0.75, 0.3)
		_button.text = "Resume"
	else:
		_label.text = "● Agent working (%s)" % ", ".join(names)
		_label.modulate = Color(0.45, 0.85, 0.5)
		_button.text = "Stop"


func _toast(message: String) -> void:
	last_toast = message
	EditorInterface.get_editor_toaster().push_toast(message)
