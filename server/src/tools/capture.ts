import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import type { Ctx } from "../context.ts";
import { fail } from "../errors.ts";
import { decodePng, diffImages, encodePng, fitImage } from "../game/capture_png.ts";
import { capturePath, finishCapture } from "../project/storage.ts";
import { runToEnd } from "../procs.ts";
import { defineTool, type RawResult } from "./registry.ts";

const run = z.string().optional().describe("Run id (default: the newest running game)");
const node = z.string().optional().describe("Capture only this node's on-screen rectangle");
const max = z
  .number()
  .optional()
  .describe(
    "Longest edge of the returned image, default 960 (tiles 1280); 640 is plenty for framing checks; 0 = no downscale",
  );
/** Staged shots: a temporary camera that leaves the game's own camera alone. */
const staging = {
  from: z
    .string()
    .optional()
    .describe(
      "Shoot from this Node3D/Node2D (Marker3D, Camera3D, …) through a temporary camera; the game camera and HUD are untouched",
    ),
  position: z.string().optional().describe('Camera position instead of from: "Vector3(x, y, z)" (or Vector2 for 2D)'),
  look_at: z.string().optional().describe('With position: point to look at, "Vector3(x, y, z)"'),
  fov: z.number().optional().describe("Field of view in degrees for the temporary 3D camera"),
  hide: z
    .array(z.string())
    .optional()
    .describe('Node paths hidden for the shot, e.g. ["Player", "World/Trees"]; restored after'),
};
/** Screenshot only: a temporary camera placed to show one node whole. */
const framing = {
  frame: z
    .string()
    .optional()
    .describe("Node to frame: 3D fits its meshes in view (from the front, 20° down), 2D centres and zooms on it"),
  distance: z.number().optional().describe("With frame (3D): camera distance from the bounds' centre"),
  yaw: z
    .number()
    .optional()
    .describe("With frame (3D): degrees around the world up axis; 0 = front (+Z side), 90 = +X side"),
  pitch: z.number().optional().describe("With frame (3D): degrees above the horizon, default 20"),
};
const SHOT_DIR = "res://screenshots";
const name = z
  .string()
  .regex(/^[\w.-]+$/)
  .describe("Baseline name (file res://baselines/<name>.png)");
const BASELINE_DIR = "res://baselines";

/** Screenshot of a run as an inline image plus a short JSON line; the PNG stays on disk. */
export async function screenshot(
  ctx: Ctx,
  args: {
    run?: string;
    node?: string;
    max?: number;
    native?: boolean;
    debug_draw?: string;
    from?: string;
    position?: string;
    look_at?: string;
    fov?: number;
    hide?: string[];
    frame?: string;
    distance?: number;
    yaw?: number;
    pitch?: number;
  },
  stem = "shot",
): Promise<RawResult & { path: string; info: Record<string, unknown> }> {
  const { run: _r, max: _m, ...rest } = args;
  if (args.frame && (args.from || args.position))
    fail("Pass frame alone, or from or position: they all place the camera.");
  const path = capturePath(ctx, stem, ".png");
  const jpeg = path.replace(/\.png$/, ".jpg");
  const info = (await ctx.runs.call(args.run, "capture.screenshot", {
    path,
    jpeg,
    max: args.max ?? 960,
    ...Object.fromEntries(
      Object.entries(rest).filter(
        ([k, v]) =>
          v !== undefined &&
          [
            "debug_draw",
            "native",
            "node",
            "from",
            "position",
            "look_at",
            "fov",
            "hide",
            "frame",
            "distance",
            "yaw",
            "pitch",
          ].includes(k),
      ),
    ),
  })) as Record<string, unknown>;
  // The inline copy is a JPEG (several times smaller); an addon older than the server writes only the PNG.
  const inline = existsSync(jpeg)
    ? { bytes: readFileSync(jpeg), mimeType: "image/jpeg" }
    : { bytes: readFileSync(path), mimeType: "image/png" };
  finishCapture(path, existsSync(jpeg) ? [path, jpeg] : [path]);
  const result = imageResult(inline.bytes, inline.mimeType, { path, ...info });
  return { ...result, path, info };
}

function imageResult(bytes: Buffer, mimeType: string, info: Record<string, unknown>): RawResult {
  return {
    content: [
      { type: "image", data: bytes.toString("base64"), mimeType },
      { type: "text", text: JSON.stringify(info) },
    ],
  };
}

/** Native-resolution capture used for baselines, so the window size does not matter. */
async function nativeCapture(ctx: Ctx, args: { run?: string; node?: string }): Promise<Buffer> {
  const path = capturePath(ctx, "capture", ".png");
  await ctx.runs.call(args.run, "capture.screenshot", {
    path,
    max: 0,
    native: true,
    ...(args.node ? { node: args.node } : {}),
  });
  finishCapture(path);
  return readFileSync(path);
}

