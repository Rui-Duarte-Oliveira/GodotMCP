import { z } from "zod";
import * as u from "../project/uids.ts";
import { defineTool } from "./registry.ts";

export default defineTool({
  name: "godot_uid",
  toolset: "project",
  summary: "uid:// IDs: resolve uid<->path, health check of .uid sidecars and references, repair.",
  actions: {
    resolve: {
      desc: "uid:// → res:// path, or path → uid (and where it is stored).",
      params: { path: z.string().describe("res:// path or uid://") },
      example: { path: "uid://cnhcrpsxkievy" },
      run: async (a, ctx) => u.resolve(ctx, a.path),
    },
    check: {
      desc: "Broken uid:// references, stale path hints, missing .uid sidecars, orphan sidecars, duplicate uids; totals per category. path: only problems in that file or folder.",
      params: {
        path: z.string().optional().describe("file or folder to check (default the whole project)"),
        limit: z.number().optional().describe("items per category (default 30)"),
        offset: z.number().optional(),
      },
      run: async (a, ctx) => u.check(ctx, a),
    },
    repair: {
      desc: "Fix what check finds (dry_run: true to preview): create sidecars, retarget references by path hint, re-id duplicates. Newly generated UIDs vary between runs.",
      params: { dry_run: z.boolean().optional() },
      edits: true,
      run: async (a, ctx) => u.repair(ctx, a.dry_run ?? false),
    },
  },
});
