#!/usr/bin/env node
// Checks the built program the way an MCP client meets it, with no Godot needed:
//  - `--version` prints the version, `--help` the commands;
//  - the archive stage holds INSTALL.md;
//  - stdout carries only JSON-RPC lines (a stray warning there would break every client);
//  - `tools/list` is byte for byte what the source server answers.
// Usage: node scripts/check-binary.mjs [path to the program]   (default dist/godot-mcp[.exe])
//        node scripts/check-binary.mjs --npm <local install prefix>
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { VERSION } from "../server/src/version.ts";

const root = resolve(import.meta.dirname, "..");
const npm = process.argv[2] === "--npm";
const program = npm
  ? process.execPath
  : resolve(process.argv[2] ?? join(root, "dist", process.platform === "win32" ? "godot-mcp.exe" : "godot-mcp"));
const args = [];
if (npm) {
  const { name, bin } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const installed = resolve(process.argv[3], "node_modules", name);
  args.push(join(installed, bin["godot-mcp"]));
  for (const file of ["LICENSE", "THIRD_PARTY_NOTICES.md", "docs-data/catalog.json", "docs/agent-skill/SKILL.md"]) {
    assert.deepEqual(readFileSync(join(installed, file)), readFileSync(join(root, file)), file);
  }
}
const cwd = mkdtempSync(join(tmpdir(), "godot-mcp-check-"));

function fail(message) {
  console.error(`check-binary: ${message}`);
  process.exitCode = 1;
}

/** Starts a server over stdio, asks for tools/list and returns { toolsList, stdout lines, stderr }. */
function ask(command, args) {
  return new Promise((resolveAsk, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env, GODOT_MCP_CHECK_UPDATES: "0" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const lines = [];
    let stderr = "";
    let toolsList;
    const timer = setTimeout(
      () => (child.kill(), reject(new Error(`${command} did not answer tools/list within 60 s`))),
      60000,
    );
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    // A program that exits at once breaks the pipe; "close" then reports what it printed.
    child.stdin.on("error", () => {});
    child.on("close", () => {
      clearTimeout(timer);
      resolveAsk({ toolsList, lines, stderr });
    });
    createInterface({ input: child.stdout }).on("line", (line) => {
      lines.push(line);
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (message.id === 2) {
        toolsList = line;
        child.stdin.end();
      }
    });
    const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    send({
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "check-binary", version: "1" } },
    });
    send({ method: "notifications/initialized" });
    send({ id: 2, method: "tools/list" });
  });
}

try {
  const version = execFileSync(program, [...args, "--version"], { cwd, encoding: "utf8" }).trim();
  if (version !== VERSION) fail(`--version printed "${version}", expected ${VERSION}.`);
  const help = execFileSync(program, [...args, "--help"], { cwd, encoding: "utf8" });
  if (!/install <project>/.test(help) || !help.includes("--version")) fail(`--help printed: ${help.slice(0, 200)}`);
  const stage = join(root, "dist", "build", "archive");
  if (!npm && existsSync(stage) && !existsSync(join(stage, "INSTALL.md"))) fail(`${stage} has no INSTALL.md.`);

  const built = await ask(program, args);
  const source = await ask(process.execPath, [join(root, "server", "src", "main.ts")]);
  for (const [name, run] of [
    ["program", built],
    ["source", source],
  ]) {
    const bad = run.lines.find((line) => {
      try {
        return JSON.parse(line).jsonrpc !== "2.0";
      } catch {
        return true;
      }
    });
    if (bad !== undefined) fail(`${name} wrote something other than JSON-RPC to stdout: ${bad.slice(0, 120)}`);
    if (!run.toolsList) fail(`${name} never answered tools/list. stderr: ${run.stderr.slice(0, 300)}`);
  }
  if (/experimental|single executable/i.test(built.stderr))
    fail(`the program warns on stderr: ${built.stderr.slice(0, 300)}`);
  if (built.toolsList && built.toolsList !== source.toolsList)
    fail("tools/list of the program differs from the source server's.");
  if (npm) {
    writeFileSync(join(cwd, "project.godot"), "config_version=5\n");
    execFileSync(program, [...args, "install", "."], { cwd, stdio: "pipe" });
    assert.ok(readFileSync(join(cwd, "addons/godot_mcp/plugin.cfg"), "utf8").includes(`version="${VERSION}"`));
    assert.match(readFileSync(join(cwd, "project.godot"), "utf8"), /res:\/\/addons\/godot_mcp\/plugin\.cfg/);
  }
  if (!process.exitCode)
    console.log(
      `check-binary: ok (${program}, ${VERSION}, tools/list ${Buffer.byteLength(built.toolsList ?? "")} bytes)`,
    );
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