async function saveBaseline(ctx: Ctx, args: { run?: string; node?: string; name: string }): Promise<unknown> {
  const png = await nativeCapture(ctx, args);
  const path = `${BASELINE_DIR}/${args.name}.png`;
  const files = [{ path, content: png }];
  // Keeps Godot from importing baseline PNGs as project textures.
  if (!existsSync(ctx.project.abs(`${BASELINE_DIR}/.gdignore`)))
    files.push({ path: `${BASELINE_DIR}/.gdignore`, content: Buffer.alloc(0) });
  if (existsSync(ctx.project.abs(path))) ctx.files.remember(path);
  await ctx.files.writeMany(files);
  return { saved: path, size: [png.readUInt32BE(16), png.readUInt32BE(20)] };
}

async function compare(
  ctx: Ctx,
  args: { run?: string; node?: string; name: string; threshold?: number; tolerance?: number; max?: number },
): Promise<unknown> {
  const path = `${BASELINE_DIR}/${args.name}.png`;
  if (!existsSync(ctx.project.abs(path)))
    fail(`No baseline ${path}; save one first with godot_capture {action: "baseline", name: "${args.name}"}.`);
  const base = decodePng(ctx.files.readBytes(path));
  const actualPng = await nativeCapture(ctx, args);
  const actual = decodePng(actualPng);
  if (base.width !== actual.width || base.height !== actual.height) {
    fail(
      `Baseline ${path} is ${base.width}x${base.height} but the game now renders ${actual.width}x${actual.height}; save a new baseline if the resolution changed on purpose.`,
    );
  }
  const diff = diffImages(base, actual, args.tolerance ?? 16);
  const percent = Math.round((diff.changed / diff.total) * 10000) / 100;
  const threshold = args.threshold ?? 0.5;
  const out: Record<string, unknown> = {
    match: percent <= threshold,
    diff_percent: percent,
    changed_pixels: diff.changed,
  };
  if (!diff.changed) return out;
  out.box = diff.box;
  const diffPath = capturePath(ctx, `diff-${args.name}`, ".png");
  writeFileSync(diffPath, encodePng(diff.image));
  finishCapture(diffPath);
  out.diff = diffPath;
  return imageResult(encodePng(fitImage(diff.image, args.max ?? 1280)), "image/png", out);
}

async function movieMaker(
  ctx: Ctx,
  args: { scene?: string; seconds: number; fps?: number; format?: "avi" | "png" },
): Promise<unknown> {
  const fps = args.fps ?? 30;
  const frames = Math.max(1, Math.round(args.seconds * fps));
  const format = args.format ?? "avi";
  const target = format === "png" ? capturePath(ctx, "frame", ".png") : capturePath(ctx, "movie", ".avi");
  const cli = [
    "--path",
    ctx.project.root,
    "--write-movie",
    target,
    "--fixed-fps",
    String(fps),
    "--quit-after",
    String(frames),
  ];
  if (args.scene) cli.push(ctx.project.normalize(args.scene));
  if (ctx.config.run_args.length) cli.push("--", ...ctx.config.run_args);
  const result = await runToEnd(ctx.godotBin(), cli, { timeoutMs: Math.max(60000, args.seconds * 30000) });
  if (format === "png") {
    const dir = join(target, "..");
    const files = readdirSync(dir).filter((name) => /^frame\d*\.(png|wav)$/.test(name));
    const pngs = files.filter((f) => f.endsWith(".png"));
    if (!pngs.length) fail(`Movie Maker wrote no frames; Godot said: ${tail(result.stderr || result.stdout)}`);
    finishCapture(target, files);
    return { dir, frames: pngs.length, first: pngs.sort()[0] };
  }
  if (!existsSync(target) || statSync(target).size < 1000)
    fail(`Movie Maker wrote no video; Godot said: ${tail(result.stderr || result.stdout)}`);
  finishCapture(target);
  return { path: target, frames, fps, bytes: statSync(target).size };
}

function tail(text: string): string {
  const lines = text
    .trim()
    .split("\n")
    .filter((l) => /error|warn/i.test(l));
  return (lines.length ? lines : text.trim().split("\n")).slice(-3).join(" | ").slice(0, 400) || "(no output)";
}

