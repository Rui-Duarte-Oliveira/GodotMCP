import { z } from "zod";
import { defineTool, type Action, type RawResult } from "./registry.ts";

const scene = z.string().optional().describe("res:// scene (default: current)");
const node = z.string().describe("AnimationPlayer path in the scene");
const animation = z.string().describe('"name" or "library/name"');
const track = z.number().describe("track index (see read)");
const anim = { scene, node, animation };
const trackOpts = {
  interp: z.string().describe("nearest|linear|cubic|linear_angle|cubic_angle").optional(),
  update: z.string().describe("continuous|discrete|capture").optional(),
  loop_wrap: z.boolean().optional(),
  enabled: z.boolean().optional(),
};
const props = {
  length: z.number().optional(),
  loop: z.string().describe("none|linear|pingpong").optional(),
  step: z.number().optional(),
};

function edit(
  desc: string,
  method: string,
  params: Record<string, z.ZodType>,
  example?: Record<string, unknown>,
): Action {
  return { desc, params, editor: `animation.${method}`, edits: true, ...(example ? { example } : {}) };
}

export default defineTool({
  name: "godot_animation",
  toolset: "content",
  summary: "Animations: players, libraries, tracks and keys, retime, copy, seek and screenshot at time t.",
  actions: {
    list: {
      desc: "AnimationPlayers in a scene with libraries and animations (length, loop, tracks).",
      params: { scene },
      editor: "animation.list",
    },
    read: {
      desc: "Tracks and keys ([time, value, transition?]) of an animation, or one track.",
      params: { ...anim, track: track.optional() },
      editor: "animation.read",
    },
    create: edit('Create an animation (and its library if missing); "lib/" creates just a library.', "create", {
      ...anim,
      ...props,
    }),
    add_library: edit(
      "Add an existing AnimationLibrary file to the player; the scene keeps a reference to the file.",
      "add_library",
      {
        scene,
        node,
        name: z.string().describe('library name on the player ("" is the default library)'),
        path: z.string().describe("res:// AnimationLibrary"),
      },
      { node: "Anim", name: "moves", path: "res://anims/moves.tres" },
    ),
    remove: edit("Remove an animation from its library.", "remove", anim),
    set: edit("Set animation length, loop mode or step.", "set", { ...anim, ...props }),
    add_track: edit(
      "Add a track: type value|position_3d|rotation_3d|scale_3d|blend_shape|method|bezier|audio|animation.",
      "add_track",
      { ...anim, type: z.string().optional(), target: z.string().describe('"Node:property" or "Node"'), ...trackOpts },
      { node: "Anim", animation: "idle", type: "value", target: "Body:modulate", update: "discrete" },
    ),
    remove_track: edit("Remove a track.", "remove_track", { ...anim, track }),
    set_track: edit("Change a track's target, interpolation, update mode, loop wrap or enabled.", "set_track", {
      ...anim,
      track,
      target: z.string().optional(),
      ...trackOpts,
    }),
    insert_key: edit(
      "Insert a key. value: literal; method {method, args}; bezier {value, in, out}; audio {stream, start, end}; animation name.",
      "insert_key",
      { ...anim, track, time: z.number(), value: z.unknown(), transition: z.number().optional() },
      { node: "Anim", animation: "idle", track: 0, time: 0.5, value: "Vector2(0, -8)" },
    ),
    remove_key: edit("Remove a key by index or time.", "remove_key", {
      ...anim,
      track,
      key: z.number().optional(),
      time: z.number().optional(),
    }),
    set_key: edit("Change a key's time (move), value or transition.", "set_key", {
      ...anim,
      track,
      key: z.number(),
      time: z.number().optional(),
      value: z.unknown().optional(),
      transition: z.number().optional(),
    }),
    shift: edit("Move keys at or after time (default 0) by offset seconds, in one track or all.", "shift", {
      ...anim,
      offset: z.number(),
      time: z.number().optional(),
      track: track.optional(),
    }),
    scale: edit("Scale key times and length by factor.", "scale", { ...anim, factor: z.number() }),
    copy: edit("Copy an animation to another player (to), optionally renamed (name).", "copy", {
      ...anim,
      to: z.string().optional().describe("destination AnimationPlayer (default: same)"),
      name: z.string().optional(),
    }),
    seek: {
      desc: "Pose the scene at time t in the visible editor and return a screenshot (pose is reverted).",
      params: { ...anim, time: z.number() },
      run: async (args, ctx): Promise<RawResult> => {
        const r = await ctx.editor.call<{ png: string; width: number; height: number }>("animation.seek", args);
        return {
          content: [
            { type: "image", data: r.png, mimeType: "image/png" },
            {
              type: "text",
              text: JSON.stringify({ animation: args.animation, time: args.time, width: r.width, height: r.height }),
            },
          ],
        };
      },
    },
  },
});
