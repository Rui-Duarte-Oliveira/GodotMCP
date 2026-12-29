import { z } from "zod";

export const resultName = z.string().trim().min(1).max(100).describe("Name chosen for a test run on this connection");

/** Parameter schemas shared by the content tools (shader, particles, audio, l10n, 3d, physics, import). */
export const scene = z.string().optional().describe("res:// scene; default the scene open in the editor");
export const node = z.string().describe("node path relative to the scene root");
export const parent = z.string().optional().describe("parent node path; default the root");
export const values = z
  .record(z.string(), z.unknown())
  .describe('{property: value}; "sub:property" reaches into resources; a class name creates a new resource');
export const optValues = values.optional();
export const layerList = z
  .array(z.union([z.string(), z.number()]))
  .optional()
  .describe("layer names or numbers 1-32");
