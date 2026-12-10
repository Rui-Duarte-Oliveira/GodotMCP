extends RefCounted


## Visible Controls on screen whose text equals `text` (case-insensitive), else contains it.
static func controls_with_text(tree: SceneTree, text: String, all := false) -> Array:
	var needle := text.strip_edges().to_lower()
	var exact: Array = []
	var partial: Array = []
	if needle.is_empty():
		return exact
	var screen := tree.root.get_visible_rect()
	var stack: Array[Node] = [tree.root]
	while not stack.is_empty():
		var n: Node = stack.pop_back()
		for i in range(n.get_child_count() - 1, -1, -1):
			stack.append(n.get_child(i))
		if not n is Control or not (n as Control).is_visible_in_tree():
			continue
		var c: Control = n
		var shown := shown_text(c).strip_edges().to_lower()
		if (
			shown.is_empty()
			or not screen.intersects(
				c.get_global_transform_with_canvas() * Rect2(Vector2.ZERO, c.size)
			)
		):
			continue
		if shown == needle:
			exact.append(c)
		elif shown.contains(needle):
			partial.append(c)
	if all:
		return exact + partial
	return exact if not exact.is_empty() else partial


static func shown_text(c: Control) -> String:
	if c is RichTextLabel:
		return (c as RichTextLabel).get_parsed_text()
	var t: Variant = c.get("text")
	if typeof(t) != TYPE_STRING:
		return ""
	return c.atr(t)
