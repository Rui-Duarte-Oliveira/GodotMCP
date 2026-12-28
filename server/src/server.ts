import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { callScope, log, type Ctx } from "./context.ts";
import { ToolError } from "./errors.ts";
import { callTool, isRawResult, type Tool } from "./tools/registry.ts";
import { description, inputSchema } from "./tools/schema.ts";
import { VERSION } from "./version.ts";

/** Turns a handler's return value into an MCP result. */
export function toResult(value: unknown): { content: Array<Record<string, unknown>>; isError?: boolean } {
  if (isRawResult(value)) return value;
  const text = typeof value === "string" ? value : JSON.stringify(value ?? { ok: true });
  return { content: [{ type: "text", text }] };
}

export function createServer(ctx: Ctx, tools: Tool[]): Server {
  const server = new Server(
    { name: "godot-mcp", version: VERSION },
    {
      capabilities: { tools: {} },
      instructions:
        'Godot editor and game tools. Values are GDScript literals ("Vector2(1, 2)"). Node paths are relative to the scene root. Call godot_help {tool, action} for parameters. Change scenes, resources, import settings and project.godot with these tools, never by editing the files as text: Godot rewrites a hand-edited file on its next save, and the open editor does not see it. Expect to be the only one changing the project while you work: only one agent may write at a time, and writers pass scene. If you meet unsaved work or changes that are not yours, stop and ask the developer. They can pause you. Tell them clearly when you finish.',
    },
  );
  const byName = new Map(tools.map((t) => [t.name, t]));
  ctx.tools = new Set(byName.keys());
  const listed = tools.map((t) => ({ name: t.name, description: description(t), inputSchema: inputSchema(t) }));

  let announced = new Set<string>();
  const { updates } = ctx;
  server.oninitialized = () => void updates.check();
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: listed }));
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const tool = byName.get(request.params.name);
    if (!tool) return errorResult(`Unknown tool ${request.params.name}.`);
    void updates.check();
    ctx.clientName = server.getClientVersion()?.name ?? ctx.clientName;
    // Any call (docs, file reads) shows the agent is still working, not only editor calls.
    if (ctx.session.active) ctx.session.touch();
    const token = request.params._meta?.progressToken;
    const scope = {
      name: [tool.name, request.params.arguments?.action].filter(Boolean).join(" "),
      usedEditor: false,
      warnings: [] as string[],
      signal: extra.signal,
      progress: (progress: number, total?: number, message?: string) => {
        if (token === undefined) return;
        void extra
          .sendNotification({
            method: "notifications/progress",
            params: { progressToken: token, progress, total, message },
          })
          .catch(() => {});
      },
    };
    // Even a refused one is often repeated with other arguments; its backup must still be there.
    if (["revert", "restore"].includes(String(request.params.arguments?.action))) ctx.cleaned = true;
    let result: ReturnType<typeof toResult>;
    try {
      result = toResult(
        await callScope.run(scope, () => ctx.session.during(() => callTool(tool, request.params.arguments ?? {}, ctx))),
      );
    } catch (error) {
      if (error instanceof ToolError) result = errorResult(error.message);
      else {
        log(`${tool.name}: ${(error as Error).stack ?? String(error)}`);
        result = errorResult(`Internal error in ${tool.name}: ${(error as Error).message}`);
      }
    }
    const cleaned = result.isError ? undefined : ctx.autoCleanup();
    if (cleaned) result.content.push({ type: "text", text: cleaned });
    const tab = ctx.areas.openedTab;
    if (tab && !result.isError) {
      ctx.areas.openedTab = "";
      result.content.push({
        type: "text",
        text: `${tab} is now open in an editor tab; godot_editor {action: "save", scene: "${tab}", close: true} saves it and closes the tab. Later tabs close the same way.`,
      });
    }
    for (const warning of scope.warnings) result.content.push({ type: "text", text: `Warning: ${warning}` });
    if (scope.usedEditor && ctx.editor.connected) {
      const ping = await ctx.editor.ping(500, true);
      if (ping) {
        const dialogs = ping.dialogs ?? [];
        const fresh = dialogs.filter((d) => !announced.has(JSON.stringify(d)));
        announced = new Set(dialogs.map((d) => JSON.stringify(d)));
        if (fresh.length && !(tool.name === "godot_editor" && request.params.arguments?.action === "dialog")) {
          result.content.push({ type: "text", text: "Editor dialog: " + JSON.stringify(fresh).slice(0, 800) });
        }
      }
    }
    if (!result.isError) {
      const notice: string | undefined = updates.takeAgentNotice();
      if (notice) result.content.push({ type: "text", text: notice });
    }
    return result;
  });
  return server;
}

function errorResult(message: string): { content: Array<{ type: "text"; text: string }>; isError: true } {
  return { content: [{ type: "text", text: message }], isError: true };
}
