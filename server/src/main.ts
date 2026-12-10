#!/usr/bin/env node
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Ctx, log } from "./context.ts";
import { ToolError } from "./errors.ts";
import { installCommand } from "./project/install.ts";
import { stopAllChildren } from "./procs.ts";
import { createServer } from "./server.ts";
import { activeTools } from "./tools/index.ts";
import { VERSION } from "./version.ts";

function projectFromArgs(argv: string[]): string | undefined {
  const arg = argv.find((a) => !a.startsWith("-"));
  if (arg) return resolve(arg);
  if (process.env.GODOT_PROJECT) return resolve(process.env.GODOT_PROJECT);
  const cwd = process.cwd();
  if (existsSync(join(cwd, "project.godot"))) return cwd;
  // A repository whose Godot project sits in one subfolder (e.g. game/project.godot).
  const found = readdirSync(cwd, { withFileTypes: true }).filter(
    (d) => d.isDirectory() && !d.name.startsWith(".") && existsSync(join(cwd, d.name, "project.godot")),
  );
  return found.length === 1 ? join(cwd, found[0]!.name) : undefined;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv[0] === "install") {
    process.exitCode = await installCommand(argv.slice(1));
    return;
  }
  if (argv[0] === "--version" || argv[0] === "-v") {
    process.stdout.write(`${VERSION}\n`);
    return;
  }
  const ctx = new Ctx(projectFromArgs(argv));
  const server = createServer(ctx, activeTools(ctx.config.toolsets));
  const shutdown = async (): Promise<void> => {
    await ctx.shutdown();
    // Until a killed Godot has exited it keeps the project folder open (on Windows, undeletable).
    await Promise.race([stopAllChildren(), sleep(1500)]);
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
  process.stdin.on("close", () => void shutdown());
  process.on("exit", () => void stopAllChildren());
  await server.connect(new StdioServerTransport());
}

main().catch((error: unknown) => {
  // Our own errors are one sentence that says what to do next; a stack trace would only bury it.
  log(error instanceof ToolError ? error.message : ((error as Error).stack ?? String(error)));
  process.exit(1);
});
