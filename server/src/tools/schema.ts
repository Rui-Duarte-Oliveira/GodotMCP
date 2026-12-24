import { z } from "zod";
import { ToolError } from "../errors.ts";
import { commonParams, type Tool } from "./registry.ts";

/** Flat advertised schema: `action` plus every parameter of every action, all optional. */
export function inputSchema(tool: Tool): Record<string, unknown> {
  if (tool.direct) {
    const json = z.toJSONSchema(z.object(tool.direct.params)) as Record<string, unknown>;
    return stripNoise(json) as Record<string, unknown>;
  }
  const names = Object.keys(tool.actions) as [string, ...string[]];
  // A tool with one action runs it when the call leaves `action` out (see callTool).
  const single = names.length === 1;
  const shape: Record<string, z.ZodType> = {
    action: single ? z.enum(names).optional() : z.enum(names),
  };
  const variants = new Map<string, z.ZodType[]>();
  for (const action of Object.values(tool.actions)) {
    for (const [name, schema] of Object.entries(action.params ?? {})) {
      variants.set(name, [...(variants.get(name) ?? []), schema]);
      if (!(name in shape)) shape[name] = schema.optional();
    }
  }
  if (Object.values(tool.actions).some((a) => a.editor && a.edits)) {
    shape.ops = z.array(z.record(z.string(), z.unknown())).optional();
  }
  // Every action accepts verbose; advertise it where an action says what it adds.
  if (Object.values(tool.actions).some((a) => a.desc.includes("verbose"))) shape.verbose = commonParams.verbose!;
  const json = z.toJSONSchema(z.object(shape), { unrepresentable: "any" }) as Record<string, unknown>;
  delete json.$schema;
  delete json.additionalProperties;
  // A name several actions share advertises what any of them accepts; each action validates its own.
  const properties = json.properties as Record<string, unknown>;
  for (const [name, list] of variants) {
    if (list.length > 1)
      properties[name] = widen(
        list.map((s) => z.toJSONSchema(s, { unrepresentable: "any" }) as Record<string, unknown>),
      );
  }
  // `action` is needed unless the call is a batch (`ops`) or the tool has only one.
  if (single) delete json.required;
  else if (!shape.ops) json.required = ["action"];
  return stripNoise(json) as Record<string, unknown>;
}

const BOUNDS = [
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "enum",
  "pattern",
  "minLength",
  "maxLength",
];

/** One JSON schema that accepts every value any of `schemas` accepts. */
function widen(schemas: Array<Record<string, unknown>>): Record<string, unknown> {
  const unique = new Map<string, Record<string, unknown>>();
  for (const schema of schemas) {
    delete schema.$schema;
    unique.set(JSON.stringify(schema), schema);
  }
  const distinct = [...unique.values()];
  if (distinct.length === 1) return distinct[0]!;
  if (distinct.some((s) => Object.keys(s).every((k) => k === "description"))) return {};
  const rest = (s: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(s).filter(([k]) => !BOUNDS.includes(k) && k !== "description"));
  if (new Set(distinct.map((s) => JSON.stringify(rest(s)))).size > 1) return { anyOf: distinct };
  // Same type, different bounds: the loosest bound each has; a bound some lack is dropped.
  const out = rest(distinct[0]!);
  const all = (k: string) => (distinct.every((s) => s[k] !== undefined) ? distinct.map((s) => s[k]) : undefined);
  const pick = (k: string, f: (...n: number[]) => number) => {
    const values = all(k) as number[] | undefined;
    if (values) out[k] = f(...values);
  };
  pick("minimum", Math.min);
  pick("exclusiveMinimum", Math.min);
  pick("maximum", Math.max);
  pick("exclusiveMaximum", Math.max);
  const enums = all("enum") as unknown[][] | undefined;
  if (enums) out.enum = [...new Set(enums.flat())];
  return out;
}

/** Drops schema keys that cost tokens without helping the agent. */
function stripNoise(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(stripNoise);
  if (typeof node !== "object" || node === null) return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === "additionalProperties" && value === false) continue;
    if (key === "$schema") continue;
    if (key === "propertyNames") continue;
    // Parameter docs live in godot_help; the advertised catalogue stays small.
    if (key === "description") continue;
    out[key] = stripNoise(value);
  }
  return out;
}

export function description(tool: Tool): string {
  if (tool.direct) return tool.summary;
  const batch: string[] = [];
  const single: string[] = [];
  for (const [name, action] of Object.entries(tool.actions)) {
    (action.editor && action.edits ? batch : single).push(name);
  }
  const actions = single.length ? ` Actions: ${single.join(", ")}.` : "";
  const edits = batch.length
    ? ` Batchable actions: ${batch.join(", ")}. Use ops [{action, …}] with shared params beside ops.`
    : "";
  return `${tool.summary}${actions}${edits} Params per action: godot_help.`;
}

/** Full per-action docs for godot_help. */
export function helpFor(tool: Tool, actionName?: string): unknown {
  const pick = actionName ? { [actionName]: tool.actions[actionName] } : tool.actions;
  if (actionName && !tool.actions[actionName]) {
    throw new ToolError(
      `${tool.name} has no action "${actionName}"; actions: ${Object.keys(tool.actions).join(", ")}.`,
    );
  }
  const out: Record<string, unknown> = {};
  for (const [name, action] of Object.entries(pick)) {
    if (!action) continue;
    const params: Record<string, string> = {};
    for (const [p, schema] of Object.entries(action.params ?? {})) {
      params[p] = describeParam(schema);
    }
    if (actionName && action.editor && action.edits)
      params.ops = "array (optional) — Edits in one undo action. Parameters beside ops apply to each edit.";
    out[name] = {
      desc: action.desc,
      params,
      ...(action.example ? { example: { action: name, ...action.example } } : {}),
      ...(action.editor && action.edits ? { batchable: true } : {}),
    };
  }
  return { tool: tool.name, actions: out };
}

function describeParam(schema: z.ZodType): string {
  const json = z.toJSONSchema(schema, { unrepresentable: "any" }) as Record<string, unknown>;
  const optional = schema.safeParse(undefined).success;
  const type = json.enum
    ? (json.enum as unknown[]).map((v) => JSON.stringify(v)).join("|")
    : String(json.type ?? "value");
  const desc = schema.description ? ` — ${schema.description}` : "";
  return `${type}${optional ? " (optional)" : ""}${desc}`;
}
