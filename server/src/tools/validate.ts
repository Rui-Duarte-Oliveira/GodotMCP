import { z } from "zod";
import type { Ctx } from "../context.ts";
import {
  changes,
  checkLoad,
  checkScripts,
  ignoring,
  refreshFields,
  report,
  someFiles,
  targets,
  type Scope,
} from "../lsp/validate.ts";
import { defineTool } from "./registry.ts";

const scope = {
  path: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .describe('res:// file, folder or glob ("res://ui/**/*.gd"), or a list of them; default every file of that kind'),
  session: z.boolean().optional().describe("Only (or also, with path) the files this session wrote"),
};
const page = {
  limit: z.number().min(1).optional().describe("Errors and warnings listed (default 50 errors, 10 warnings)"),
  offset: z.number().min(0).optional(),
};

const ignore = z
  .array(z.string())
  .optional()
  .describe('Warning codes to leave out, e.g. ["SHADOWED_VARIABLE_BASE_CLASS"]; counted as ignored');

async function checkAll(ctx: Ctx, a: Scope & { ignore?: string[] }) {
  const scripts = targets(ctx, "scripts", a);
  const resources = targets(ctx, "resources", a);
  const shaders = targets(ctx, "shaders", a);
  const checked = someFiles([...scripts, ...resources, ...shaders], a, "scripts, scenes, resources or shaders");
  const check = scripts.length ? await checkScripts(ctx, scripts) : undefined;
  const load = await checkLoad(ctx, resources, shaders);
  const { problems, ignored } = ignoring([...(check?.problems ?? []), ...load], a.ignore);
  return {
    checked,
    problems,
    extra: { ...(check ? refreshFields(check) : {}), ...(ignored ? { ignored } : {}) },
  };
}

export default defineTool({
  name: "godot_validate",
  toolset: "script",
  summary:
    "Check scripts, shaders, scenes or the whole project. Filter by path, glob or session. After a write, likely pre-existing issues appear last with (earlier).",
  actions: {
    scripts: {
      desc: "Reload changed scripts and check GDScript with the project's warning settings. See reloaded for refreshed scripts and conflicts for unsaved editor copies.",
      params: { ...scope, ...page, ignore },
      example: { path: ["res://player", "res://ui/**/*.gd"], limit: 100 },
      run: async (a, ctx) => {
        const files = someFiles(targets(ctx, "scripts", a), a, ".gd files");
        const check = await checkScripts(ctx, files);
        const { problems, ignored } = ignoring(check.problems, a.ignore);
        return { ...report(ctx, files, problems, a), ...refreshFields(check), ...(ignored ? { ignored } : {}) };
      },
    },
    shaders: {
      desc: "Compile .gdshader files with the project's renderer.",
      params: { ...scope, ...page },
      run: async (a, ctx) => {
        const files = someFiles(targets(ctx, "shaders", a), a, ".gdshader files");
        return report(ctx, files, await checkLoad(ctx, [], files), a);
      },
    },
    resources: {
      desc: "Load scenes and resources (.tscn/.tres/.scn/.res) and report load errors.",
      params: { ...scope, ...page },
      run: async (a, ctx) => {
        const files = someFiles(targets(ctx, "resources", a), a, "scenes or resources");
        return report(ctx, files, await checkLoad(ctx, files, []), a);
      },
    },
    project: {
      desc: "Scripts, shaders, scenes and resources (of the whole project, or of path/session).",
      params: { ...scope, ...page, ignore },
      example: { session: true },
      run: async (a, ctx) => {
        const r = await checkAll(ctx, a);
        return { ...report(ctx, r.checked, r.problems, a), ...r.extra };
      },
    },
    changes: {
      desc: "Recheck the entire selected scope and compare diagnostics with the last check. Use path or session to limit the work. Shows new problems and how many were fixed. The first call of a server only takes the baseline (counts).",
      params: { ...scope, ignore },
      example: { path: ["res://player", "res://ui"] },
      run: async (a, ctx) => {
        const r = await checkAll(ctx, a);
        return { ...changes(ctx, r.checked, r.problems), ...r.extra };
      },
    },
  },
});
