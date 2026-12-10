import { statSync } from "node:fs";
import { projectFiles } from "../lsp/walk.ts";
import type { Project } from "./paths.ts";

const SAVED_EXTS = [".tscn", ".scn", ".tres", ".res"];

/** Modification times of the project's scenes and resources, to see what the editor wrote. */
export function resourceTimes(project: Project): Map<string, number> {
  const out = new Map<string, number>();
  for (const abs of projectFiles(project.root, SAVED_EXTS)) {
    try {
      out.set(abs, statSync(abs).mtimeMs);
    } catch {
      // Vanished meanwhile.
    }
  }
  return out;
}

/** Absolute paths written (or created) since `before`. */
export function writtenSince(project: Project, before: Map<string, number>): string[] {
  return [...resourceTimes(project)].filter(([abs, t]) => before.get(abs) !== t).map(([abs]) => abs);
}

/** Files the editor reads as they are (not imported): it reloads them when they change. */
const SOURCE_EXTS = [
  ".gd",
  ".cs",
  ".tscn",
  ".scn",
  ".tres",
  ".res",
  ".gdshader",
  ".gdshaderinc",
  ".gdextension",
  ".json",
  ".cfg",
];

/**
 * Modification times of the files the editor reads as they are, as of when the editor connected,
 * the last rescan, or the server's own last write of each. A rescan lists files changed since, so a
 * change made outside the server shows even when the editor had nothing loaded to reload.
 */
export class DiskTimes {
  private times: Map<string, number> | undefined;
  private readonly project: Project;

  constructor(project: Project) {
    this.project = project;
  }

  snapshot(): void {
    const times = new Map<string, number>();
    for (const abs of projectFiles(this.project.root, SOURCE_EXTS)) {
      try {
        times.set(abs, statSync(abs).mtimeMs);
      } catch {
        // Vanished meanwhile.
      }
    }
    this.times = times;
  }

  /** Records the current time of files the server wrote, saved through the editor or touched. */
  seen(absPaths: string[]): void {
    if (!this.times) return;
    for (const abs of absPaths) {
      try {
        if (this.times.has(abs)) this.times.set(abs, statSync(abs).mtimeMs);
      } catch {
        this.times.delete(abs);
      }
    }
  }

  /** Files changed (not created) since the last snapshot, as absolute paths; takes a new snapshot. */
  changed(): string[] {
    const before = this.times;
    this.snapshot();
    if (!before) return [];
    return [...this.times!].filter(([abs, t]) => before.has(abs) && before.get(abs) !== t).map(([abs]) => abs);
  }
}
