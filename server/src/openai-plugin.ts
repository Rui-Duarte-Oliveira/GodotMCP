import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { isSea } from "node:sea";
import { z } from "zod";
import { payloadRoot } from "./assets.ts";
import { versionAtLeast } from "./config.ts";
import { fail } from "./errors.ts";
import { VERSION } from "./version.ts";

const name = "godot-mcp";
const homepage = "https://github.com/Rui-Duarte-Oliveira/GodotMCP";
const schema = "https://agent-plugins.org/schemas/1.0.0";
const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";

function entry(path: string) {
  return {
    name,
    source: { source: "local", path },
    policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" },
    category: "Developer Tools",
  };
}

// The public Git marketplace uses the program on PATH. Personal installs carry their own copy.
function writePlugin(dir: string, root: string, executable?: string) {
  const command = executable ? (process.platform === "win32" ? "./godot-mcp.exe" : "./godot-mcp") : "godot-mcp";
  const skill = join(dir, "skills", name);
  mkdirSync(skill, { recursive: true });
  mkdirSync(join(dir, "assets"));
  for (const file of ["SKILL.md", "gotchas.md"])
    copyFileSync(join(root, "docs", "agent-skill", file), join(skill, file));
  for (const file of ["LICENSE", "THIRD_PARTY_NOTICES.md"]) copyFileSync(join(root, file), join(dir, file));
  copyFileSync(join(root, "docs", "logo.png"), join(dir, "assets", "logo.png"));
  if (executable) copyFileSync(executable, join(dir, command));
  const description = "Edit scenes, debug GDScript and playtest games in Godot 4.";
  const author = "Rui Duarte Pinto Oliveira";
  writeFileSync(
    join(dir, "plugin.json"),
    json({
      $schema: `${schema}/plugin.schema.json`,
      name,
      version: VERSION,
      description,
      author: { name: author },
      homepage,
      repository: homepage,
      license: "Godot MCP Community License 1.0",
      extensions: {
        "com.openai": {
          requires_local_executor: true,
          interface: {
            displayName: "Godot MCP",
            shortDescription: description,
            developerName: author,
            longDescription:
              (executable ? "Includes the local server and agent skill." : "Requires godot-mcp on PATH.") +
              " Save your work before an agent starts and wait until it finishes before you change the project again. " +
              "Company and paid client work require a separate agreement.",
            category: "Developer Tools",
            capabilities: ["Read", "Write"],
            websiteURL: homepage,
            logo: "./assets/logo.png",
            composerIcon: "./assets/logo.png",
            defaultPrompt: ["Check this Godot project and help me set up the Godot MCP addon."],
          },
        },
      },
    }),
  );
  writeFileSync(
    join(dir, "mcp.json"),
    json({
      $schema: `${schema}/mcp.schema.json`,
      mcpServers: { godot: { type: "stdio", command } },
    }),
  );
}

export function writeRepoMarketplace(root: string) {
  const dir = join(root, ".agents", "plugins");
  mkdirSync(dir, { recursive: true });
  writePlugin(join(root, "plugins", name), root);
  writeFileSync(
    join(dir, "marketplace.json"),
    json({
      name: "godot-tools",
      interface: { displayName: "Godot MCP" },
      plugins: [entry("./plugins/godot-mcp")],
    }),
  );
}

const marketplace = z.looseObject({
  name: z.string().regex(/^[\w-][\w.-]*$/),
  plugins: z.array(z.looseObject({ name: z.string() })),
});

function existing(file: string) {
  const st = lstatSync(file, { throwIfNoEntry: false });
  if (!st) return;
  if (!st.isFile()) fail(`Use a regular file for ${file} before installing the plugin.`);
  return readFileSync(file, "utf8");
}

function readCatalog(file: string, before?: string) {
  if (before === undefined) return { name: "personal", plugins: [] };
  try {
    return marketplace.parse(JSON.parse(before));
  } catch {
    fail(`Check the marketplace name and plugins in ${file} before installing Godot MCP.`);
  }
}

// An existing copy might contain local edits or extra hooks. Don't enable it as our own.
function samePlugin(dir: string, expected: string): boolean {
  const st = lstatSync(dir);
  if (st.isFile()) return lstatSync(expected).isFile() && readFileSync(dir).equals(readFileSync(expected));
  if (!st.isDirectory() || !lstatSync(expected).isDirectory()) return false;
  const files = readdirSync(expected);
  return (
    files.length === readdirSync(dir).length &&
    files.every((file) => existsSync(join(dir, file)) && samePlugin(join(dir, file), join(expected, file)))
  );
}

function register() {
  if (!isSea()) fail("Run --install-plugin from the program in the release archive.");
  const folder = join(homedir(), ".agents", "plugins");
  const file = join(folder, "marketplace.json");
  const before = existing(file);
  const catalog = readCatalog(file, before);
  const path = `./.agents/plugins/godot-mcp/${VERSION}`;
  const matches = catalog.plugins.filter((p) => p.name === name);
  const current = matches[0];
  if (current) {
    const source = z.object({ source: z.literal("local"), path: z.string() }).safeParse(current.source);
    const old = source.success && /^\.\/\.agents\/plugins\/godot-mcp\/(\d+\.\d+\.\d+)$/.exec(source.data.path);
    if (matches.length !== 1 || !old) fail(`Resolve the existing godot-mcp entry in ${file} before installing.`);
    if (!versionAtLeast(VERSION, old[1]!)) fail("Use the newer Godot MCP plugin already in your marketplace.");
    current.source = entry(path).source;
  } else catalog.plugins.push(entry(path));

  const parent = join(folder, name);
  for (const part of [join(homedir(), ".agents"), folder, parent]) {
    mkdirSync(part, { recursive: true });
    if (!lstatSync(part).isDirectory()) fail(`Use a regular directory for ${part} before installing Godot MCP.`);
  }
  const dir = join(parent, VERSION);
  const temp = mkdtempSync(join(parent, ".install-"));
  try {
    const staged = join(temp, "plugin");
    writePlugin(staged, payloadRoot(), process.execPath);
    if (!lstatSync(dir, { throwIfNoEntry: false })) {
      renameSync(staged, dir);
    } else if (!samePlugin(dir, staged)) {
      fail(`Move the existing folder ${dir} aside and run the installer again.`);
    }
    if (before !== json(catalog)) {
      const next = join(temp, "marketplace.json");
      writeFileSync(next, json(catalog), { mode: 0o600 });
      if (existing(file) !== before) fail("The marketplace changed during installation. Run the installer again.");
      renameSync(next, file);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  return `${name}@${catalog.name}`;
}

export function installPlugin(args: string[]) {
  if (args.length && (args.length !== 1 || args[0] !== "--codex")) fail("Run godot-mcp --install-plugin [--codex].");
  const id = register();
  if (args.length) {
    const exe = process.platform === "win32" ? "codex.exe" : "codex";
    const cli = (process.env.PATH ?? "")
      .split(delimiter)
      .filter(isAbsolute)
      .map((p) => join(p, exe))
      .find(existsSync);
    if (!cli || spawnSync(cli, ["plugin", "add", id], { stdio: "inherit" }).status !== 0)
      fail(`Godot MCP is in your personal marketplace. Run codex plugin add ${id} with a recent Codex CLI.`);
    process.stderr.write("Start a new local chat in your Godot project and ask to install the Godot MCP addon.\n");
  } else {
    process.stderr.write(
      `Restart ChatGPT Desktop and install Godot MCP from Plugins, or run codex plugin add ${id}.\n`,
    );
  }
}
