import { fail } from "../errors.ts";

export interface AtlasFrame {
  name: string;
  /** Rect2 literal of the frame in the sheet. */
  region: string;
  /** Rect2 literal of the trim margin (AtlasTexture.margin). */
  margin: string;
}

type Rect = { x: number; y: number; w: number; h: number };
type AtlasEntry = {
  filename?: string;
  name?: string;
  frame?: Rect;
  rotated?: boolean;
  spriteSourceSize?: Rect;
  sourceSize?: { w: number; h: number };
};

/**
 * Frames of a TexturePacker or Aseprite JSON atlas (hash or array `frames`). Margins restore the
 * trimmed space the way common atlas JSON importers do.
 */
export function parseAtlasJson(text: string, source = "atlas JSON"): AtlasFrame[] {
  let data: { frames?: Record<string, AtlasEntry> | AtlasEntry[] } | null;
  try {
    data = JSON.parse(text);
  } catch (error) {
    fail(`${source} is not valid JSON (${(error as Error).message}).`);
  }
  const raw = data?.frames;
  if (!raw || typeof raw !== "object") fail(`${source} has no "frames"; expected TexturePacker or Aseprite JSON.`);
  const entries: Array<[string, AtlasEntry]> = Array.isArray(raw)
    ? raw.map((f: AtlasEntry) => [String(f.filename ?? f.name ?? ""), f])
    : Object.entries(raw);
  return entries.map(([name, f]) => {
    const frame: Rect | undefined = f?.frame;
    if (!frame || [frame.x, frame.y, frame.w, frame.h].some((v) => typeof v !== "number")) {
      fail(`Frame "${name}" in ${source} has no frame {x, y, w, h}.`);
    }
    if (f.rotated) fail(`Frame "${name}" in ${source} is rotated; export the atlas without rotation.`);
    const sss: Rect = f.spriteSourceSize ?? { x: 0, y: 0, w: frame.w, h: frame.h };
    const size = f.sourceSize ?? { w: frame.w, h: frame.h };
    return {
      name: frameName(name),
      region: `Rect2(${frame.x}, ${frame.y}, ${frame.w}, ${frame.h})`,
      margin: `Rect2(${sss.x}, ${sss.y}, ${size.w - frame.w}, ${size.h - frame.h})`,
    };
  });
}

/** File-safe frame name: drops image extensions and replaces characters Godot paths dislike. */
export function frameName(name: string): string {
  const base = name.replace(/\.(png|jpe?g|webp|aseprite|ase|psd)$/i, "");
  return base.replace(/[^A-Za-z0-9_\-.]+/g, "_").replace(/^_+|_+$/g, "") || "frame";
}

/** Natural sort ("walk_2" before "walk_10"). */
export function naturalSort<T>(items: T[], key: (item: T) => string): T[] {
  const collator = new Intl.Collator("en", { numeric: true });
  return [...items].sort((a, b) => collator.compare(key(a), key(b)));
}
