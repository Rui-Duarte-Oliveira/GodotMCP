import { randomBytes } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, sep } from "node:path";
import { fail } from "../errors.ts";
import type { Session } from "../editor/session.ts";
import {
  backupName,
  copyRecursive,
  emptyDirsUnder,
  fileHash,
  filesUnder,
  hash,
  listed,
  removeEmptyDirs,
  SIDECAR,
  treeHash,
  unlocked,
} from "./fs_helpers.ts";
import type { Project } from "./paths.ts";

export interface BackupEntry {
  /** res:// or user:// path. */
  path: string;
  /** False when the file did not exist before the session touched it (revert deletes it). */
  existed: boolean;
  /** A deleted folder; its files have entries of their own, so revert only recreates it. */
  dir?: boolean;
  /** Hash of what the session left at the path ("missing" once deleted): revert keeps later changes. */
  left?: string;
  /** A scene saved through the editor along with edits this session may not have made. */
  others?: boolean;
}

export interface FileWrite {
  path: string;
  content: string | Buffer;
  /**
   * Text the content was computed from (refactors, move rewrites): the file must still hold it.
   * Without it, the file must be as the agent last read it.
   */
  base?: string;
}

/**
 * The only way the server writes project files. Remembers what the agent read so external changes
 * are never clobbered, and backs up originals once per session so they can be reverted.
 */
export class SafeFiles {
  private hashes = new Map<string, string>();
  /** Hook run before every write or delete; throws to block (used for open dirty scenes). */
  beforeWrite: (resPath: string) => Promise<void> = async () => {};
  /** Hook run after files changed so the editor picks them up. */
  afterWrite: (resPaths: string[]) => Promise<void> = async () => {};
  /** Hook run before files are deleted: lets a running editor scan finish writing .uid files. */
  settle: () => Promise<void> = async () => {};
  /** Hook listing the open scenes with unsaved changes, which revert must not replace. */
  unsavedScenes: () => Promise<string[]> = async () => [];
  /** Hook told about files whose current state the server knows (saved by the editor for it). */
  seen: (absPaths: string[]) => void = () => {};
  private project: Project;
  private session: Session;

  constructor(project: Project, session: Session) {
    this.project = project;
    this.session = session;
  }

  /** Reads a text file and remembers its hash. */
  read(path: string): string {
    return this.readBytes(path).toString("utf8");
  }

  readBytes(path: string): Buffer {
    const abs = this.project.abs(path);
    if (!existsSync(abs)) fail(`File ${path} does not exist.`);
    const bytes = readFileSync(abs);
    this.hashes.set(abs, hash(bytes));
    return bytes;
  }

  /** Marks the current on-disk state as seen, e.g. after the editor wrote the file for us. */
  remember(path: string): void {
    const abs = this.project.abs(path);
    const current = fileHash(abs);
    if (current) this.hashes.set(abs, current);
    else this.hashes.delete(abs);
    this.seen([abs]);
  }

  async write(path: string, content: string | Buffer): Promise<void> {
    await this.writeMany([{ path, content }]);
  }

  /** Writes several files after checking all of them, so a refused write changes nothing. */
  async writeMany(files: FileWrite[]): Promise<void> {
    this.session.touch();
    const prepared = files.map((f) => ({ ...f, abs: this.project.abs(f.path) }));
    for (const f of prepared) {
      this.checkWrite(f);
      await this.beforeWrite(this.label(f.abs, f.path));
    }
    for (const f of prepared) {
      this.backup(f.path, f.abs);
      await this.replace(f);
      this.session.written.add(this.label(f.abs, f.path));
    }
    this.noteLeft(prepared);
    await this.afterWrite(prepared.map((f) => this.label(f.abs, f.path)));
  }

