import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Project } from "./paths.ts";

/** File kinds for `type` filters; anything else is matched as an extension ("gd", "png"). */
export const TYPES: Record<string, string[]> = {
  scene: ["tscn", "scn"],
  script: ["gd", "cs"],
  resource: ["tres", "res"],
  image: ["png", "jpg", "jpeg", "webp", "svg", "bmp", "tga", "exr", "hdr", "ktx"],
  video: ["ogv"],
  audio: ["wav", "ogg", "mp3"],
  font: ["ttf", "otf", "woff", "woff2", "fnt", "font"],
  shader: ["gdshader", "gdshaderinc"],
  model: ["glb", "gltf", "fbx", "obj", "blend", "dae"],
  text: ["json", "txt", "md", "csv", "cfg", "godot", "xml", "yaml", "yml", "ini"],
};

/** Text files that can hold res:// or uid:// references. */
export const REF_EXTS = new Set([
  "tscn",
  "tres",
  "gd",
  "cs",
  "gdshader",
  "gdshaderinc",
  "godot",
  "cfg",
  "gdextension",
  "json",
]);

/** Text files the search action looks into by default. */
export const SEARCH_EXTS = new Set([
  ...REF_EXTS,
  "txt",
  "md",
  "csv",
  "xml",
  "yaml",
  "yml",
  "ini",
  "import",
  "shader",
  "gdns",
  "tet",
]);

export function ext(path: string): string {
  const name = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function matchesType(path: string, type: string | undefined): boolean {
  if (!type) return true;
  const e = ext(path);
  const list = TYPES[type.toLowerCase()];
  return list ? list.includes(e) : e === type.toLowerCase().replace(/^\./, "");
}

/** True for .import/.uid files that belong to another file. */
export function isSidecar(path: string): boolean {
  return /\.(import|uid)$/.test(path);
}

/**
 * Every file under `dir` (res:// path), sorted. Skips `.godot`, hidden folders and folders Godot
 * ignores (`.gdignore`). Sidecars are included only with `sidecars`.
 */
export function walk(project: Project, dir = "res://", sidecars = false): string[] {
  const out: string[] = [];
  const start = project.abs(dir);
  if (!existsSync(start)) return out;
  if (!statSync(start).isDirectory()) return [project.res(start)];
  const visit = (abs: string, res: string): void => {
    let entries;
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    if (entries.some((e) => e.name === ".gdignore")) return;
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const childAbs = join(abs, entry.name);
      const childRes = res.endsWith("/") ? `${res}${entry.name}` : `${res}/${entry.name}`;
      if (entry.isDirectory()) visit(childAbs, childRes);
      else if (entry.isFile() && (sidecars || !isSidecar(entry.name))) out.push(childRes);
    }
  };
  visit(start, project.normalize(dir));
  return out.sort();
}

/** Glob (`*`, `**`, `?`) to a RegExp over project-relative paths; without "/" it matches file names. */
export function globRegex(glob: string): { re: RegExp; basename: boolean } {
  const body = glob
    .replace(/^res:\/\//, "")
    .split(/(\*\*\/?|\*|\?)/)
    .map((part) => {
      if (part === "**/" || part === "**") return "(?:.*/)?" + (part === "**" ? ".*" : "");
      if (part === "*") return "[^/]*";
      if (part === "?") return "[^/]";
      return part.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    })
    .join("");
  return { re: new RegExp(`^${body}$`, "i"), basename: !glob.replace(/^res:\/\//, "").includes("/") };
}

export function globMatch(path: string, glob: { re: RegExp; basename: boolean }): boolean {
  const rel = path.replace(/^res:\/\//, "");
  return glob.re.test(glob.basename ? rel.slice(rel.lastIndexOf("/") + 1) : rel);
}

/** Cached text of project files for one operation (reference scans read many files). */
export class TextCache {
  private texts = new Map<string, string | null>();
  private project: Project;

  constructor(project: Project) {
    this.project = project;
  }

  get(res: string): string | null {
    if (!this.texts.has(res)) {
      let text: string | null = null;
      try {
        const bytes = readFileSync(this.project.abs(res));
        text = bytes.includes(0) ? null : bytes.toString("utf8");
      } catch {
        text = null;
      }
      this.texts.set(res, text);
    }
    return this.texts.get(res) ?? null;
  }

  exists(res: string): boolean {
    try {
      return existsSync(this.project.abs(res));
    } catch {
      return false;
    }
  }
}
