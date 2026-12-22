import { existsSync, statSync } from "node:fs";
import { projectFiles } from "../lsp/walk.ts";
import type { Project } from "./paths.ts";

const SAVED_EXTS = [".tscn", ".scn", ".tres", ".res"];

/** Modification times of the project's scenes and resources, to see what the editor wrote. */
export function resourceTimes(project: Project): Map<string, number> {
  return modificationTimes(project, SAVED_EXTS);
}

function modificationTimes(project: Project, extensions: string[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const abs of projectFiles(project.root, extensions)) {
    try {
      out.set(abs, statSync(abs).mtimeMs);
    } catch {
      // Vanished meanwhile.
    }
  }
  return out;
}

function changed(now: Map<string, number>, before: Map<string, number>): string[] {
  return [...now].filter(([abs, t]) => before.get(abs) !== t).map(([abs]) => abs);
}

/** Absolute paths written (or created) since `before`. */
export function writtenSince(project: Project, before: Map<string, number>): string[] {
  return changed(resourceTimes(project), before);
}

/** Files the editor reads as they are (not imported): it reloads them when they change. */
const SOURCE_EXTS = [".gd", ".cs", ...SAVED_EXTS, ".gdshader", ".gdshaderinc", ".gdextension", ".json", ".cfg"];

/** Modification times of the project's source files (scripts, scenes, resources, data). */
export function sourceTimes(project: Project): Map<string, number> {
  return modificationTimes(project, SOURCE_EXTS);
}

/** Source files created or changed since `before` (sourceTimes), as absolute paths. */
export function sourceChangedSince(project: Project, before: Map<string, number>): string[] {
  return changed(sourceTimes(project), before);
}

/** sourceTimes with project.godot, which the editor does not reload from disk like the others. */
export function sessionTimes(project: Project): Map<string, number> {
  return modificationTimes(project, [...SOURCE_EXTS, "project.godot"]);
}

/** Files created, changed or deleted since `before` (sessionTimes), as absolute paths. */
export function sessionChanges(project: Project, before: Map<string, number>): string[] {
  return [...changed(sessionTimes(project), before), ...[...before.keys()].filter((abs) => !existsSync(abs))];
}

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
    this.times = sourceTimes(this.project);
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