  /** Writes one checked file through a fresh temporary name and remembers what it holds now. */
  private async replace(f: FileWrite & { abs: string }): Promise<void> {
    mkdirSync(dirname(f.abs), { recursive: true });
    // A fresh name created exclusively: an existing file or symlink there is never written through.
    const tmp = `${f.abs}.${randomBytes(4).toString("hex")}.mcp-tmp`;
    writeFileSync(tmp, f.content, { flag: "wx" });
    try {
      this.checkWrite(f);
      await unlocked(
        f.path,
        () => renameSync(tmp, f.abs),
        () => this.checkWrite(f),
      );
    } catch (error) {
      rmSync(tmp, { force: true });
      throw error;
    }
    this.hashes.set(f.abs, hash(readFileSync(f.abs)));
  }

  /**
   * A write may replace the file: it still holds `base` (the text the edit was computed from),
   * or, without one, what the agent last read.
   */
  private checkWrite(f: FileWrite & { abs: string }, path = f.path, abs = f.abs): void {
    if (f.base === undefined) return this.checkUnchanged(path, abs);
    const current = existsSync(abs) && statSync(abs).isFile() ? readFileSync(abs, "utf8") : undefined;
    if (current !== f.base) fail(`File ${path} changed while this edit was being made; run it again.`);
  }

  /**
   * Wraps a write the editor makes itself (ResourceSaver, scene save, ProjectSettings.save) with
   * the same session backup as `write`, then remembers the new bytes. `checkChanged: false` for
   * files the editor itself rewrites at any time (project.godot), where a change check would
   * refuse for no reason.
   */
  async viaEditor<T>(paths: string[], save: () => Promise<T>, checkChanged = true): Promise<T> {
    this.session.touch();
    const prepared = paths.map((path) => ({ path, abs: this.project.abs(path) }));
    if (checkChanged) for (const f of prepared) this.checkUnchanged(f.path, f.abs);
    for (const f of prepared) this.backup(f.path, f.abs);
    const result = await save();
    for (const f of prepared) {
      this.remember(f.path);
      if (existsSync(f.abs)) this.session.written.add(this.label(f.abs, f.path));
    }
    this.noteLeft(prepared);
    return result;
  }

  /**
   * Records a file the editor wrote by itself during a save (a loaded resource it saved too): backs
   * up `before`, its bytes before the save (null: it did not exist), then remembers the new bytes.
   */
  editorWrote(path: string, before: Buffer | null): void {
    const abs = this.project.abs(path);
    this.backup(path, abs, before);
    this.remember(path);
    this.session.written.add(this.label(abs, path));
    this.noteLeft([{ path, abs }]);
  }

  /** Deletes a file or a folder; every file in a folder gets the same checks as a single file. */
  async delete(path: string): Promise<void> {
    await this.deleteMany([path]);
  }

  /** Deletes files and folders together: every file under them is checked before any is deleted. */
  async deleteMany(paths: string[]): Promise<void> {
    this.session.touch();
    const targets = paths.map((path) => ({ path, abs: this.project.abs(path) }));
    for (const t of targets) if (!existsSync(t.abs)) fail(`File ${t.path} does not exist.`);
    const files = targets.flatMap((t) => filesUnder(t.path, t.abs));
    const check = () => files.forEach((f) => this.checkUnchanged(f.path, f.abs));
    check();
    for (const f of files) await this.beforeWrite(this.label(f.abs, f.path));
    await this.settle();
    for (const t of targets) this.backup(t.path, t.abs);
    this.keepDeleted(targets);
    const done: string[] = [];
    try {
      for (const t of targets) {
        await unlocked(t.path, () => rmSync(t.abs, { recursive: true }), check);
        this.forget(t.abs);
        this.session.written.add(this.label(t.abs, t.path));
        done.push(this.label(t.abs, t.path));
      }
    } finally {
      this.noteLeft(files);
      if (done.length) await this.afterWrite(done);
    }
  }

