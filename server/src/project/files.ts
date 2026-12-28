import { randomBytes } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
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
import { BACKUP_DAYS, DAY, OLD_BACKUP_DAYS, sessionTime, VERSION_FILE } from "./storage.ts";
import { VERSION } from "../version.ts";

export interface BackupEntry {
  /** res:// or user:// path. */
  path: string;
  /** False when the file did not exist before the session touched it (revert deletes it). */
  existed: boolean;
  /** A deleted folder; its files have entries of their own, so revert only recreates it. */
  dir?: boolean;
  /** Hash of what the session left at the path ("missing" once deleted): revert keeps later changes. */
  left?: string;
  /** A scene or script saved through the editor with edits this session may not have made. */
  others?: boolean;
}

export interface EditorSaveOptions<T> {
  verifiedByCaller?: boolean;
  reported?: (result: T) => string[];
  scriptTabs?: string[];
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

const EXPIRY = `Cleanup removes backups after ${BACKUP_DAYS} days, or ${OLD_BACKUP_DAYS} when another version made them.`;

/**
 * The only way the server writes project files. Remembers what the agent read so external changes
 * are never clobbered, and backs up originals once per session so they can be reverted.
 */
export class SafeFiles {
  private hashes = new Map<string, string | null>();
  /** Temporary files by absolute path, with the number of launches still using each. */
  private temporary = new Map<string, number>();
  /** Hook run before every write or delete; throws to block (used for open dirty scenes). */
  beforeWrite: (resPath: string) => Promise<void> = async () => {};
  /** Hook run before scripts get a new text or go away; throws while the open editor could lose work over it. */
  beforeScripts: (resPaths: string[]) => Promise<void> = async () => {};
  /** Hook run after files changed so the editor picks them up. */
  afterWrite: (resPaths: string[], reverting?: boolean) => Promise<void> = async () => {};
  /** Hook run before files are deleted: lets a running editor scan finish writing .uid files. */
  settle: () => Promise<void> = async () => {};
  /** Revert must not replace unsaved work in the editor. */
  unsavedScenes: () => Promise<string[]> = async () => [];
  unsavedResources: (paths: string[]) => Promise<string[]> = async () => [];
  unsavedScripts: () => Promise<string[]> = async () => [];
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

  /** An internal read to prepare an edit must not acknowledge an outside change for the agent. */
  readForEdit(path: string): string {
    return this.readBytesForEdit(path).toString("utf8");
  }

  readBytesForEdit(path: string): Buffer {
    this.checkUnchanged(path, this.project.abs(path));
    return this.readBytes(path);
  }

  readBytes(path: string): Buffer {
    const abs = this.project.abs(path);
    if (!existsSync(abs)) fail(`File ${path} does not exist.`);
    const bytes = readFileSync(abs);
    this.hashes.set(abs, hash(bytes));
    return bytes;
  }

  /** A stale read keeps the last verified hash. If it was the first read, block writes until verified. */
  readInEditor(path: string, digest: string | null): void {
    const abs = this.project.abs(path);
    if (digest !== null || !this.hashes.has(abs)) this.hashes.set(abs, digest);
  }

  /** Marks the current on-disk state as seen, e.g. after the editor wrote the file for us. */
  remember(path: string): void {
    const abs = this.project.abs(path);
    const current = fileHash(abs);
    if (current) this.hashes.set(abs, current);
    else this.hashes.delete(abs);
    if (!path.startsWith("user://")) this.seen([abs]);
  }

  /** Refuse unwritable targets before an edit changes the live resource or clears a dirty flag. */
  checkEditorWrite(paths: string[], checkChanged = false): void {
    const checked = new Set<string>();
    for (const path of paths) {
      const abs = this.project.abs(path);
      if (checkChanged) this.checkUnchanged(path, abs, true);
      const dir = dirname(abs);
      // Save As and resource creation make missing folders after validating their input.
      if (!existsSync(dir)) continue;
      try {
        if (existsSync(abs)) closeSync(openSync(abs, "r+"));
        // Godot saves through a temporary sibling. A writable file alone is insufficient,
        // and access(W_OK) does not check Windows directory ACLs.
        if (!checked.has(dir)) {
          const tmp = join(dir, ".mcp-" + randomBytes(8).toString("hex") + ".tmp");
          closeSync(openSync(tmp, "wx"));
          rmSync(tmp);
          checked.add(dir);
        }
      } catch {
        fail(`Before saving ${path}, check write permissions on the file and its folder.`);
      }
    }
  }

