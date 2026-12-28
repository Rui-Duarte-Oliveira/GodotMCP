// Exercise the native installer without touching the developer's personal marketplace.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { VERSION } from "../server/src/version.ts";

const root = resolve(import.meta.dirname, "..");
const binary = process.platform === "win32" ? "godot-mcp.exe" : "godot-mcp";
const program = join(root, "dist", binary);
const home = mkdtempSync(join(tmpdir(), "Godot plugin "));
const env = {
  ...process.env,
  HOME: home,
  USERPROFILE: home,
  CODEX_HOME: join(home, ".codex"),
  LOCALAPPDATA: join(home, "Local"),
  APPDATA: join(home, "Roaming"),
  XDG_CACHE_HOME: join(home, ".cache"),
};
const file = join(home, ".agents/plugins/marketplace.json");
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const install = () => execFileSync(program, ["--install-plugin"], { env, cwd: home, stdio: "pipe" });
const refuse = () => {
  const before = readFileSync(file, "utf8");
  assert.equal(spawnSync(program, ["--install-plugin"], { env, cwd: home }).status, 1);
  assert.equal(readFileSync(file, "utf8"), before);
};

try {
  install();
  const catalog = read(file);
  assert.equal(catalog.plugins.length, 1);
  const plugin = catalog.plugins[0];
  assert.equal(plugin.name, "godot-mcp");
  const dir = join(home, plugin.source.path);
  const manifest = read(join(dir, "plugin.json"));
  assert.equal(manifest.version, VERSION);
  assert.equal(manifest.name, plugin.name);
  const command = read(join(dir, "mcp.json")).mcpServers.godot;
  assert.deepEqual(command, { type: "stdio", command: "./" + binary });
  for (const [source, target] of [
    ["LICENSE", "LICENSE"],
    ["THIRD_PARTY_NOTICES.md", "THIRD_PARTY_NOTICES.md"],
    ["docs/logo.png", manifest.extensions["com.openai"].interface.logo],
    ["docs/agent-skill/SKILL.md", "skills/godot-mcp/SKILL.md"],
    ["docs/agent-skill/gotchas.md", "skills/godot-mcp/gotchas.md"],
  ])
    assert.ok(readFileSync(join(dir, target)).equals(readFileSync(join(root, source))), target);
  execFileSync(process.execPath, [join(root, "scripts/check-binary.mjs"), join(dir, command.command)], {
    env,
    stdio: "inherit",
  });
  assert.ok(!existsSync(join(env.CODEX_HOME, "config.toml")));

  const other = { name: "unrelated", source: "./other" };
  const old = { ...plugin, source: { ...plugin.source, path: "./.agents/plugins/godot-mcp/3.3.2" } };
  const custom = { name: "my-tools", interface: { displayName: "My tools" }, plugins: [other, old] };
  writeFileSync(file, JSON.stringify(custom));
  install();
  install();
  assert.deepEqual(read(file), { ...custom, plugins: [other, plugin] });
  writeFileSync(file, JSON.stringify({ ...custom, plugins: [{ name: plugin.name, source: "./other" }] }));
  refuse();
  writeFileSync(file, JSON.stringify(catalog));
  writeFileSync(join(dir, "mcp.json"), "{}");
  refuse();
  assert.deepEqual(read(join(dir, "mcp.json")), {});
  writeFileSync(file, "{");
  refuse();
  console.log(`check-plugin: ok (${process.platform}, ${VERSION}, install, update and conflicts)`);
} finally {
  rmSync(home, { recursive: true, force: true });
}
