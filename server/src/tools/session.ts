import { z } from "zod";
import { defineTool } from "./registry.ts";

export default defineTool({
  name: "godot_session",
  toolset: "core",
  summary:
    "Your working session in the editor (indicator, finish toast, file backups). It starts by itself and ends after idle_seconds.",
  actions: {
    status: {
      desc: "Session id, age, files written (also by earlier sessions of this server), pause state, and what the editor shows.",
      params: {},
      run: async (_args, ctx) => ({
        session: ctx.session.active ? ctx.session.id : null,
        seconds: ctx.session.active ? Math.round((Date.now() - ctx.session.startedAt) / 1000) : 0,
        files: [...ctx.session.written],
        ...(ctx.session.earlier() ? { earlier: ctx.session.earlier() } : {}),
        paused: ctx.paused,
        // Asking the editor would itself count as activity; only report it when already connected.
        editor: ctx.editor.connected ? await ctx.editor.call("session.state").catch(() => null) : null,
      }),
    },
    end: {
      desc: "End the session now: input it holds or blocks in games is let go, and the editor shows the finish toast. Lists its files and those of earlier sessions of this server (each ends after idle_seconds).",
      // A session that already ended (idle) still reports the sessions before it.
      params: {},
      run: async (_args, ctx) =>
        (await ctx.session.end("explicit")) ?? {
          session: null,
          ...(ctx.session.earlier() ? { earlier: ctx.session.earlier() } : {}),
        },
    },
    revert: {
      desc: "Restore every file this session (or the given one, e.g. an earlier one from status) wrote or deleted, from .godot/mcp/backup. Refuses files changed since the session wrote them unless force.",
      params: {
        session: z.string().optional(),
        force: z.boolean().optional().describe("Also discard changes made after the session wrote a file"),
      },
      edits: true,
      run: async ({ session, force }: { session?: string; force?: boolean }, ctx) => ctx.files.revert(session, force),
    },
  },
});