  /** Godot can report success when the final rename failed, even for a byte-identical save. */
  prepareEditorSave(paths: string[], required = paths): (path: string) => boolean {
    this.checkEditorWrite(required);
    const stamp = (path: string) => {
      const file = statSync(this.project.abs(path), { bigint: true, throwIfNoEntry: false });
      return file && file.size > 0n ? `${file.ino}:${file.mtimeNs}` : undefined;
    };
    const before = new Map(paths.map((path) => [path, stamp(path)]));
    return (path) => {
      const after = stamp(path);
      return before.has(path) && !!after && after !== before.get(path);
    };
  }

  /**
   * Puts a launch-only file in the project until the returned function is called. Launches share a
   * file with the same content, also one a killed server left behind; the last one deletes it. The
   * project's own file is never replaced.
   */
  async addTemporary(path: string, content: string): Promise<() => void> {
    const abs = this.project.abs(path);
    await unlocked(path, () => {
      try {
        writeFileSync(abs, content, { flag: "wx" });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        if (readFileSync(abs, "utf8") !== content)
          fail(`${path} already exists; use headless or a normal window instead of background.`);
      }
      this.temporary.set(abs, (this.temporary.get(abs) ?? 0) + 1);
    });
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.temporary.set(abs, this.temporary.get(abs)! - 1);
      // Nothing waits for this: the game runs by now, and a file left behind serves the next launch.
      unlocked(path, () => {
        if (!this.temporary.get(abs) && existsSync(abs) && readFileSync(abs, "utf8") === content) rmSync(abs);
      }).catch((error: Error) =>
        process.stderr.write(`[godot-mcp] ${path} stays until the next background run: ${error.message}\n`),
      );
    };
  }

  async write(path: string, content: string | Buffer): Promise<void> {
    await this.writeMany([{ path, content }]);
  }

  /**
   * Writes several files after checking all of them, so a refused write changes nothing. A failure
   * part way (a lock, a folder that cannot be made) puts back the files already written. Without
   * `refresh` the editor is not told: the caller does that.
   */
  async writeMany(files: FileWrite[], refresh = true): Promise<void> {
    this.session.touch();
    const prepared = files.map((f) => ({ ...f, abs: this.project.abs(f.path) }));
    for (const f of prepared) {
      if (existsSync(f.abs) && statSync(f.abs).isDirectory()) fail(`${f.path} is a folder; choose a file to write.`);
      this.checkWrite(f);
      await this.beforeWrite(this.label(f.abs, f.path));
    }
    await this.checkScripts(prepared.map((f) => this.label(f.abs, f.path)));
    const manifestPath = join(this.backupDir(), "manifest.json");
    const manifest = existsSync(manifestPath) ? readFileSync(manifestPath) : null;
    const done: Written[] = [];
    try {
      this.backup(prepared);
      for (const f of prepared) {
        const label = this.label(f.abs, f.path);
        const prior = {
          before: existsSync(f.abs) ? readFileSync(f.abs) : null,
          known: this.hashes.get(f.abs),
          listed: this.session.written.has(label),
        };
        const made = await this.replace(f);
        done.push({ ...f, ...prior, label, made, wrote: this.hashes.get(f.abs)! });
        this.session.written.add(label);
      }
    } catch (error) {
      await this.rollBack(done, manifestPath, manifest, error as Error);
    }
    this.noteLeft(prepared);
    if (refresh) await this.afterWrite(prepared.map((f) => this.label(f.abs, f.path)));
    else this.seen(prepared.map((f) => f.abs));
  }

