extends RefCounted
## A plain wait in the game: real seconds that ignore time_scale and keep running while paused.

const McpRuntimeCore := preload("res://addons/godot_mcp/runtime/runtime.gd")
const MAX_SECONDS := 100.0

var rt: McpRuntimeCore


func methods() -> Dictionary:
	return {"game.wait_seconds": wait_seconds}


func wait_seconds(p: Dictionary) -> Variant:
	var seconds: float = float(p.get("seconds", 0.0))
	if seconds <= 0.0 or seconds > MAX_SECONDS:
		return rt.err("seconds must be above 0 and at most %d." % int(MAX_SECONDS))
	var start_frame: int = Engine.get_process_frames()
	var start_ms: int = Time.get_ticks_msec()
	await rt.get_tree().create_timer(seconds, true, false, true).timeout
	return {
		"waited": snappedf((Time.get_ticks_msec() - start_ms) / 1000.0, 0.01),
		"frames": Engine.get_process_frames() - start_frame,
	}
