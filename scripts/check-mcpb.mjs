// Open the release bundle as an MCP client would, using a fresh project on each native runner.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { getMcpConfigForManifest, unpackExtension, validateManifest } from "@anthropic-ai/mcpb";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { VERSION } from "../server/src/version.ts";

const root = resolve(import.meta.dirname, "..");
const dist = join(root, "dist");
const file = `godot-mcp-${VERSION}.mcpb`;
const mcpbPath = join(dist, file);
const server = JSON.parse(readFileSync(join(dist, "server.json"), "utf8"));
const pkg = server.packages[0];
assert.equal(server.version, VERSION);
assert.equal(pkg.identifier, `https://github.com/Rui-Duarte-Oliveira/GodotMCP/releases/download/v${VERSION}/${file}`);
assert.equal(pkg.fileSha256, createHash("sha256").update(readFileSync(mcpbPath)).digest("hex"));

const work = mkdtempSync(join(tmpdir(), "Godot MCP "));
const extensionPath = join(work, "extension");
const project = join(work, "my game");
const client = new Client({ name: "check-mcpb", version: "1" });
try {
  assert.ok(await unpackExtension({ mcpbPath, outputDir: extensionPath, silent: true }));
  const manifestPath = join(extensionPath, "manifest.json");
  assert.ok(validateManifest(manifestPath));
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  assert.equal(manifest.version, VERSION);
  for (const path of [
    "LICENSE",
    "THIRD_PARTY_NOTICES.md",
    "agent-skill/SKILL.md",
    "agent-skill/gotchas.md",
    "agent-skill/AGENTS-snippet.md",
    "logo.png",
  ]) {
    const source = join(root, path.startsWith("agent-skill/") || path === "logo.png" ? "docs" : "", path);
    assert.ok(readFileSync(join(extensionPath, path)).equals(readFileSync(source)), `Check ${path} in the bundle.`);
  }
  const options = { manifest, extensionPath, systemDirs: {}, pathSeparator: sep };
  assert.equal(await getMcpConfigForManifest(options), undefined, "A project must be selected first.");
  mkdirSync(project);
  writeFileSync(join(project, "project.godot"), 'config_version=5\n[application]\nconfig/name="Bundle Test"\n');
  const config = await getMcpConfigForManifest({ ...options, userConfig: { project } });
  assert.deepEqual(config.args, [project]);
  await client.connect(
    new StdioClientTransport({
      command: config.command,
      args: config.args,
      env: { GODOT_MCP_CHECK_UPDATES: "0" },
    }),
  );
  assert.equal(client.getServerVersion().version, VERSION);
  const { tools } = await client.listTools();
  assert.ok(tools.some((tool) => tool.name === "godot_project"));
  const install = await client.callTool({ name: "godot_project", arguments: { action: "install_addon" } });
  assert.ok(!install.isError, JSON.stringify(install.content));
  const status = await client.callTool({ name: "godot_status", arguments: { action: "get" } });
  const info = JSON.parse(status.content[0].text);
  assert.equal(info.project.name, "Bundle Test");
  assert.deepEqual(info.project.addon, { files: true, plugin: true, autoload: true });
  assert.ok(readFileSync(join(project, "addons/godot_mcp/plugin.cfg"), "utf8").includes(`version="${VERSION}"`));
  console.log(`check-mcpb: ok (${process.platform}, ${VERSION}, ${tools.length} tools, addon installed)`);
} finally {
  await client.close();
  rmSync(work, { recursive: true, force: true });
}