  /**
   * Undoes the files a failed writeMany wrote, newest first: each that still holds what the call
   * wrote gets its old bytes back (or is deleted if the call created it). One changed since (a
   * developer's edit) is left as it is and named. Then fails with the original error.
   */
  private async rollBack(done: Written[], manifestPath: string, manifest: Buffer | null, error: Error): Promise<never> {
    const kept: string[] = [];
    for (const w of done.reverse()) {
      try {
        if (fileHash(w.abs) !== w.wrote) {
          kept.push(w.label);
          continue;
        }
        if (w.before === null) {
          await unlocked(w.path, () => rmSync(w.abs));
          if (w.made) removeEmptyDirs(w.made);
        } else {
          const tmp = `${w.abs}.${randomBytes(4).toString("hex")}.mcp-tmp`;
          writeFileSync(tmp, w.before, { flag: "wx" });
          await unlocked(w.path, () => renameSync(tmp, w.abs)).catch((e: unknown) => {
            rmSync(tmp, { force: true });
            throw e;
          });
        }
      } catch {
        kept.push(w.label);
        continue;
      }
      if (w.known === undefined) this.hashes.delete(w.abs);
      else this.hashes.set(w.abs, w.known);
      if (!w.listed) this.session.written.delete(w.label);
      if (!w.label.startsWith("user://")) this.seen([w.abs]);
    }
    // The backups this call added would make revert report files it never changed.
    if (!kept.length) {
      if (manifest) writeFileSync(manifestPath, manifest);
      else rmSync(manifestPath, { force: true });
    }
    const message = error.message.replace(/\.?$/, ".");
    if (!kept.length) fail(`${message} Nothing was changed.`);
    fail(`${message} Could not roll back ${listed(kept)}; check for edits or locked files.`);
  }

  /** Writes one checked file through a fresh temporary name and remembers what it holds now. Returns the first folder it made. */
  private async replace(f: FileWrite & { abs: string }): Promise<string | undefined> {
    const made = mkdirSync(dirname(f.abs), { recursive: true });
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
      if (made) removeEmptyDirs(made);
      throw error;
    }
    this.hashes.set(f.abs, hash(readFileSync(f.abs)));
    return made;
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
   * Back up possible writes before calling Godot. A save can report a subset of those paths.
   * Skip the hash check when Godot owns it (open scenes) or rewrites the file itself (project.godot).
   */
  async viaEditor<T>(
    paths: string[],
    save: () => Promise<T>,
    checkChanged: boolean | ((path: string) => boolean) = true,
    options: EditorSaveOptions<T> = {},
  ): Promise<T> {
    this.session.touch();
    const prepared = [...new Set(paths)].map((path) => ({ path, abs: this.project.abs(path) }));
    for (const f of prepared) {
      if (existsSync(f.abs) && statSync(f.abs).isDirectory()) fail(`${f.path} is a folder; choose a file to save.`);
      if (typeof checkChanged === "function" ? checkChanged(f.path) : checkChanged)
        this.checkUnchanged(f.path, f.abs, true);
    }
    // Scene saves check their dirty tabs separately. Reimport can leave a sidecar untouched.
    const expected = options.verifiedByCaller ? [] : paths.filter((path) => !/\.(tscn|scn|import)$/i.test(path));
    const wrote = this.prepareEditorSave(expected);
    const added = this.backup(prepared);
    const backups = prepared.map((f, i) => ({ ...f, hash: fileHash(f.abs), added: added[i]! }));
    let reached = new Set<string>();
    try {
      const result = await save();
      const missed = expected.filter((path) => !wrote(path));
      if (missed.length) fail(`Godot did not write ${listed(missed)}; check the Output panel and retry.`);
      reached = new Set(options.reported?.(result) ?? paths);
      return result;
    } finally {
      // ResourceSaver can finish some files before another fails. Keep those writes revertible
      // without claiming the paths it never reached.
      const written = [];
      const unused = new Set<string>();
      for (const f of backups) {
        // Godot can rewrite even clean tabs. Revert must not claim identical files.
        if ((!reached.has(f.path) || /\.(tscn|scn|gd)$/i.test(f.path)) && fileHash(f.abs) === f.hash) {
          if (reached.has(f.path)) this.remember(f.path);
          for (const path of f.added) unused.add(path);
          continue;
        }
        this.remember(f.path);
        if (existsSync(f.abs)) this.session.written.add(this.label(f.abs, f.path));
        written.push(f);
      }
      this.noteLeft(written, unused);
      // The editor flushes developer typing on scene saves, Play and shutdown, even if
      // another file fails later in the same operation.
      const scripts = written.filter((f) => options.scriptTabs?.includes(f.path)).map((f) => f.path);
      if (scripts.length) this.savedWithOthers(scripts);
      // copyFileSync preserves read-only flags. An unlisted copy would block the next backup.
      for (const path of unused) rmSync(join(this.backupDir(), "files", backupName(path)), { force: true });
    }
  }

