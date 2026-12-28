import { z } from "zod";
import { cleanup, usage } from "../project/storage.ts";
import { defineTool } from "./registry.ts";

export default defineTool({
  name: "godot_session",
  toolset: "core",
  summary:
    "Your working session in the editor (indicator, finish toast, file backups). It starts by itself and ends after idle_seconds.",
  actions: {
    status: {
      desc: "Counts and paths, unbacked outside changes first: scripts, scenes, resources, data files and project.godot created, changed or deleted outside the server, not imported assets such as images. Large lists show examples and folder counts. earlier_outside and earlier list paths or counts by session, newest first. Use paths for full detail.",
      params: { offset: z.number().int().nonnegative().optional().describe("Start in earlier sessions") },
      run: async ({ offset }, ctx) => ({
        ...ctx.session.report(false, offset),
        seconds: ctx.session.active ? Math.round((Date.now() - ctx.session.startedAt) / 1000) : 0,
        paused: ctx.paused,
        // Asking the editor would itself count as activity; only report it when already connected.
        editor: ctx.editor.connected ? await ctx.editor.call("session.state", {}, 5000).catch(() => null) : null,
      }),
    },
    paths: {
      desc: "Page all written files or unbacked outside changes by session ID, including ended sessions in this connection.",
      params: {
        session: z.string().min(1),
        kind: z.enum(["files", "outside"]),
        offset: z.number().int().nonnegative().optional(),
        limit: z.number().int().positive().optional(),
      },
      run: async ({ session, kind, offset, limit }, ctx) => ctx.session.paths(session, kind, offset ?? 0, limit ?? 30),
    },
    end: {
      desc: "Release held or blocked input and show the finish toast. Lists session files and outside edits, also those of earlier sessions, and their file counts.",
      // A session that already ended (idle) still reports the sessions before it.
      params: {},
      run: async (_args, ctx) => {
        const ended = await ctx.session.end("explicit");
        return ended ?? ctx.session.report(true);
      },
    },
    usage: {
      desc: "Read-only .godot/mcp disk usage by category (regular files and bytes).",
      params: {},
      run: async (_, ctx) => usage(ctx),
    },
    cleanup: {
      desc: "Preview what the automatic cleanup removes once per connection: captures older than days, then the oldest until the rest fit max_mb, and session backups after 30 days (15 if another version made them; days and max_mb do not affect backups). apply:true deletes them. Keeps your own sessions, the 10 newest others, captures of the last day (unless days is less), named input, unknown files and other live servers' captures.",
      params: {
        days: z.number().nonnegative().optional().describe("Captures only, default 7"),
        max_mb: z.number().nonnegative().optional().describe("Limit for removable captures in MiB, default 256"),
        apply: z.boolean().optional(),
      },
      edits: true,
      run: async (args, ctx) => cleanup(ctx, args),
    },
    revert: {
      desc: "Restore every file this session (or the given one) wrote or deleted, from .godot/mcp/backup. A new connection must pass session. Refuses files changed since the session wrote them, or saved with someone else's edits, unless force.",
      params: {
        session: z.string().optional(),
        force: z.boolean().optional().describe("Also discard changes the session did not make"),
      },
      edits: true,
      run: async ({ session, force }, ctx) => ctx.files.revert(session, force),
    },
  },
});
