import { z } from "zod";
import { asOnDisk, editorEdit } from "../editor/saving.ts";
import type { Ctx } from "../context.ts";
import { ToolError } from "../errors.ts";
import { queue, executeCode } from "./queue.ts";

type Handler = (args: Record<string, unknown>, ctx: Ctx) => Promise<unknown>;

/**
 * One action of a domain tool. Either `run` does the work in the server, or `editor` names the
 * editor method the arguments are passed to unchanged (such actions can also be batched).
 */
export interface Action {
  /** One short line for godot_help. */
  desc: string;
  /** Parameters of this action. Mark required ones without `.optional()`. */
  params?: Record<string, z.ZodType>;
  /** Example arguments for godot_help. */
  example?: Record<string, unknown>;
  /** Editor method the validated args are forwarded to. */
  editor?: string;
  /** True if the action changes the project (counts for pause checks and batching). */
  edits?: boolean;
  /** Default target for project code. The validated target determines which queue to use. */
  execution?: "editor" | "game";
  /** True if the action can outlast the client's timeout (an import). It takes its turn among the edits (queue.ts). */
  long?: boolean;
  run?: Handler;
}

export interface Tool {
  name: string;
  /** One or two lines; the action list and the godot_help hint are appended. */
  summary: string;
  actions: Record<string, Action>;
  /** Toolset the tool belongs to, for GODOT_MCP_TOOLSETS trimming. */
  toolset?: string;
  /** A tool without actions (godot_help): these params and `run` are used directly. */
  direct?: { params: Record<string, z.ZodType>; run: Handler };
}

/** An MCP content result returned as-is (for images). */
export interface RawResult {
  content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }>;
  isError?: boolean;
}

export function isRawResult(value: unknown): value is RawResult {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as RawResult).content) &&
    Object.keys(value).every((k) => k === "content" || k === "isError")
  );
}

type ActionDefinition<P extends z.ZodRawShape> = Omit<Action, "params" | "run"> & {
  params?: P;
  run?: (args: z.output<z.ZodObject<P>> & { verbose?: boolean }, ctx: Ctx) => Promise<unknown>;
};

export function defineTool<P extends Record<string, z.ZodRawShape>, D extends z.ZodRawShape>(
  tool: Omit<Tool, "actions" | "direct"> & {
    actions: { [K in keyof P]: ActionDefinition<P[K]> };
    direct?: { params: D; run: (args: z.output<z.ZodObject<D>>, ctx: Ctx) => Promise<unknown> };
  },
): Tool {
  // callTool validates each action's arguments against its own schema before invoking its handler.
  return tool as unknown as Tool;
}

/** Parameters every tool understands. */
export const commonParams: Record<string, z.ZodType> = {
  verbose: z.boolean().optional(),
};

/** Parameters agents pass to the wrong tool, and where they belong. */
const ELSEWHERE: Record<string, string> = {
  "godot_game get expression": 'use godot_exec {target: "game"} for expressions',
};

/** Validates args against the chosen action's own schema and runs it. */
export async function callTool(tool: Tool, raw: Record<string, unknown>, ctx: Ctx): Promise<unknown> {
  if (tool.direct) {
    const parsed = z.object(tool.direct.params).safeParse(raw);
    if (!parsed.success) throw new ToolError(`Invalid arguments for ${tool.name}: ${parsed.error.issues[0]?.message}.`);
    return tool.direct.run(parsed.data, ctx);
  }
  if (Array.isArray(raw.ops)) return queue.run(`${tool.name} ops`, () => runBatch(tool, raw, ctx));
  const names = Object.keys(tool.actions);
  const actionName = String(raw.action ?? (names.length === 1 ? names[0] : ""));
  const action = tool.actions[actionName];
  if (!action) {
    if (!actionName) throw new ToolError(`${tool.name} needs an "action": one of ${names.join(", ")}.`);
    throw new ToolError(`Unknown action "${actionName}" for ${tool.name}; use one of: ${names.join(", ")}.`);
  }
  const { action: _a, ops: _o, ...rest } = raw;
  const args = parseArgs(tool, actionName, action, rest);
  const run = async () => {
    if (action.edits) ctx.assertNotPaused();
    return runAction(tool, actionName, action, args, ctx);
  };
  const name = `${tool.name} ${actionName}`;
  if (action.execution) {
    return executeCode(ctx, name, String(args.target ?? action.execution), args.run as string | undefined, (id) => {
      return runAction(tool, actionName, action, { ...args, run: id }, ctx);
    });
  }
  // The session must not end as idle while the work goes on after the answer.
  if (action.long) return queue.runLong(name, args, () => ctx.session.during(run));
  return action.edits ? queue.run(name, run) : run();
}

async function runAction(
  tool: Tool,
  actionName: string,
  action: Action,
  args: Record<string, unknown>,
  ctx: Ctx,
): Promise<unknown> {
  if (action.run) return action.run(args, ctx);
  if (action.editor) {
    return action.edits ? editorEdit(ctx, action.editor, args) : ctx.editor.call(action.editor, asOnDisk(ctx, args));
  }
  throw new ToolError(`${tool.name} ${actionName} is not implemented.`);
}

