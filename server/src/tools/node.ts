import { z } from "zod";
import { setMany } from "../scene/many.ts";
import { scene, node as nodePath } from "./params.ts";
import { defineTool, type Action } from "./registry.ts";

const node = nodePath.describe('Node path relative to the scene root ("." is the root)');
const value = z
  .unknown()
  .refine((v) => v !== undefined, "value is required")
  .describe(
    'JSON value or GDScript literal: "Vector2(1, 2)", "Color(1, 0, 0, 1)", enum names (GROW_DIRECTION_BEGIN, Control.PRESET_FULL_RECT), preload("res://x.tres"), a new resource as "StyleBoxFlat.new()" or {"type": "ShaderMaterial", …}. Text properties take plain text or one literal (&"x" is x). Node properties and Array[Node] lists take scene-root paths, or NodePath("…") relative to the node',
  );
const page = {
  limit: z.number().optional(),
  offset: z.number().optional(),
};

/** An editing action forwarded to the editor method `node.<verb>`. */
function edit(verb: string, desc: string, params: Action["params"], example?: Record<string, unknown>): Action {
  return { desc, params: { scene, ...params }, editor: `node.${verb}`, edits: true, ...(example ? { example } : {}) };
}

export default defineTool({
  name: "godot_node",
  toolset: "scene",
  summary:
    "Nodes: structure, properties (one or many nodes), groups, meta, script, owner. Live, undoable. set takes node, property, value; ops batches several.",
  actions: {
    add: edit(
      "add",
      "Add a node of a class or class_name, optionally with a script.",
      {
        type: z.string(),
        parent: z.string().optional().describe("Parent path (default the root)"),
        name: z.string().optional(),
        index: z.number().optional(),
        script: z.string().optional().describe("res:// script to attach"),
      },
      { type: "Button", parent: "UI/HUD", name: "Spin", script: "res://ui/spin_button.gd" },
    ),
    delete: edit("delete", "Delete a node and its children.", { node }),
    duplicate: edit(
      "duplicate",
      "Duplicate a node (next to it, or under parent). Animated properties get their RESET value; copied_live lists those without one.",
      {
        node,
        name: z.string().optional(),
        parent: z.string().optional(),
      },
    ),
    rename: edit("rename", "Rename a node.", { node, name: z.string() }),
    reparent: edit("reparent", "Move a node under another parent (local transform kept).", {
      node,
      parent: z.string(),
      index: z.number().optional(),
    }),
    move: edit("move", "Change a node's position among its siblings.", { node, index: z.number() }),
    get: {
      desc: 'A property value ("position" or "position:x"), or without property: type, script and every non-default stored property.',
      params: { scene, node, property: z.string().optional() },
      editor: "node.get",
    },
    set: edit(
      "set",
      'Set a property using a literal, enum name, resource or node path. Checks the script and inherited exports first. Use "position:x" for a component. An empty changed list means the value already matched.',
      { node, property: z.string(), value },
      {
        node: "Player",
        ops: [
          { property: "position", value: "Vector2(100, 50)" },
          { property: "visible", value: true },
        ],
      },
    ),
    set_many: {
      desc: "For one node with several edits use set with ops. Set property on every node matching type/name/group/path (script path or class_name). scene may be a glob or comma list: open scenes edit live, closed files are rewritten; dry_run (default true then) previews. On Godot 4.4 open binary scenes with a UID first.",
      params: {
        scene: z
          .string()
          .optional()
          .describe("res:// scene (live, one undo step), or res://levels/*.tscn, res://**/*.tscn, a,b"),
        type: z.string().optional().describe("Class or class_name; subclasses match"),
        name: z.string().optional().describe("Node name: substring or glob"),
        group: z.string().optional(),
        path: z.string().optional().describe("Script path substring or class_name"),
        property: z.string(),
        value,
        dry_run: z.boolean().optional(),
      },
      example: {
        scene: "res://levels/*.tscn",
        type: "Label",
        property: "theme_override_font_sizes/font_size",
        value: 32,
      },
      edits: true,
      run: async (args, ctx) => setMany(ctx, args),
    },
    reset: edit("reset", "Reset a property to its default (from the instanced/inherited scene, script or class).", {
      node,
      property: z.string(),
    }),
    props: {
      desc: "Editable properties with type and current value; default shown only when the value differs. name filters property names.",
      params: { scene, node, name: z.string().optional().describe("Property name: substring or glob"), ...page },
      editor: "node.props",
    },
    group: edit("group", "Add the node to group name (saved with the scene); value: false removes it.", {
      node,
      name: z.string(),
      value: z.boolean().optional(),
    }),
    meta: edit("meta", "Set metadata name to value; value: null removes it.", {
      node,
      name: z.string(),
      value: value.optional(),
    }),
    script: edit(
      "script",
      "Attach the script at path (stored values the new script declares the same way are kept); value: null detaches it.",
      {
        node,
        path: z.string().optional(),
        value: z.null().optional(),
      },
    ),
    owner: edit(
      "owner",
      "Set the node's owner (value: ancestor path, default the root; null = not saved with the scene).",
      {
        node,
        value: z.string().nullable().optional(),
      },
    ),
    editable: edit("editable", "Turn editable children of an instanced scene on or off.", {
      node,
      value: z.boolean().optional(),
    }),
    unique: edit("unique", "Turn the %unique name on or off.", { node, value: z.boolean().optional() }),
  },
});
