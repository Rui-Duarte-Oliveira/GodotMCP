import { z } from "zod";
import { defineTool } from "./registry.ts";

export default defineTool({
  name: "godot_session",
  toolset: "core",
  summary:
    "Your working session in the editor (indicator, finish toast, file backups). It starts by itself and ends after idle_seconds.",
  actions: {
    status: {
      desc: "Session ID, age, pause state and editor status. files lists paths written or removed, including both ends of a move, for this and earlier sessions. outside lists changes the server did not back up and cannot revert.",
      params: {},
      run: async (_args, ctx) => ({
        session: ctx.session.active ? ctx.session.id : null,
        seconds: ctx.session.active ? Math.round((Date.now() - ctx.session.startedAt) / 1000) : 0,
        files: [...ctx.session.written],
        ...ctx.session.outside(),
        ...(ctx.session.earlier() ? { earlier: ctx.session.earlier() } : {}),
        paused: ctx.paused,
        // Asking the editor would itself count as activity; only report it when already connected.
        editor: ctx.editor.connected ? await ctx.editor.call("session.state").catch(() => null) : null,
      }),
    },
    end: {
      desc: "Release held or blocked input and show the finish toast. Lists session files, outside edits and file counts for earlier sessions.",
      // A session that already ended (idle) still reports the sessions before it.
      params: {},
      run: async (_args, ctx) => {
        const ended = await ctx.session.end("explicit");
        if (ended) return ended;
        const earlier = ctx.session.earlierCounts();
        return { session: null, ...(earlier ? { earlier } : {}) };
      },
    },
    revert: {
      desc: "Restore every file this session (or the given one, e.g. an earlier one from status) wrote or deleted, from .godot/mcp/backup. Refuses files changed since the session wrote them unless force.",
      params: {
        session: z.string().optional(),
        force: z.boolean().optional().describe("Also discard changes made after the session wrote a file"),
      },
      edits: true,
      run: async ({ session, force }, ctx) => ctx.files.revert(session, force),
    },
  },
});
