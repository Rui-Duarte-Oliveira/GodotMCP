import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { dataHome, godotDataDir } from "../config.ts";
import { fail } from "../errors.ts";
import { unquoteGodot } from "./literal.ts";

/** Path helpers for one Godot project. Every write path goes through `abs`, which enforces containment. */
export class Project {
  readonly root: string;

  constructor(root: string) {
    const abs = resolve(root);
    if (!existsSync(join(abs, "project.godot"))) {
      fail(`No project.godot in ${abs}; pass a Godot project folder.`);
    }
    this.root = realpathSync(abs);
  }

  get name(): string {
    return setting(this.projectGodotText(), "config/name") ?? "";
  }

  projectGodotText(): string {
    return readFileSync(join(this.root, "project.godot"), "utf8");
  }

  /** The `user://` folder of this project, as Godot computes it (OS::get_user_data_dir). */
  userDir(): string {
    const text = this.projectGodotText();
    const app = safeDirName(this.name);
    if (!app) return join(godotDataDir(), "app_userdata", "[unnamed project]");
    if (/^config\/use_custom_user_dir=true/m.test(text)) {
      return join(dataHome(), safeDirName(setting(text, "config/custom_user_dir_name") ?? "", true) || app);
    }
    return join(godotDataDir(), "app_userdata", app);
  }

  /**
   * Absolute filesystem path for `res://…`, `user://…` or a project-relative path. Rejects paths that
   * escape the project (or user://) through `..` or symlinks.
   */
  abs(path: string): string {
    // Agents often glue the project folder and a res:// path together ("/game/res://x.gd", "C:\\game\\res://x.gd").
    const glued = path.indexOf("res://");
    if (glued > 0 && isAbsolute(path.slice(0, glued)) && relative(this.root, path.slice(0, glued)) === "")
      path = path.slice(glued);
    let base = this.root;
    let rel = path;
    if (path.startsWith("res://")) rel = path.slice(6);
    else if (path.startsWith("user://")) {
      base = this.userDir();
      rel = path.slice(7);
    } else if (isAbsolute(path)) {
      rel = relative(this.root, path);
    }
    const full = resolve(base, rel);
    if (!within(base, full) || !within(realpathOfExisting(base), realpathOfExisting(full))) {
      fail(`Path ${path} is outside the project; use a res:// or user:// path.`);
    }
    return full;
  }

  /** `res://` path for an absolute path inside the project. */
  res(absPath: string): string {
    const rel = relative(this.root, absPath).split(sep).join("/");
    // On Windows a path on another drive stays absolute ("D:/x").
    if (rel.startsWith("..") || isAbsolute(rel)) fail(`${absPath} is outside the project.`);
    return `res://${rel}`;
  }

  /**
   * Normalises any accepted path form to `res://…` (or `user://…`), spelled as on disk: on Windows
   * and macOS "res://ACTORS" opens res://actors, and references always use the real spelling.
   */
  normalize(path: string): string {
    if (path.startsWith("user://")) return path;
    let dir = this.root;
    const parts: string[] = [];
    for (const part of relative(this.root, this.abs(path)).split(sep).filter(Boolean)) {
      let names: string[] = [];
      try {
        names = readdirSync(dir);
      } catch {
        // Not a folder (yet): the rest is spelled as given.
      }
      // Only where the file system itself matched another spelling (not on Linux).
      const other = !names.includes(part) && existsSync(join(dir, part));
      const name = other ? (names.find((n) => n.toLowerCase() === part.toLowerCase()) ?? part) : part;
      parts.push(name);
      dir = join(dir, name);
    }
    return `res://${parts.join("/")}`;
  }

  get mcpDir(): string {
    return join(this.root, ".godot", "mcp");
  }
}

/** A string setting from project.godot, unescaped. */
function setting(text: string, key: string): string | undefined {
  const m = new RegExp(`^${key}="((?:[^"\\\\]|\\\\.)*)"`, "m").exec(text);
  return m ? unquoteGodot(`"${m[1]}"`) : undefined;
}

/** Godot's OS::get_safe_dir_name: the folder name it really uses for a project or custom dir name. */
function safeDirName(name: string, allowPaths = false): string {
  const strip = (s: string) => s.replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, "");
  let safe = allowPaths ? strip(name.replaceAll("\\", "/").replaceAll("//", "/")) : strip(name);
  if (!allowPaths && safe === ".") safe = "dot";
  else if (!allowPaths && safe === "..") safe = "twodots";
  for (const bad of [":", "*", "?", '"', "<", ">", "|", ...(allowPaths ? [".."] : ["/", "\\"])])
    safe = safe.replaceAll(bad, "-");
  // Godot trims trailing dots on every platform (they are invalid in Windows folder names).
  return safe.replace(/\.+$/, "");
}

export function within(base: string, full: string): boolean {
  const rel = relative(base, full);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** Realpath of the deepest existing ancestor, joined with the not-yet-existing rest. */
export function realpathOfExisting(full: string): string {
  let current = full;
  const rest: string[] = [];
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) return full;
    rest.unshift(current.slice(parent.length + 1));
    current = parent;
  }
  return join(realpathSync(current), ...rest);
}