  /**
   * Records an additional resource the editor saved, or a batch of newly created files.
   * `before` holds the resource's old bytes (null for new files).
   */
  editorWrote(paths: string[], before: Buffer | null): void {
    const files = paths.map((path) => ({ path, abs: this.project.abs(path) }));
    this.backup(files, before);
    for (const { path, abs } of files) {
      this.remember(path);
      this.session.written.add(this.label(abs, path));
    }
    this.noteLeft(files);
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
    await this.checkScripts(files.map((f) => this.label(f.abs, f.path)));
    await this.settle();
    this.backup(targets);
    this.keepDeleted(targets);
    const done: string[] = [];
    try {
      for (const t of targets) {
        await unlocked(t.path, () => rmSync(t.abs, { recursive: true }), check);
        this.forget(t.abs);
        this.session.written.add(this.label(t.abs, t.path));
        done.push(this.label(t.abs, t.path));
      }
      // A deleted folder is one written path, but the session sees each of its files missing.
      this.seen(files.filter((f) => !f.path.startsWith("user://")).map((f) => f.abs));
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
        `No session backup holds a deleted ${listed(paths)}; restore it with git if the server did not delete it. ${EXPIRY}`,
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
        this.backup([{ path, abs }]);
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
    // A loaded script follows a move, so only those that also get a new text matter here.
    await this.checkScripts(writes.map((w) => pairs.find((p) => p.dst === w.abs)?.from ?? w.path));
    this.backup([...ends, ...writes]);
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

  private async checkScripts(paths: string[]): Promise<void> {
    const scripts = paths.filter((path) => /\.gd$/i.test(path));
    if (scripts.length) await this.beforeScripts(scripts);
  }

  private checkUnchanged(path: string, abs: string, editor = false): void {
    const known = this.hashes.get(abs);
    if (known === undefined) return;
    const current = fileHash(abs) ?? "missing";
    if (current !== known) {
      if (known === null || (editor && /\.(tres|res)$/i.test(path))) {
        const reason = known === null ? "differs from disk" : "changed since you read it";
        fail(
          `${path} ${reason}; use godot_resource read {reload: true, discard: true} to keep the file or save {overwrite: true} to keep the editor copy.`,
        );
      }
      fail(`File ${path} changed since you read it; read it again with godot_files read before writing.`);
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
   * Copies each original once per session (the earliest original wins); records files that did not
   * exist yet. A folder is backed up file by file, so it never overlaps a file backed up earlier.
   * `content`: what the files held before (null: nothing), when they have changed on disk already.
   * Returns for each file only the paths this call added to the manifest, which it writes once.
   */
  private backup(files: Array<{ path: string; abs: string }>, content?: Buffer | null): string[][] {
    const dir = this.backupDir();
    const manifestPath = join(dir, "manifest.json");
    const manifest: BackupEntry[] = existsSync(manifestPath) ? readManifest(manifestPath) : [];
    const known = new Set(manifest.map((e) => e.path));
    const add = (p: string, a: string): void => {
      const label = this.label(a, p);
      if (known.has(label)) return;
      known.add(label);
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
    const added = files.map((f) => {
      const start = manifest.length;
      add(f.path, f.abs);
      return manifest.slice(start).map((entry) => entry.path);
    });
    mkdirSync(dir, { recursive: true });
    // Beside the manifest, whose format earlier versions read too. Cleanup keeps ours for longer.
    if (!existsSync(manifestPath)) writeFileSync(join(dir, VERSION_FILE), VERSION);
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 1));
    return added;
  }

  /** Records what the session left at these paths, so revert can tell when someone changed them since. */
  private noteLeft(files: Array<{ path: string; abs: string }>, unused?: Set<string>): void {
    this.updateManifest((manifest) => {
      if (unused?.size) {
        for (let i = manifest.length - 1; i >= 0; i--) {
          if (unused.has(manifest[i]!.path)) manifest.splice(i, 1);
        }
      }
      const entries = new Map(manifest.map((e) => [e.path, e]));
      for (const f of files) {
        const entry = entries.get(this.label(f.abs, f.path));
        if (entry && !entry.dir) entry.left = treeHash(f.abs);
      }
    });
  }

  /** Marks files the editor saved along with edits this session may not have made. */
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

  /** Newest session folder on disk, also of another server process. */
  private latestBackup(): string | undefined {
    const root = join(this.project.mcpDir, "backup");
    return existsSync(root) ? readdirSync(root).sort().at(-1) : undefined;
  }

  /**
   * Restores every file backed up in a session (default: this process's newest). Refuses while one of
   * them is an open scene with unsaved changes, and, unless `force`, when one changed after the
   * session last wrote it or was saved with edits the session may not have made (the
   * developer's work).
   */
  async revert(session?: string, force = false): Promise<{ session: string; restored: string[]; removed: string[] }> {
    session ??= this.session.active ? this.session.id : this.session.history.at(-1);
    if (!session) {
      const latest = this.latestBackup();
      if (!latest) fail("No session has backed up files in this project; nothing to revert.");
      const manifest = join(this.backupDir(latest), "manifest.json");
      const paths = existsSync(manifest) ? readManifest(manifest).map((e) => e.path) : [];
      // Another agent may have made it, perhaps while it is still at work.
      fail(
        `This connection has changed nothing to revert; if the project's newest session is your work, pass session: "${latest}"${paths.length ? ` (${listed(paths)})` : ""}.`,
      );
    }
    const dir = this.backupDir(session);
    const manifestPath = join(dir, "manifest.json");
    if (!existsSync(manifestPath)) {
      const old = (sessionTime(session) ?? Infinity) < Date.now() - OLD_BACKUP_DAYS * DAY;
      fail(`Session ${session} has no file backups; ${old ? `use git instead. ${EXPIRY}` : "nothing to revert."}`);
    }
    const manifest = readManifest(manifestPath);
    // Another server may clean up at any moment; it leaves backups used since it looked, and new ones.
    const now = new Date();
    utimesSync(manifestPath, now, now);
    await this.settle();
    const known = new Set(manifest.map((e) => e.path));
    const scripts = manifest.some((e) => /\.gd$/i.test(e.path)) ? await this.unsavedScripts() : [];
    const files = manifest.map((e) => e.path).filter((path) => /\.(tres|res)$/i.test(path));
    const resources = files.length ? await this.unsavedResources(files) : [];
    const unsaved = [...(await this.unsavedScenes()), ...scripts, ...resources].filter((path) => known.has(path));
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
    // Checked before anything changes: the loop removes each file before it copies the original back.
    const lost = manifest.filter(
      (e, i) => !e.dir && !isNew(e, i) && !existsSync(join(dir, "files", backupName(e.path))),
    );
    if (lost.length)
      fail(
        `The backup of session ${session} no longer holds ${listed(lost.map((e) => e.path))}; restore from git instead. Nothing was reverted.`,
      );
    await this.checkScripts(manifest.map((e) => e.path));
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
        const backup = join(dir, "files", backupName(entry.path));
        copyRecursive(backup, abs);
        // On Linux the restored copy gets a fresh timestamp. Godot sees a newer project.godot
        // as an outside change even after project.reload has applied the restored settings.
        if (entry.path === "res://project.godot") {
          const { atime, mtime } = statSync(backup);
          utimesSync(abs, atime, mtime);
        }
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
    await this.afterWrite([...restored, ...removed], true);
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

/** A file writeMany wrote, with what it takes to put it back. */
interface Written {
  path: string;
  abs: string;
  label: string;
  /** Its bytes before the call (null: it did not exist). */
  before: Buffer | null;
  /** Its hash as the agent last read it, before the call. */
  known: string | null | undefined;
  /** Already in session.written before the call. */
  listed: boolean;
  /** Hash of the bytes the call wrote. */
  wrote: string;
  /** The first folder the call made for it. */
  made: string | undefined;
}