function parseArgs(
  tool: Tool,
  actionName: string,
  action: Action,
  rest: Record<string, unknown>,
): Record<string, unknown> {
  // scene and path name the same thing in different tools; take either where only one is known.
  const params = action.params ?? {};
  for (const [given, meant] of [
    ["path", "scene"],
    ["scene", "path"],
  ] as const) {
    if (rest[given] !== undefined && !(given in params) && meant in params && rest[meant] === undefined) {
      rest = { ...rest, [meant]: rest[given] };
      delete rest[given];
    }
  }
  // Unknown names first: a wrong name (path for scene) is the likelier mistake than a bad value.
  const known = new Set([...Object.keys(commonParams), ...Object.keys(params)]);
  const unknown = Object.keys(rest).filter((k) => !known.has(k) && rest[k] !== undefined);
  if (unknown.length) {
    const elsewhere = unknown.map((k) => ELSEWHERE[`${tool.name} ${actionName} ${k}`]).find(Boolean);
    throw new ToolError(
      `${tool.name} ${actionName} does not take ${unknown.map((k) => `"${k}"`).join(", ")}; it takes ${Object.keys(params).join(", ") || "no parameters"} ${elsewhere ? `(${elsewhere})` : `(godot_help {tool: "${tool.name}", action: "${actionName}"} explains them)`}.`,
    );
  }
  const schema = z.object({ ...commonParams, ...params });
  const parsed = schema.safeParse(rest);
  if (!parsed.success) {
    const [first, ...more] = parsed.error.issues.map((issue) => ({
      where: issue.path.length ? `"${issue.path.join(".")}"` : "arguments",
      message: issue.message,
    }));
    const others = more.map(({ where, message }) => `; ${where}: ${message}`).join("");
    throw new ToolError(
      `Invalid ${first?.where} for ${tool.name} ${actionName}: ${first?.message}${others}. See godot_help {tool: "${tool.name}", action: "${actionName}"}.`,
    );
  }
  return parsed.data as Record<string, unknown>;
}

/**
 * Runs editor-backed edit actions as one undo action in the editor. Arguments given beside `ops`
 * (scene, node, …) apply to every op whose action takes them and that does not set its own; so
 * does `action`, for ops without one.
 */
async function runBatch(tool: Tool, raw: Record<string, unknown>, ctx: Ctx): Promise<unknown> {
  ctx.assertNotPaused();
  const {
    action: shared_action,
    ops,
    ...shared
  } = raw as { action?: unknown; ops: unknown[] } & Record<string, unknown>;
  const batchable = Object.keys(tool.actions).filter((name) => tool.actions[name]!.editor && tool.actions[name]!.edits);
  if (!batchable.length)
    throw new ToolError(
      `${tool.name} takes no ops; ${tool.actions.set_many ? "use its set_many action" : "make one call per edit"}.`,
    );
  const used = new Set<string>();
  // Bad ops by what is wrong with them. All are named at once, so one retry can fix the batch.
  const bad = new Map<string, number[]>();
  let resolved = true;
  const calls = ops.flatMap((op, i) => {
    const wrong = (problem: string) => {
      bad.set(problem, [...(bad.get(problem) ?? []), i]);
      return [];
    };
    const own = typeof op === "object" && op !== null ? (op as Record<string, unknown>) : undefined;
    const name = own?.action ?? shared_action;
    const action = tool.actions[String(name)];
    if (!own || name === undefined || !action?.editor || !action.edits) {
      resolved = false;
      if (!own) return wrong(' must be an object with an "action".');
      if (name === undefined)
        return wrong(
          ` has no "action"; give each op one (${batchable.join(", ")}) or put one action beside ops for all of them.`,
        );
      const kind = action ? "cannot be batched" : "does not exist";
      const set = batchable.includes("set")
        ? ` (several properties: one {action: "set", property, value} op each)`
        : "";
      return wrong(`: action "${String(name)}" ${kind}; ops take ${batchable.join(", ")}${set}.`);
    }
    const params = { ...commonParams, ...(action.params ?? {}) };
    const { action: _a, ...given } = own;
    for (const [key, value] of Object.entries(shared)) {
      // scene and path name the same thing in different tools (see parseArgs).
      const meant = key in params ? key : ({ scene: "path", path: "scene" } as Record<string, string>)[key];
      if (meant === undefined || !(meant in params)) continue;
      used.add(key);
      if (given[key] === undefined && given[meant] === undefined) given[meant] = value;
    }
    try {
      return [{ method: action.editor, params: asOnDisk(ctx, parseArgs(tool, String(name), action, given)) }];
    } catch (error) {
      if (!(error instanceof ToolError)) throw error;
      return wrong(`: ${error.message}`);
    }
  });
  const problems = [...bad].map(([problem, at]) => at.map((i) => `ops[${i}]`).join(", ") + problem);
  // An op without a known action may have been the one that takes the parameter.
  const unused = resolved ? Object.keys(shared).filter((key) => !used.has(key) && shared[key] !== undefined) : [];
  if (unused.length) {
    problems.push(
      `No op in this ${tool.name} batch takes ${unused.map((k) => `"${k}"`).join(", ")}; leave ${unused.length === 1 ? "it" : "them"} out.`,
    );
  }
  if (bad.size) problems.push("Nothing was applied.");
  if (problems.length) throw new ToolError(problems.join("\n"));
  return editorEdit(ctx, "batch", { ops: calls, name: `${tool.name} batch (${calls.length} ops)` });
}
