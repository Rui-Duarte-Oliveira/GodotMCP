import { readFileSync } from "node:fs";
import type { Ctx } from "../context.ts";
import { ext, REF_EXTS, walk } from "../project/scan.ts";

/**
 * AtlasTexture files nothing references (by res:// path or uid), and SpriteFrames animations whose
 * names appear nowhere in scripts or scenes.
 */
export function findUnusedSprites(ctx: Ctx, dir = "res://"): { atlas_textures: string[]; animations: string[] } {
  const files = walk(ctx.project, "res://").filter((f) => REF_EXTS.has(ext(f)) && !f.startsWith("res://addons/"));
  const texts = new Map<string, string>();
  for (const f of files) texts.set(f, readFileSync(ctx.project.abs(f), "utf8"));
  const inside = (f: string) => f.startsWith(dir.endsWith("/") ? dir : `${dir}/`) || f === dir;
  const referenced = (needle: string, self: string) => {
    for (const [f, text] of texts) if (f !== self && text.includes(needle)) return true;
    return false;
  };
  const atlas: string[] = [];
  const animations: string[] = [];
  for (const [f, text] of texts) {
    if (!inside(f) || ext(f) !== "tres") continue;
    const header = /^\[gd_resource [^\]]*\]/.exec(text)?.[0] ?? "";
    const type = /type="(\w+)"/.exec(header)?.[1];
    const uid = /uid="(uid:\/\/\w+)"/.exec(header)?.[1];
    if (type === "AtlasTexture") {
      if (!referenced(`"${f}"`, f) && !(uid && referenced(`"${uid}"`, f))) atlas.push(f);
    } else if (type === "SpriteFrames") {
      for (const m of text.matchAll(/"name": &"([^"]+)"/g)) {
        const name = m[1]!;
        const used = [...texts].some(
          ([other, t]) =>
            other !== f && /\.(gd|tscn|cs)$/i.test(other) && (t.includes(`"${name}"`) || t.includes(`'${name}'`)),
        );
        if (!used) animations.push(`${f}:${name}`);
      }
    }
  }
  return { atlas_textures: atlas, animations };
}
