import { z } from "zod";
import { callScope, type Ctx } from "../context.ts";
import { ToolError } from "../errors.ts";
import inputTool from "./input.ts";
import { screenshot } from "./capture.ts";
import { callTool, defineTool, type RawResult } from "./registry.ts";

const stepSchema = z
  .object({
    name: z.string().optional(),
    input: z.record(z.string(), z.unknown()).optional(),
    wait: z
      .object({
        signal: z.string().optional(),
        node: z.string().optional(),
        condition: z.string().optional(),
        seconds: z.number().nonnegative().optional(),
        frames: z.number().nonnegative().optional(),
      })
      .strict()
      .optional(),
    timeout: z.number().positive().optional(),
    assert: z.string().optional(),
    screenshot: z.union([z.string(), z.boolean()]).optional(),
  })
  .strict()
  .refine((s) => [s.input, s.wait, s.assert, s.screenshot].filter((v) => v !== undefined).length === 1, {
    message: "each step needs exactly one of input, wait, assert or screenshot",
  });
type Step = z.infer<typeof stepSchema>;

const steps = z
  .array(z.record(z.string(), z.unknown()))
  .describe(
    'Steps: {input: {godot_input args}} | {wait: {signal, node} | {condition} | {seconds} | {frames}, timeout?} | {assert: "expression (as godot_game wait: scene, tree, root, autoloads, casts)"} | {screenshot: "name"}; optional name per step',
  );
const run = z.string().optional().describe("Run id (default: the newest running game)");

interface Failure {
  step: number;
  name: string;
  reason: string;
}

function parseSteps(raw: unknown[]): Step[] {
  return raw.map((s, i) => {
    const parsed = stepSchema.safeParse(s);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new ToolError(
        `Step ${i + 1} is invalid: ${issue?.path.length ? `${issue.path.join(".")}: ` : ""}${issue?.message}; see godot_help {tool: "godot_scenario"}.`,
      );
    }
    return parsed.data;
  });
}

function label(step: Step, i: number): string {
  if (step.name) return step.name;
  if (step.input) return `input ${String(step.input.action ?? "")}`.trim();
  if (step.wait)
    return `wait ${Object.keys(step.wait)
      .filter((k) => k !== "node")
      .join("/")}`;
  if (step.assert) return `assert ${step.assert}`;
  return `screenshot ${i + 1}`;
}

/**
 * Runs the steps once. Signal waits are armed before the step that precedes them, so an input that
 * makes the game emit the signal immediately cannot be missed.
 */
async function runSteps(
  ctx: Ctx,
  runId: string | undefined,
  list: Step[],
  shots: string[],
  images: RawResult["content"],
  max: number,
): Promise<Failure | undefined> {
  let latch: number | undefined;
  for (let i = 0; i < list.length; i++) {
    const step = list[i]!;
    const next = list[i + 1];
    try {
      // A node created by this step cannot be armed yet; its wait then arms itself.
      const armed = next?.wait?.signal
        ? await ctx.runs.call(runId, "scenario.arm", { signal: next.wait.signal, node: next.wait.node ?? "." }).then(
            (r) => (r as { latch: number }).latch,
            () => undefined,
          )
        : undefined;
      if (step.input) {
        await callTool(inputTool, { run: runId, ...step.input }, ctx);
      } else if (step.wait) {
        const timeout = step.timeout ?? 10;
        const params = latch !== undefined && step.wait.signal ? { latch, timeout } : { ...step.wait, timeout };
        await ctx.runs.call(runId, "scenario.wait", params, (timeout + (step.wait.seconds ?? 0)) * 1000 + 15000);
      } else if (step.assert) {
        const { value } = (await ctx.runs.call(runId, "scenario.eval", { expr: step.assert })) as { value: unknown };
        if (!value) throw new ToolError(`\`${step.assert}\` is ${JSON.stringify(value)}.`);
      } else if (step.screenshot !== undefined) {
        const shot = await screenshot(
          ctx,
          { run: runId, max },
          typeof step.screenshot === "string" ? `step-${step.screenshot}` : "step",
        );
        shots.push(shot.path);
        // Only the newest screenshot is returned inline; the others are listed by path.
        images.splice(0, images.length, shot.content[0]!);
      }
      latch = armed;
    } catch (error) {
      if (!(error instanceof ToolError)) throw error;
      await ctx.runs.call(runId, "scenario.monitor", { op: "disarm" }).catch(() => undefined);
      return { step: i + 1, name: label(step, i), reason: error.message };
    }
  }
  return undefined;
}

async function failureShot(
  ctx: Ctx,
  runId: string | undefined,
  max: number,
): Promise<{ path?: string; image?: RawResult["content"][number] }> {
  try {
    const shot = await screenshot(ctx, { run: runId, max }, "failed");
    return { path: shot.path, image: shot.content[0] };
  } catch {
    return {};
  }
}