  /**
   * Brings back deleted files (a file with its .uid/.import, or a folder) as the newest delete
   * that removed each left them, as one write that this session can revert. Paths that exist again
   * are left alone.
   */
  async restore(paths: string[]): Promise<{ restored: string[]; kept: string[] }> {
    const picked = new Map<string, string>();
    const kept = new Set<string>();
    const folders: string[] = [];
    for (const path of paths) {
      // The file and its sidecars as one delete left them: an older .uid never joins newer bytes.
      const dir = this.deletionOf(path);
      if (!dir) continue;
      for (const p of [path, `${path}.uid`, `${path}.import`]) {
        const copy = join(dir, backupName(p));
        if (!existsSync(copy)) continue;
        folders.push(...emptyDirsUnder(p, copy).filter((f) => !existsSync(this.project.abs(f))));
        for (const f of filesUnder(p, copy)) {
          if (picked.has(f.path) || kept.has(f.path)) continue;
          if (existsSync(this.project.abs(f.path))) kept.add(f.path);
          else picked.set(f.path, f.abs);
        }
      }
    }
    if (!picked.size && !folders.length) {
      if (kept.size) fail(`${listed([...kept])} ${kept.size === 1 ? "exists" : "exist"} already; nothing to restore.`);
      fail(
        `No session deleted ${listed(paths)}; only files the server deleted can be restored (git restore for others).`,
      );
    }
    // Sidecars first, so the editor's scan never meets a restored file without its .uid.
    const files = [...picked].sort(([a], [b]) => Number(SIDECAR.test(b)) - Number(SIDECAR.test(a)));
    if (files.length) await this.writeMany(files.map(([path, copy]) => ({ path, content: readFileSync(copy) })));
    // Each folder made (and any missing folder above it) is backed up as new, so revert removes it.
    const made: Array<{ path: string; abs: string }> = [];
    for (const folder of folders) {
      const missing: string[] = [];
      for (
        let p = folder;
        p.length > "res://".length && !existsSync(this.project.abs(p));
        p = p.slice(0, p.lastIndexOf("/"))
      )
        missing.unshift(p);
      for (const path of missing) {
        const abs = this.project.abs(path);
        this.backup(path, abs);
        mkdirSync(abs);
        this.session.written.add(path);
        made.push({ path, abs });
      }
    }
    this.noteLeft(made);
    return { restored: [...picked.keys(), ...folders.map((f) => `${f}/`)].sort(), kept: [...kept].sort() };
  }

  /** Copies of file `path` as the sessions of this server first found it (their backups). */
  originals(path: string): string[] {
    return this.session.history
      .map((id) => join(this.project.mcpDir, "backup", id, "files", backupName(path)))
      .filter((copy) => existsSync(copy) && statSync(copy).isFile());
  }

  /** The files `path` (a file or folder) held when the newest delete that removed it ran, as copies. */
  deletedFiles(path: string): Array<{ path: string; abs: string }> {
    const dir = this.deletionOf(path);
    return dir ? filesUnder(path, join(dir, backupName(path))) : [];
  }

  /**
   * The folder of the newest delete that removed `path` (a file, or a folder or what it held). Each
   * delete has its own folder named by its time, so a later delete of a folder does not bring back
   * what an earlier one held, whichever session made them.
   */
  private deletionOf(path: string): string | undefined {
    const deletes = this.backupDirs().flatMap((dir) => {
      const root = join(dir, "deleted");
      return existsSync(root)
        ? readdirSync(root)
            .filter((name) => /^\d+$/.test(name))
            .map((name) => ({ at: Number(name), dir: join(root, name) }))
        : [];
    });
    return deletes.sort((a, b) => b.at - a.at).find((d) => existsSync(join(d.dir, backupName(path))))?.dir;
  }

  /** Session backup folders of this project, newest first. */
  private backupDirs(): string[] {
    const root = join(this.project.mcpDir, "backup");
    if (!existsSync(root)) return [];
    return readdirSync(root)
      .filter((name) => /^[\w-]+$/.test(name))
      .sort()
      .reverse()
      .map((name) => join(root, name));
  }

  /**
   * Copies what is about to be deleted under the session's deleted/<time>/ folder, so restore can
   * bring back exactly that (the backup keeps the file as the session found it, which may differ).
   */
  private keepDeleted(targets: Array<{ path: string; abs: string }>): void {
    const root = join(this.backupDir(), "deleted");
    let at = Date.now();
    while (existsSync(join(root, String(at)))) at++;
    const dir = join(root, String(at));
    // Folders too, empty ones included, so restore can bring them back.
    for (const t of targets) copyRecursive(t.abs, join(dir, backupName(this.label(t.abs, t.path))));
  }