export default defineTool({
  name: "godot_capture",
  toolset: "game",
  summary:
    "Game screenshots (fitted, node rect, native-resolution tiles), frame sequences, live recording, Movie Maker movies, visual baseline compare.",
  actions: {
    screenshot: {
      desc: "Screenshot of the running game as an inline JPEG (fitted to max) and a full-size cropped PNG under .godot/mcp/out/ (png gives dimensions when different); `save` also writes the PNG into the project. from/position/frame shoot through a temporary camera (staged shots); frame fits a node in view; hide hides nodes for the shot.",
      params: {
        run,
        node,
        max,
        native: z.boolean().optional().describe("Render at the project's design resolution, not the window size"),
        save: z
          .string()
          .optional()
          .describe("Also save the PNG: a res:// .png path, or a bare name for res://screenshots/<name>.png"),
        ...staging,
        debug_draw: z
          .enum(["normal", "unshaded", "lighting", "wireframe", "overdraw", "normal_buffer"])
          .optional()
          .describe("Temporary viewport debug mode for this shot; normal_buffer needs the Forward+ renderer"),
        ...framing,
      },
      example: { from: "World/Rooms/Archive/CameraMarker", hide: ["Player"], max: 640 },
      run: async (args, ctx) => {
        const shot = await screenshot(ctx, args);
        if (!args.save) return { content: shot.content };
        const save = /^[\w.-]+$/.test(args.save) ? `${SHOT_DIR}/${args.save.replace(/\.png$/i, "")}.png` : args.save;
        if (!/\.png$/i.test(save))
          fail(`save must end in .png (res://screenshots/shot.png) or be a bare name like "menu".`);
        await ctx.files.write(save, readFileSync(shot.path));
        return {
          content: [
            shot.content[0]!,
            { type: "text", text: JSON.stringify({ saved: save, path: shot.path, ...shot.info }) },
          ],
        };
      },
    },
    tiles: {
      desc: "Full native-resolution capture (e.g. 1920x3240 portrait) split into tiles saved as PNGs; returns their names and a fitted overview image.",
      params: { run, tile: z.number().optional().describe("Longest tile edge, default 1280"), max },
      run: async (args, ctx) => {
        const prefix = capturePath(ctx, "tiles", "");
        const info = (await ctx.runs.call(
          args.run,
          "capture.tiles",
          { prefix, tile: args.tile ?? 1280, max: args.max ?? 1280 },
          120000,
        )) as {
          native: number[];
          grid: number[];
          tiles: Array<{ path: string; rect: number[] }>;
          overview: string;
        };
        finishCapture(prefix, [info.overview, ...info.tiles.map((t) => t.path)]);
        const text = {
          native: info.native,
          grid: info.grid,
          dir: dirname(prefix),
          tiles: info.tiles.map((t) => ({ file: basename(t.path), rect: t.rect })),
        };
        return imageResult(readFileSync(info.overview), "image/png", text);
      },
    },
    frames: {
      desc: "Capture `count` frames every `interval` seconds as PNGs under .godot/mcp/out/; returns their names and one contact-sheet image.",
      params: {
        run,
        count: z.number().describe("Frames, 1-200"),
        interval: z.number().optional().describe("Seconds between frames, default 0.5"),
        max: z.number().optional().describe("Longest edge of each frame, default 640"),
        ...staging,
      },
      example: { count: 6, interval: 0.25 },
      run: async (args, ctx) => {
        const prefix = capturePath(ctx, "frames", "");
        const interval = args.interval ?? 0.5;
        const { run: _r, count: _c, interval: _i, max: _m, ...stage } = args;
        const params = {
          prefix,
          count: args.count,
          interval,
          max: args.max ?? 640,
          ...Object.fromEntries(Object.entries(stage).filter(([k, v]) => v !== undefined && k !== "verbose")),
        };
        const info = (await ctx.runs.call(
          args.run,
          "capture.frames",
          params,
          args.count * interval * 1000 + 60000,
        )) as {
          files: string[];
          times: number[];
          size: number[];
          sheet: string;
          grid: number[];
        };
        const { sheet, ...rest } = info;
        finishCapture(prefix, [sheet, ...info.files]);
        return imageResult(readFileSync(sheet), "image/png", {
          dir: dirname(prefix),
          ...rest,
          sheet: basename(sheet),
        });
      },
    },
    record: {
      desc: "Record the running game for N seconds into a Motion-JPEG .avi under .godot/mcp/out/.",
      params: {
        run,
        seconds: z.number().positive().max(120),
        fps: z.number().optional().describe("Default 10"),
        max: z.number().optional().describe("Longest frame edge, default 640"),
      },
      example: { seconds: 3 },
      run: async (args, ctx) => {
        const path = capturePath(ctx, "record", ".avi");
        const info = await ctx.runs.call(
          args.run,
          "capture.record",
          { path, seconds: args.seconds, fps: args.fps ?? 10, max: args.max ?? 640 },
          args.seconds * 1000 + 60000,
        );
        finishCapture(path);
        return { path, ...(info as object) };
      },
    },
    movie: {
      desc: "Render a deterministic movie with Godot's Movie Maker (new process, fixed fps) to .avi or a PNG sequence.",
      params: {
        scene: z.string().optional().describe("Scene to run (default main scene)"),
        seconds: z.number().positive().max(600),
        fps: z.number().optional().describe("Default 30"),
        format: z.enum(["avi", "png"]).optional(),
      },
      example: { seconds: 2, fps: 30 },
      run: (args, ctx) => movieMaker(ctx, args),
    },
    baseline: {
      desc: "Save the current native-resolution frame (or a node's rect) as the baseline res://baselines/<name>.png.",
      params: { run, name, node },
      example: { name: "main_menu" },
      edits: true,
      run: (args, ctx) => saveBaseline(ctx, args),
    },
    compare: {
      desc: "Compare the current frame with a baseline: diff percent, match within threshold, and a diff image with changed pixels in red.",
      params: {
        run,
        name,
        node,
        threshold: z.number().optional().describe("Max changed pixels in percent to still match, default 0.5"),
        tolerance: z.number().optional().describe("Per-channel difference 0-255 ignored as noise, default 16"),
        max,
      },
      example: { name: "main_menu" },
      run: (args, ctx) => compare(ctx, args),
    },
  },
});
