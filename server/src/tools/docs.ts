import { z } from "zod";
import {
  apiFor,
  apiForVersion,
  describeClass,
  diffApis,
  findMember,
  getClass,
  searchApi,
  splitName,
} from "../docs/api.ts";
import { pickManual, readManual, searchManual } from "../docs/manual.ts";
import { fail } from "../errors.ts";
import { defineTool } from "./registry.ts";

const version = z
  .string()
  .regex(/^\d+\.\d+(\.\d+)?$/)
  .optional()
  .describe('Engine version like "4.6" or "4.6.1"; default the project\'s');

export default defineTool({
  name: "godot_docs",
  toolset: "build",
  summary:
    "Offline Godot docs for the project's engine version: class reference, manual search, API diff, availability.",
  actions: {
    search: {
      desc: 'Search classes and members by name (then descriptions). "Timer.st" searches one class. When a multiword query misses, manual lists related guide sections.',
      params: {
        text: z.string().describe("Name or words"),
        limit: z.number().int().min(1).max(50).optional(),
        version,
      },
      example: { text: "wait_time" },
      run: async ({ text, limit, version: v }, ctx) => {
        const api = v ? await apiForVersion(v, ctx.godotBin()) : await apiFor(ctx.godotBin());
        const hits = searchApi(api, text, limit ?? 15);
        if (!hits.length && /\S\s+\S/.test(text)) {
          const manual = searchManual(pickManual(api.version), text, Math.min(limit ?? 3, 3));
          if (manual.length) return { version: api.version, hits, manual };
        }
        return { version: api.version, hits };
      },
    },
    class: {
      desc: "Class summary: inheritance, brief, own properties, methods, signals, enums, constants (verbose adds the description).",
      params: { name: z.string().describe("Class name, e.g. Timer or @GlobalScope"), version },
      example: { name: "Timer" },
      run: async ({ name, version: v, verbose }, ctx) => {
        const api = v ? await apiForVersion(v, ctx.godotBin()) : await apiFor(ctx.godotBin());
        return describeClass(api, getClass(api, name), Boolean(verbose));
      },
    },
    member: {
      desc: "One member in full: signature and description (searches base classes too).",
      params: { name: z.string().describe('"Class.member", e.g. "Timer.start"'), version },
      example: { name: "Node.get_node" },
      run: async ({ name, version: v }, ctx) => {
        const api = v ? await apiForVersion(v, ctx.godotBin()) : await apiFor(ctx.godotBin());
        const { cls, member } = splitName(api, name);
        if (!cls || !member)
          fail(`Name the member as "Class.member" (e.g. "Timer.start"); for a class use action "class".`);
        const hits = findMember(api, cls, member);
        if (!hits.length)
          fail(
            `${cls.name} has no member "${member}" in Godot ${api.version}; godot_docs {action: "class", name: "${cls.name}"} lists them.`,
          );
        return {
          version: api.version,
          members: hits.map(({ cls: c, m }) => ({ name: `${c}.${m.name}`, kind: m.kind, sig: m.sig, desc: m.desc })),
        };
      },
    },
    manual: {
      desc: "Search the bundled manual (4.6/4.7) with `text`, or read a page/section with `path` (from a hit).",
      params: {
        text: z.string().optional().describe("Search words"),
        path: z.string().optional().describe('Page or "page#section" from a search hit'),
        limit: z.number().int().min(1).max(20).optional(),
        offset: z.number().int().min(0).optional().describe("Character offset when reading"),
        version,
      },
      example: { text: "export variables" },
      run: async ({ text, path, limit, offset, version: v }, ctx) => {
        const manual = pickManual(v ?? ctx.godotVersion());
        if (path) return readManual(manual, path, offset ?? 0, 4000);
        if (!text) fail("Pass `text` to search the manual or `path` to read a page.");
        return { version: manual, hits: searchManual(manual, text, limit ?? 5) };
      },
    },
    diff: {
      desc: "API differences between two engine versions: classes and members added, removed or changed.",
      params: {
        from: z.string().optional().describe('Default "4.6"'),
        to: z.string().optional().describe('Default "4.7"'),
        name: z.string().optional().describe("Only this class"),
        limit: z.number().int().min(1).max(200).optional().describe("Changed classes per page (default 30)"),
        offset: z.number().int().min(0).optional(),
      },
      example: { from: "4.6", to: "4.7", name: "Node" },
      run: async ({ from, to, name, limit, offset }, ctx) => {
        const bin = ctx.godotBin();
        const a = await apiForVersion(from ?? "4.6", bin);
        const b = await apiForVersion(to ?? "4.7", bin);
        const d = diffApis(a, b, name ? getClass(b.classes.has(name) ? b : a, name).name : undefined);
        const start = offset ?? 0;
        const size = limit ?? 30;
        const page = d.changed.slice(start, start + size);
        return {
          from: a.version,
          to: b.version,
          ...(d.added.length ? { classes_added: d.added } : {}),
          ...(d.removed.length ? { classes_removed: d.removed } : {}),
          changed: Object.fromEntries(page),
          ...(start + size < d.changed.length ? { next_offset: start + size, changed_total: d.changed.length } : {}),
        };
      },
    },
    available: {
      desc: "Is a class or member available in an older engine (default 4.4)? Needs that version's binary once.",
      params: {
        name: z.string().describe('"Class" or "Class.member"'),
        version: z.string().optional().describe('Default "4.4"'),
      },
      example: { name: "Node.get_orphan_node_ids", version: "4.4" },
      run: async ({ name, version: v }, ctx) => {
        const api = await apiForVersion(v ?? "4.4", ctx.godotBin());
        const dot = name.lastIndexOf(".");
        const clsName = dot > 0 ? name.slice(0, dot) : name;
        const member = dot > 0 ? name.slice(dot + 1) : undefined;
        const cls = api.classes.get(clsName) ?? api.classes.get(api.lower.get(clsName.toLowerCase()) ?? "");
        if (!cls) return { name, version: api.version, available: false, reason: `class ${clsName} does not exist` };
        if (!member) return { name: cls.name, version: api.version, available: true };
        const hits = findMember(api, cls, member);
        if (!hits.length)
          return { name, version: api.version, available: false, reason: `${cls.name} exists but has no ${member}` };
        return {
          name: `${hits[0]!.cls}.${hits[0]!.m.name}`,
          version: api.version,
          available: true,
          sig: hits[0]!.m.sig,
        };
      },
    },
  },
});