  /**
   * Moves files and writes the reference edits that go with them as one change (edit paths are
   * the paths after the move). Everything is checked first. Sidecars are renamed before their
   * files and the editor hears about it all once at the end, so its scan never meets a moved
   * script without its .uid and gives it a new one. A failure puts back what was renamed and
   * rewritten.
   */
  async moveMany(
    moves: Array<{ from: string; to: string }>,
    edits: Array<FileWrite & { base: string }> = [],
  ): Promise<void> {
    this.session.touch();
    const pairs = moves
      .map((m) => ({ ...m, src: this.project.abs(m.from), dst: this.project.abs(m.to) }))
      .sort((a, b) => Number(SIDECAR.test(b.from)) - Number(SIDECAR.test(a.from)));
    const writes = edits.map((e) => ({ ...e, abs: this.project.abs(e.path) }));
    const ends = pairs.flatMap((p) => [
      { path: p.from, abs: p.src },
      { path: p.to, abs: p.dst },
    ]);
    const labels = (files: Array<{ path: string; abs: string }>) => files.map((f) => this.label(f.abs, f.path));
    for (const p of pairs) {
      if (!existsSync(p.src)) fail(`File ${p.from} does not exist.`);
      if (existsSync(p.dst)) fail(`${p.to} already exists; delete it first or pick another name.`);
      await this.beforeWrite(this.label(p.src, p.from));
    }
    for (const w of writes) {
      const moved = pairs.find((p) => p.dst === w.abs);
      const [path, abs] = moved ? [moved.from, moved.src] : [w.path, w.abs];
      this.checkWrite(w, path, abs);
      await this.beforeWrite(this.label(abs, path));
    }
    for (const p of pairs) {
      this.backup(p.from, p.src);
      this.backup(p.to, p.dst);
    }
    for (const w of writes) this.backup(w.path, w.abs);
    const renamed: typeof pairs = [];
    const written: typeof writes = [];
    const made: string[] = [];
    try {
      for (const p of pairs) {
        const dir = mkdirSync(dirname(p.dst), { recursive: true });
        if (dir) made.push(dir);
        await unlocked(
          p.from,
          () => renameSync(p.src, p.dst),
          () => {
            if (existsSync(p.dst))
              fail(`${p.to} appeared while ${p.from} was locked; delete it first or pick another name.`);
          },
        );
        renamed.push(p);
      }
      for (const w of writes) {
        await this.replace(w);
        written.push(w);
      }
    } catch (error) {
      const stuck: string[] = [];
      const undo = (path: string, step: () => void) => {
        try {
          step();
        } catch {
          stuck.push(path);
        }
      };
      for (const w of written.reverse()) undo(w.path, () => writeFileSync(w.abs, w.base));
      for (const p of renamed.reverse()) undo(p.to, () => renameSync(p.dst, p.src));
      for (const dir of made.reverse()) undo(this.project.res(dir), () => removeEmptyDirs(dir));
      for (const w of written) this.remember(w.path);
      if (renamed.length) await this.afterWrite(labels(ends));
      const message = (error as Error).message;
      if (stuck.length) fail(`${message} Putting the move back failed for ${listed(stuck)}; check those files.`);
      fail(`${message} Nothing was moved.`);
    }
    // What the agent knew about a moved file is still true of it at its new path.
    for (const p of pairs) {
      const known = this.hashes.get(p.src);
      this.hashes.delete(p.src);
      if (known !== undefined && !written.some((w) => w.abs === p.dst)) this.hashes.set(p.dst, known);
    }
    const changed = labels([...ends, ...writes]);
    for (const label of changed) this.session.written.add(label);
    this.noteLeft([...ends, ...writes]);
    await this.afterWrite([...new Set(changed)]);
  }

