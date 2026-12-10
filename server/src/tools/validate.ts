import { z } from "zod";
import type { Ctx } from "../context.ts";
import {
  changes,
  checkLoad,
  checkScripts,
  report,
  someFiles,
  targets,
  type Page,
  type Problem,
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

type Args = Scope & Page;

/** Scripts through the language server, then resources and shaders in one Godot process. */
async function checkAll(ctx: Ctx, a: Scope): Promise<{ checked: string[]; problems: Problem[] }> {
  const scripts = targets(ctx, "scripts", a);
  const resources = targets(ctx, "resources", a);
  const shaders = targets(ctx, "shaders", a);
  someFiles([...scripts, ...resources, ...shaders], a, "scripts, scenes, resources or shaders");
  const problems = scripts.length ? await checkScripts(ctx, scripts) : [];
  const load = await checkLoad(ctx, resources, shaders);
  return { checked: [...scripts, ...resources, ...shaders], problems: [...problems, ...load] };
}

export default defineTool({
  name: "godot_validate",
  toolset: "script",
  summary:
    "Parse/type-check scripts or the whole project, shaders, scene/resource load checks, new errors since last call. path: files, folders, globs; session: files written this session. Once the server changed files, problems in files nothing changed since it started can reach (its writes, edits on disk) are marked (earlier) and listed last.",
  actions: {
    scripts: {
      desc: "Parse and type-check GDScript with the project's warning settings (errors + warnings).",
      params: { ...scope, ...page },
      example: { path: ["res://player", "res://ui/**/*.gd"], limit: 100 },
      run: async (a: Args, ctx) => {
        const files = someFiles(targets(ctx, "scripts", a), a, ".gd files");
        return report(ctx, files, await checkScripts(ctx, files), a);
      },
    },
    shaders: {
      desc: "Compile .gdshader files with the project's renderer.",
      params: { ...scope, ...page },
      run: async (a: Args, ctx) => {
        const files = someFiles(targets(ctx, "shaders", a), a, ".gdshader files");
        return report(ctx, files, await checkLoad(ctx, [], files), a);
      },
    },
    resources: {
      desc: "Load scenes and resources (.tscn/.tres/.scn/.res) and report load errors.",
      params: { ...scope, ...page },
      run: async (a: Args, ctx) => {
        const files = someFiles(targets(ctx, "resources", a), a, "scenes or resources");
        return report(ctx, files, await checkLoad(ctx, files, []), a);
      },
    },
    project: {
      desc: "Scripts, shaders, scenes and resources (of the whole project, or of path/session).",
      params: { ...scope, ...page },
      example: { session: true },
      run: async (a: Args, ctx) => {
        const r = await checkAll(ctx, a);
        return report(ctx, r.checked, r.problems, a);
      },
    },
    changes: {
      desc: "Check (the project, or path/session) and return only problems new since the last check, and how many were fixed. The first call of a server only takes the baseline (counts).",
      params: scope,
      run: async (a: Scope, ctx) => {
        const r = await checkAll(ctx, a);
        return changes(ctx, r.checked, r.problems);
      },
    },
  },
});
