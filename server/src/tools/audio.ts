import { z } from "zod";
import { busNames, findMissing, findUnused, listPlayers } from "../content/audio.ts";
import { editorSaving } from "../editor/saving.ts";
import { optValues, values } from "./params.ts";
import type { Ctx } from "../context.ts";
import { defineTool } from "./registry.ts";

/** The editor's Audio panel saves the layout on its own too, so no changed-since-read check. */
const layoutFile = (ctx: Ctx) => ({ paths: [busNames(ctx).layout], checkChanged: false });
const bus = z.string().describe("bus name");
const index = z.number().optional().describe("bus position (bus_add) or effect index");

export default defineTool({
  name: "godot_audio",
  toolset: "content",
  summary:
    "Audio buses and effects (live in the editor, saved to the bus layout), AudioStreamPlayers, missing and unused audio.",
  actions: {
    buses: {
      params: {},
      desc: "Bus layout: volume, send, mute/solo/bypass, effects with non-default settings.",
      editor: "audio.buses",
    },
    bus_add: {
      desc: "Add a bus (at index, default last) sending to send (default Master).",
      params: { name: bus, index, send: z.string().optional() },
      edits: true,
      run: async (args, ctx) => editorSaving(ctx, "audio.bus_add", args, layoutFile(ctx)),
    },
    bus_remove: {
      desc: "Remove a bus.",
      params: { name: bus },
      edits: true,
      run: async (args, ctx) => editorSaving(ctx, "audio.bus_remove", args, layoutFile(ctx)),
    },
    bus_set: {
      desc: "Set volume_db, mute, solo, bypass_effects, send or name (rename).",
      params: { name: bus, values },
      example: { name: "Music", values: { volume_db: -12, mute: false, send: "Master" } },
      edits: true,
      run: async (args, ctx) => editorSaving(ctx, "audio.bus_set", args, layoutFile(ctx)),
    },
    effect_add: {
      desc: "Add an AudioEffect (type = class) to a bus, optionally at index, with values.",
      params: { name: bus, type: z.string(), index, values: optValues },
      example: { name: "SFX", type: "AudioEffectCompressor", values: { threshold: -12 } },
      edits: true,
      run: async (args, ctx) => editorSaving(ctx, "audio.effect_add", args, layoutFile(ctx)),
    },
    effect_remove: {
      desc: "Remove the effect at index from a bus.",
      params: { name: bus, index: z.number() },
      edits: true,
      run: async (args, ctx) => editorSaving(ctx, "audio.effect_remove", args, layoutFile(ctx)),
    },
    effect_set: {
      desc: 'Set effect properties; "enabled" turns it on/off.',
      params: { name: bus, index: z.number(), values },
      edits: true,
      run: async (args, ctx) => editorSaving(ctx, "audio.effect_set", args, layoutFile(ctx)),
    },
    players: {
      desc: "AudioStreamPlayer/2D/3D nodes with stream and bus, in a scene or the whole project.",
      params: { scene: z.string().optional(), limit: z.number().optional(), offset: z.number().optional() },
      run: async ({ scene, limit, offset }: { scene?: string; limit?: number; offset?: number }, ctx) => {
        const all = listPlayers(ctx, scene);
        const start = offset ?? 0;
        const page = all.slice(start, start + (limit ?? 100));
        return {
          total: all.length,
          players: page,
          ...(start + page.length < all.length ? { next_offset: start + page.length } : {}),
        };
      },
    },
    missing: {
      desc: "Referenced audio files that do not exist, players on unknown buses, players without a stream.",
      params: {},
      run: async (_args, ctx) => findMissing(ctx),
    },
    unused: {
      desc: "Audio files nothing in the project refers to.",
      params: {},
      run: async (_args, ctx) => ({ unused: findUnused(ctx) }),
    },
  },
});