function withImages(result: Record<string, unknown>, images: RawResult["content"]): unknown {
  if (!images.length) return result;
  return { content: [...images, { type: "text", text: JSON.stringify(result) }] };
}

/** Error and warning lines a run logged after cursor `since`. */
function logSummary(ctx: Ctx, runId: string | undefined, since: number): Record<string, unknown> {
  const lines = ctx.runs.get(runId).lines.filter((l) => l.n > since && (l.level === "error" || l.level === "warning"));
  const errors = lines.filter((l) => l.level === "error");
  const unique = [...new Set(lines.map((l) => `${l.level}: ${l.text}`.slice(0, 200)))].slice(0, 5);
  return {
    errors: errors.length,
    warnings: lines.length - errors.length,
    ...(unique.length ? { messages: unique } : {}),
  };
}

export default defineTool({
  name: "godot_scenario",
  toolset: "game",
  summary:
    "Scripted play: input, waits, asserts and screenshots in one call with the failing step named; soak runs with an error/FPS/memory/leak report.",
  actions: {
    run: {
      desc: "Run steps once against the running game; stops at the first failing step and returns its name, reason and a screenshot.",
      params: {
        run,
        steps,
        max: z
          .number()
          .optional()
          .describe("Longest edge of inline screenshot previews, default 960. PNGs stay full size"),
        screenshot_on_fail: z.boolean().optional().describe("Default true"),
      },
      example: {
        steps: [
          { input: { action: "action", name: "play" } },
          { wait: { signal: "spun", node: "." }, timeout: 5 },
          { assert: "GameState.score > 0" },
          { screenshot: "after_spin" },
        ],
      },
      run: async (args, ctx) => {
        const list = parseSteps(args.steps);
        const runId = ctx.runs.get(args.run).id;
        const max = args.max ?? 960;
        const shots: string[] = [];
        const images: RawResult["content"] = [];
        const started = Date.now();
        const failure = await runSteps(ctx, runId, list, shots, images, max);
        const seconds = Math.round((Date.now() - started) / 100) / 10;
        if (!failure)
          return withImages(
            { passed: true, steps: list.length, seconds, ...(shots.length ? { screenshots: shots } : {}) },
            images,
          );
        const result: Record<string, unknown> = { passed: false, failed: failure, seconds };
        if (args.screenshot_on_fail !== false && ctx.runs.get(runId).exitCode === undefined) {
          const shot = await failureShot(ctx, runId, max);
          if (shot.path) {
            result.screenshot = shot.path;
            images.splice(0, images.length, shot.image!);
          }
        }
        return withImages(result, images);
      },
    },
    soak: {
      desc: "Repeat steps N times (e.g. N spins) and report failures, errors/warnings, FPS min/avg, memory start/end/peak, node/object/orphan growth.",
      params: {
        run,
        steps,
        repeat: z.number().positive().max(100000),
        stop_on_fail: z.boolean().optional().describe("Stop at the first failing iteration (default false)"),
      },
      example: { repeat: 50, steps: [{ input: { action: "action", name: "play" } }, { wait: { signal: "spun" } }] },
      run: async (args, ctx) => {
        const list = parseSteps(args.steps);
        const runId = ctx.runs.get(args.run).id;
        const cursor = ctx.runs.get(runId).nextLine - 1;
        await ctx.runs.call(runId, "scenario.monitor", { op: "start" });
        let failed = 0;
        let first: (Failure & { iteration: number }) | undefined;
        let done = 0;
        const call = callScope.getStore();
        for (let i = 0; i < args.repeat; i++) {
          // A cancelled call (client timeout or abort) stops the soak instead of running on unseen.
          if (call?.signal.aborted) break;
          const failure = await runSteps(ctx, runId, list, [], [], 0);
          done++;
          call?.progress(done, args.repeat, failure ? `iteration ${done} failed at step ${failure.step}` : undefined);
          if (failure) {
            failed++;
            first ??= { iteration: i + 1, ...failure };
            if (args.stop_on_fail || ctx.runs.get(runId).exitCode !== undefined) break;
          }
        }
        const alive = ctx.runs.get(runId).exitCode === undefined;
        const raw = alive ? await ctx.runs.call(runId, "scenario.monitor", { op: "stop" }) : { exited: true };
        // Godot serializes floats at full precision; two decimals are plenty for a report.
        const metrics = JSON.parse(
          JSON.stringify(raw, (_k, v) => (typeof v === "number" ? Math.round(v * 100) / 100 : v)),
        ) as Record<string, unknown>;
        return {
          iterations: done,
          failed,
          ...(first ? { first_failure: first } : {}),
          ...logSummary(ctx, runId, cursor),
          ...metrics,
        };
      },
    },
  },
});
