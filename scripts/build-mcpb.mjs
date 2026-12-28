// Run on the Linux release runner after all three native archives are in dist/.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { packExtension } from "@anthropic-ai/mcpb";
import { VERSION } from "../server/src/version.ts";

const root = resolve(import.meta.dirname, "..");
const dist = join(root, "dist");
const name = `godot-mcp-${VERSION}`;
const repository = "https://github.com/Rui-Duarte-Oliveira/GodotMCP";
const description = "Edit scenes, debug GDScript and playtest games locally in the Godot 4 editor.";
const manifest = {
  manifest_version: "0.2",
  name: "godot-mcp",
  display_name: "Godot MCP",
  version: VERSION,
  description,
  long_description:
    "Select the folder containing project.godot, then ask your agent to install the Godot MCP addon. " +
    "Save your work before an agent starts and wait until it finishes before you change the project again. " +
    "Supports Windows and Linux on x64 and macOS on Apple silicon (experimental). " +
    "Company and paid client work require a separate agreement.",
  author: { name: "Rui Duarte Pinto Oliveira" },
  homepage: repository,
  documentation: `${repository}/blob/v${VERSION}/docs/install.md`,
  license: "Godot MCP Community License 1.0",
  icon: "logo.png",
  compatibility: { platforms: ["linux", "win32", "darwin"] },
  user_config: {
    project: {
      type: "directory",
      title: "Godot project",
      description: "Choose the folder containing project.godot.",
      required: true,
    },
  },
  server: {
    type: "binary",
    entry_point: "server/linux-x64/godot-mcp",
    mcp_config: {
      command: "${__dirname}/server/linux-x64/godot-mcp",
      args: ["${user_config.project}"],
      platform_overrides: {
        win32: { command: "${__dirname}/server/windows-x64/godot-mcp.exe" },
        darwin: { command: "${__dirname}/server/macos-arm64/godot-mcp" },
      },
    },
  },
  tools_generated: true,
};

const json = (data) => JSON.stringify(data, null, 2) + "\n";
const bundle = join(dist, `${name}.mcpb`);
const stage = mkdtempSync(join(dist, "mcpb-"));
try {
  // The official packer preserves the executable bits only on Unix.
  if (process.platform !== "linux") throw new Error("Assemble the universal MCPB on Linux.");
  for (const platform of ["linux-x64", "macos-arm64", "windows-x64"]) {
    const dir = join(stage, "server", platform);
    mkdirSync(dir, { recursive: true });
    const archive = join(dist, `${name}-${platform}`);
    if (platform === "windows-x64") {
      execFileSync("unzip", ["-q", `${archive}.zip`, "godot-mcp.exe", "-d", dir]);
    } else {
      execFileSync("tar", ["-xzf", `${archive}.tar.gz`, "-C", dir, "godot-mcp"]);
      chmodSync(join(dir, "godot-mcp"), 0o755);
    }
  }
  execFileSync("tar", [
    "-xzf",
    `${join(dist, name)}-linux-x64.tar.gz`,
    "-C",
    stage,
    "LICENSE",
    "THIRD_PARTY_NOTICES.md",
    "agent-skill",
  ]);
  copyFileSync(join(root, "docs", "logo.png"), join(stage, manifest.icon));
  writeFileSync(join(stage, "manifest.json"), json(manifest));
  if (!(await packExtension({ extensionPath: stage, outputPath: bundle }))) throw new Error("MCPB packaging failed.");
} finally {
  rmSync(stage, { recursive: true, force: true });
}

// Only this metadata goes to the registry. GitHub hosts the bundle.
const server = {
  $schema: "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json",
  name: "io.github.Rui-Duarte-Oliveira/godot-mcp",
  title: manifest.display_name,
  description,
  repository: { url: repository, source: "github" },
  version: VERSION,
  packages: [
    {
      registryType: "mcpb",
      identifier: `${repository}/releases/download/v${VERSION}/${name}.mcpb`,
      fileSha256: createHash("sha256").update(readFileSync(bundle)).digest("hex"),
      transport: { type: "stdio" },
    },
  ],
};
writeFileSync(join(dist, "server.json"), json(server));