  private checkUnchanged(path: string, abs: string): void {
    const known = this.hashes.get(abs);
    if (known === undefined) return;
    const current = fileHash(abs) ?? "missing";
    if (current !== known) {
      fail(`File ${path} changed since you read it; read it again before writing.`);
    }
  }

  /** Forgets what was read at a path and below it. */
  private forget(abs: string): void {
    for (const known of this.hashes.keys()) if (known === abs || known.startsWith(abs + sep)) this.hashes.delete(known);
  }

  private label(abs: string, path: string): string {
    return path.startsWith("user://") ? path : this.project.res(abs);
  }

  private backupDir(session = this.session.current()): string {
    // Session ids are folder names under backup/; anything else could point revert outside it.
    if (!/^[\w-]+$/.test(session))
      fail(`"${session}" is not a session id; call godot_session {action: "revert"} without one.`);
    return join(this.project.mcpDir, "backup", session);
  }

  /**
   * Copies the original once per session (the earliest original wins); records files that did not
   * exist yet. A folder is backed up file by file, so it never overlaps a file backed up earlier.
   * `content`: what the file held before (null: nothing), when it has changed on disk already.
   */
  private backup(path: string, abs: string, content?: Buffer | null): void {
    const dir = this.backupDir();
    const manifestPath = join(dir, "manifest.json");
    const manifest: BackupEntry[] = existsSync(manifestPath) ? readManifest(manifestPath) : [];
    const add = (p: string, a: string): void => {
      const label = this.label(a, p);
      if (manifest.some((e) => e.path === label)) return;
      const target = join(dir, "files", backupName(label));
      if (content !== undefined) {
        if (content) {
          mkdirSync(dirname(target), { recursive: true });
          writeFileSync(target, content);
        }
        manifest.push({ path: label, existed: content !== null });
        return;
      }
      const existed = existsSync(a);
      if (existed && statSync(a).isDirectory()) {
        manifest.push({ path: label, existed, dir: true });
        for (const name of readdirSync(a)) add(`${p.replace(/\/$/, "")}/${name}`, join(a, name));
        return;
      }
      // A .uid/.import already there for a file that does not exist yet is not Godot's doing; keep it.
      if (!existed && !SIDECAR.test(label))
        for (const side of [".uid", ".import"]) if (existsSync(a + side)) add(p + side, a + side);
      if (existed) {
        mkdirSync(dirname(target), { recursive: true });
        copyFileSync(a, target);
      }
      manifest.push({ path: label, existed });
    };
    add(path, abs);
    mkdirSync(dir, { recursive: true });
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 1));
  }

  /** Records what the session left at these paths, so revert can tell when someone changed them since. */
  private noteLeft(files: Array<{ path: string; abs: string }>): void {
    this.updateManifest((manifest) => {
      for (const f of files) {
        const entry = manifest.find((e) => e.path === this.label(f.abs, f.path));
        if (entry && !entry.dir) entry.left = treeHash(f.abs);
      }
    });
  }

  /** Marks scenes the editor saved along with edits this session may not have made (files.gd edited_by_others). */
  savedWithOthers(paths: string[]): void {
    this.updateManifest((manifest) => {
      for (const entry of manifest) if (paths.includes(entry.path)) entry.others = true;
    });
  }

  private updateManifest(change: (manifest: BackupEntry[]) => void): void {
    const manifestPath = join(this.backupDir(), "manifest.json");
    if (!existsSync(manifestPath)) return;
    const manifest = readManifest(manifestPath);
    change(manifest);
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 1));
  }

  /** Newest session folder on disk, so a new server process can revert an earlier session. */
  private latestBackup(): string | undefined {
    const root = join(this.project.mcpDir, "backup");
    return existsSync(root) ? readdirSync(root).sort().at(-1) : undefined;
  }

  /**
   * Restores every file backed up in a session (default: the current one). Refuses while one of
   * them is an open scene with unsaved changes, and, unless `force`, when one changed after the
   * session last wrote it or is a scene saved with edits the session may not have made (the
   * developer's work).
   */
  async revert(session?: string, force = false): Promise<{ session: string; restored: string[]; removed: string[] }> {
    session ??= this.session.active ? this.session.id : (this.session.history.at(-1) ?? this.latestBackup());
    if (!session) fail("No session has backed up files in this project; nothing to revert.");
    const dir = this.backupDir(session);
    const manifestPath = join(dir, "manifest.json");
    if (!existsSync(manifestPath)) fail(`Session ${session} has no file backups; nothing to revert.`);
    const manifest = readManifest(manifestPath);
    await this.settle();
    const known = new Set(manifest.map((e) => e.path));
    const unsaved = (await this.unsavedScenes()).filter((path) => known.has(path));
    if (unsaved.length) {
      fail(
        `${listed(unsaved)} ${unsaved.length === 1 ? "is" : "are"} open in the editor with unsaved changes; save or undo them there, then revert again.`,
      );
    }
    // Godot keeps .uid/.import files up to date by itself; a change there is not someone's work.
    const changed = manifest.filter(
      (e) => e.left !== undefined && !SIDECAR.test(e.path) && treeHash(this.project.abs(e.path)) !== e.left,
    );
    if (changed.length && !force) {
      const one = changed.length === 1;
      fail(
        `${listed(changed.map((e) => e.path))} changed after this session wrote ${one ? "it" : "them"}; revert with force: true to discard ${one ? "that change" : "those changes"} too.`,
      );
    }
    const mixed = manifest.filter((e) => e.others).map((e) => e.path);
    if (mixed.length && !force) {
      fail(
        `${listed(mixed)} ${mixed.length === 1 ? "was" : "were"} saved with edits this session may not have made; revert with force: true to discard those too.`,
      );
    }
    // Godot makes the .uid/.import of a new file itself: one first backed up after its file was created is new too.
    const createdAt = new Map(manifest.flatMap((e, i) => (e.existed ? [] : [[e.path, i] as const])));
    const isNew = (e: BackupEntry, i: number) => !e.existed || (createdAt.get(e.path.replace(SIDECAR, "")) ?? i) < i;
    const restored: string[] = [];
    const removed: string[] = [];
    for (const [i, entry] of manifest.entries()) {
      const abs = this.project.abs(entry.path);
      if (entry.dir) {
        if (existsSync(abs) && !statSync(abs).isDirectory()) await unlocked(entry.path, () => rmSync(abs));
        mkdirSync(abs, { recursive: true });
        restored.push(entry.path);
        continue;
      }
      if (existsSync(abs)) await unlocked(entry.path, () => rmSync(abs, { recursive: true }));
      if (!isNew(entry, i)) {
        mkdirSync(dirname(abs), { recursive: true });
        copyRecursive(join(dir, "files", backupName(entry.path)), abs);
        restored.push(entry.path);
      } else {
        removed.push(entry.path);
        // Sidecars Godot made for a created file after the session last touched it.
        for (const side of SIDECAR.test(entry.path) ? [] : [`${entry.path}.uid`, `${entry.path}.import`]) {
          const sideAbs = this.project.abs(side);
          if (known.has(side) || !existsSync(sideAbs)) continue;
          await unlocked(side, () => rmSync(sideAbs, { recursive: true }));
          removed.push(side);
          this.remember(side);
        }
      }
      this.remember(entry.path);
    }
    await unlocked(`the backup of session ${session}`, () => rmSync(dir, { recursive: true }));
    await this.afterWrite([...restored, ...removed]);
    return { session, restored, removed };
  }
}

function readManifest(manifestPath: string): BackupEntry[] {
  const manifest: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
  const valid = (e: unknown): e is BackupEntry =>
    typeof e === "object" &&
    e !== null &&
    typeof (e as BackupEntry).path === "string" &&
    /^(res|user):\/\//.test((e as BackupEntry).path) &&
    typeof (e as BackupEntry).existed === "boolean";
  if (!Array.isArray(manifest) || !manifest.every(valid))
    fail(`${manifestPath} is not a session backup manifest; delete that folder by hand if it is not needed.`);
  return manifest;
}
