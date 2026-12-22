import { existsSync, readFileSync } from "node:fs";
import type { Ctx } from "../context.ts";
import { getCfg, unquote } from "../project/cfg.ts";
import { ProjectIndex } from "../project/refs.ts";
import { ext, walk } from "../project/scan.ts";
import { extResources, nodePath, parseSections, resourceId } from "../project/tscn.ts";

const PLAYERS = new Set(["AudioStreamPlayer", "AudioStreamPlayer2D", "AudioStreamPlayer3D"]);
const AUDIO_EXTS = new Set(["wav", "ogg", "mp3"]);
const REF_EXTS = new Set(["tscn", "tres", "gd", "cs", "godot", "cfg", "json"]);

export interface Player {
  scene: string;
  node: string;
  class: string;
  stream?: string;
  bus: string;
  autoplay?: boolean;
}

/** AudioStreamPlayer(2D/3D) nodes in one scene or every scene, read from the scene files. */
export function listPlayers(ctx: Ctx, scene?: string): Player[] {
  const scenes = scene
    ? [ctx.project.normalize(scene)]
    : walk(ctx.project).filter((p) => ext(p) === "tscn" && !p.startsWith("res://addons/godot_mcp/"));
  const out: Player[] = [];
  for (const path of scenes) {
    const text = readFileSync(ctx.project.abs(path), "utf8");
    const sections = parseSections(text);
    const exts = extResources(sections);
    const subs = new Map(sections.filter((s) => s.tag === "sub_resource").map((s) => [s.attrs.id, s.attrs.type]));
    for (const s of sections) {
      if (s.tag !== "node" || !PLAYERS.has(s.attrs.type ?? "")) continue;
      const prop = (key: string) => s.props.find((p) => p.key === key)?.value;
      const streamValue = prop("stream");
      let stream: string | undefined;
      const extId = resourceId(streamValue);
      const subId = resourceId(streamValue, "SubResource");
      if (extId) stream = exts.get(extId)?.path ?? exts.get(extId)?.uid;
      else if (subId) stream = `<built-in ${subs.get(subId) ?? "AudioStream"}>`;
      const bus = unquote(prop("bus")?.replace(/^&/, "")) ?? "Master";
      out.push({
        scene: path,
        node: nodePath(s),
        class: s.attrs.type!,
        ...(stream ? { stream } : {}),
        bus,
        ...(prop("autoplay") === "true" ? { autoplay: true } : {}),
      });
    }
  }
  return out;
}

/** Bus names in the project's bus layout file (Master always exists). */
export function busNames(ctx: Ctx): { layout: string; names: string[] } {
  let layout =
    unquote(getCfg(ctx.project.projectGodotText(), "audio", "buses/default_bus_layout")) ??
    "res://default_bus_layout.tres";
  if (layout.startsWith("uid://")) layout = new ProjectIndex(ctx.project).resolve(layout) ?? layout;
  const names = ["Master"];
  const abs = ctx.project.abs(layout);
  if (existsSync(abs)) {
    for (const m of readFileSync(abs, "utf8").matchAll(/^bus\/\d+\/name = &?"((?:[^"\\]|\\.)*)"/gm)) {
      if (!names.includes(m[1]!)) names.push(m[1]!);
    }
  }
  return { layout, names };
}

interface Index {
  audio: string[];
  /** uid:// of each audio file, from its .import sidecar. */
  uids: Map<string, string>;
  /** Text of every file that can reference audio. */
  texts: Map<string, string>;
}

function index(ctx: Ctx): Index {
  const files = walk(ctx.project).filter((p) => !p.startsWith("res://addons/godot_mcp/"));
  const audio = files.filter((p) => AUDIO_EXTS.has(ext(p)));
  const uids = new Map<string, string>();
  for (const a of audio) {
    const imp = ctx.project.abs(`${a}.import`);
    const uid = existsSync(imp) ? /^uid="(uid:\/\/[^"]+)"/m.exec(readFileSync(imp, "utf8"))?.[1] : undefined;
    if (uid) uids.set(a, uid);
  }
  const texts = new Map<string, string>();
  for (const f of files) if (REF_EXTS.has(ext(f))) texts.set(f, readFileSync(ctx.project.abs(f), "utf8"));
  return { audio, uids, texts };
}

/** Audio paths referenced but missing, and players routed to buses that do not exist. */
export function findMissing(ctx: Ctx): {
  files: Array<{ path: string; in: string }>;
  buses: Array<{ bus: string; player: string }>;
  without_stream: string[];
} {
  const { audio, uids, texts } = index(ctx);
  const known = new Set([...audio, ...uids.values()]);
  const files: Array<{ path: string; in: string }> = [];
  const re = /(res:\/\/[^"'\s)]+\.(?:wav|ogg|mp3))/gi;
  for (const [file, text] of texts) {
    for (const m of text.matchAll(re)) {
      const path = m[1]!;
      if (known.has(path) || files.some((f) => f.path === path && f.in === file)) continue;
      // A moved file is still found through its uid on the same ext_resource line.
      const line = text.slice(text.lastIndexOf("\n", m.index) + 1, text.indexOf("\n", m.index));
      const uid = /uid="(uid:\/\/[^"]+)"/.exec(line)?.[1];
      if (uid && known.has(uid)) continue;
      files.push({ path, in: file });
    }
  }
  const { names } = busNames(ctx);
  const players = listPlayers(ctx);
  const buses = players
    .filter((p) => !names.includes(p.bus))
    .map((p) => ({ bus: p.bus, player: `${p.scene}:${p.node}` }));
  const without = players.filter((p) => !p.stream).map((p) => `${p.scene}:${p.node}`);
  return { files, buses, without_stream: without };
}

/** Audio files no scene, resource, script or setting refers to (by path or uid). */
export function findUnused(ctx: Ctx): string[] {
  const { audio, uids, texts } = index(ctx);
  const all = [...texts.values()].join("\n");
  return audio.filter((a) => !all.includes(a) && !(uids.has(a) && all.includes(uids.get(a)!)));
}
