import { z } from "zod";
import { reimportFiles } from "../content/import.ts";
import {
  addLocale,
  entries,
  locales,
  missingKeys,
  oneCsv,
  removeKey,
  setKeys,
  translationCsvs,
  unusedKeys,
} from "../content/l10n.ts";
import { fail } from "../errors.ts";
import { ext, walk } from "../project/scan.ts";
import { readFileSync } from "node:fs";
import { defineTool } from "./registry.ts";

const path = z.string().optional().describe("translation CSV; default the project's only one");

export default defineTool({
  name: "godot_l10n",
  toolset: "content",
  summary:
    "Localization: translation CSV keys find/set/remove, missing and unused keys, add a locale, overflow audit of scenes per locale.",
  actions: {
    find: {
      desc: "Keys whose key or text contains pattern (case-insensitive), with every locale's text.",
      params: { path, pattern: z.string().optional(), limit: z.number().optional(), offset: z.number().optional() },
      run: async (a: { path?: string; pattern?: string; limit?: number; offset?: number }, ctx) => {
        const want = a.pattern?.toLowerCase();
        const files = translationCsvs(ctx, a.path);
        const all = files.flatMap((f) => entries(f).map((e) => (files.length > 1 ? { ...e, file: f.path } : e)));
        const hits = want ? all.filter((e) => Object.values(e).some((v) => v.toLowerCase().includes(want))) : all;
        const start = a.offset ?? 0;
        const page = hits.slice(start, start + (a.limit ?? 50));
        return {
          locales: [...new Set(files.flatMap((f) => locales(f.csv)))],
          total: hits.length,
          keys: page,
          ...(start + page.length < hits.length ? { next_offset: start + page.length } : {}),
        };
      },
    },
    set: {
      desc: "Add a key or change its texts ({locale: text}); other lines stay byte-for-byte. Reimports.",
      params: { path, name: z.string().describe("key"), values: z.record(z.string(), z.string()) },
      example: { name: "MENU_PLAY", values: { en: "Play", es: "Jugar" } },
      edits: true,
      long: true,
      run: async (a: { path?: string; name: string; values: Record<string, string> }, ctx) => {
        const file = oneCsv(ctx, a.path);
        const { text, added } = setKeys(file, [a]);
        await ctx.files.write(file.path, text);
        return {
          changed: [`${file.path}:${a.name}`],
          ...(added ? { added: true } : {}),
          ...(await reimportFiles(ctx, [file.path])),
        };
      },
    },
    set_many: {
      desc: "Add or update translation keys in one CSV write and reimport. Each name must occur once.",
      params: {
        path,
        entries: z.array(z.object({ name: z.string(), values: z.record(z.string(), z.string()) }).strict()).min(1),
      },
      edits: true,
      long: true,
      example: { entries: [{ name: "MENU_PLAY", values: { en: "Play", es: "Jugar" } }] },
      run: async ({ path, entries }, ctx) => {
        const file = oneCsv(ctx, path);
        const { text, added } = setKeys(file, entries);
        await ctx.files.write(file.path, text);
        return { changed: entries.length, added, ...(await reimportFiles(ctx, [file.path])) };
      },
    },
    remove: {
      desc: "Remove a key. Reimports.",
      params: { path, name: z.string() },
      edits: true,
      long: true,
      run: async (a: { path?: string; name: string }, ctx) => {
        const file = oneCsv(ctx, a.path);
        await ctx.files.write(file.path, removeKey(file, a.name));
        return { changed: [`${file.path}:${a.name}`], removed: true, ...(await reimportFiles(ctx, [file.path])) };
      },
    },
    missing: {
      desc: 'Keys used in code (tr("KEY"), atr, TranslationServer.translate) or as key-like texts of auto-translated scene nodes but absent from the CSVs.',
      params: { path },
      run: async (a: { path?: string }, ctx) => ({ missing: missingKeys(ctx, a.path) }),
    },
    unused: {
      desc: "CSV keys no script, scene or resource mentions (keys built at runtime show up here too).",
      params: { path },
      run: async (a: { path?: string }, ctx) => ({ unused: unusedKeys(ctx, a.path) }),
    },
    add_locale: {
      desc: "Add a locale column (texts copied from locale from, default the first, as placeholders), reimport, register its .translation.",
      params: { path, name: z.string().describe("locale code, e.g. tl_PH"), from: z.string().optional() },
      edits: true,
      long: true,
      run: async (a: { path?: string; name: string; from?: string }, ctx) => addLocale(ctx, a.path, a.name, a.from),
    },
    audit: {
      desc: "Lay scenes out per locale (off-screen, at the viewport size or size) and report text that grows its control, is truncated or leaves the screen (a problem several locales share is one row with `locales`).",
      params: {
        scene: z.string().optional().describe("default: every scene with Labels/Buttons"),
        locales: z.array(z.string()).optional(),
        size: z.string().optional().describe('e.g. "Vector2(1920, 3240)"'),
      },
      example: { scene: "res://ui/menu.tscn", locales: ["en", "es"] },
      run: async (a: { scene?: string; locales?: string[]; size?: string }, ctx) => {
        const scenes = a.scene
          ? [ctx.project.normalize(a.scene)]
          : walk(ctx.project).filter(
              (p) =>
                ext(p) === "tscn" &&
                !p.startsWith("res://addons/") &&
                /type="(Label|Button|RichTextLabel|CheckBox|CheckButton|LinkButton|MenuButton|OptionButton)"/.test(
                  readFileSync(ctx.project.abs(p), "utf8"),
                ),
            );
        if (!scenes.length) fail("No scene with Labels or Buttons found; pass scene.");
        return ctx.editor.call(
          "l10n.audit",
          { scenes, ...(a.locales ? { locales: a.locales } : {}), ...(a.size ? { size: a.size } : {}) },
          600000,
        );
      },
    },
  },
});
