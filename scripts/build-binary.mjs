#!/usr/bin/env node
// Builds the single-file program for this system (a Node single executable application) and the
// archive users download: dist/godot-mcp-<version>-linux-x64.tar.gz, …-macos-arm64.tar.gz or
// …-windows-x64.zip.
// Usage: npm run build
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { inject } from "postject";
import { packPayload } from "../server/src/payload.ts";
import { VERSION } from "../server/src/version.ts";
import { bundleServer } from "./bundle.mjs";
import { writeNotices } from "./notices.mjs";

const root = resolve(import.meta.dirname, "..");
const WINDOWS = process.platform === "win32";
const MACOS = process.platform === "darwin";

const pinned = readFileSync(join(root, ".node-version"), "utf8").trim();
if (process.version !== `v${pinned}`) {
  console.error(`Build with Node ${pinned} (currently ${process.version}) using node scripts/provision-toolchain.mjs.`);
  process.exit(1);
}
// Node's single executable applications do not support macOS on x64.
const system = { "linux-x64": "linux-x64", "win32-x64": "windows-x64", "darwin-arm64": "macos-arm64" }[
  `${process.platform}-${process.arch}`
];
if (!system) {
  console.error(
    `Builds run on Linux x64, Windows x64 or macOS on Apple silicon, not ${process.platform} ${process.arch}.`,
  );
  process.exit(1);
}

const dist = join(root, "dist");
const build = join(dist, "build");
const programName = WINDOWS ? "godot-mcp.exe" : "godot-mcp";
const program = join(dist, programName);
const archive = join(dist, `godot-mcp-${VERSION}-${system}.${WINDOWS ? "zip" : "tar.gz"}`);
rmSync(build, { recursive: true, force: true });
mkdirSync(build, { recursive: true });

const started = Date.now();
const step = (what) => console.log(`${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s  ${what}`);
const mb = (bytes) => `${(bytes / 1048576).toFixed(1)} MB`;

// Payload: what the server reads at run time besides its code, unpacked on first use (server/src/assets.ts).
function filesUnder(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => {
      const abs = join(e.parentPath, e.name);
      return { path: relative(root, abs).split(sep).join("/"), data: readFileSync(abs) };
    });
}
const koffiNative = join(
  root,
  "node_modules",
  "koffi",
  "build",
  "koffi",
  `${process.platform}_${process.arch}`,
  "koffi.node",
);
const pluginFiles = [
  "docs/agent-skill/SKILL.md",
  "docs/agent-skill/gotchas.md",
  "docs/logo.png",
  "LICENSE",
  "THIRD_PARTY_NOTICES.md",
];
const files = [
  ...filesUnder(join(root, "addons", "godot_mcp")),
  ...filesUnder(join(root, "docs-data")),
  ...pluginFiles.map((path) => ({ path, data: readFileSync(join(root, path)) })),
]
  .sort((a, b) => a.path.localeCompare(b.path))
  .concat({ path: "koffi/koffi.node", data: readFileSync(koffiNative) });
const payload = packPayload(files);
const payloadFile = join(build, "payload");
writeFileSync(payloadFile, payload);
step(`payload: ${files.length} files, ${mb(payload.length)} gzipped`);

// The payload's hash names its unpack folder, so a new build never reuses an old folder.
const { code, metafile } = await bundleServer(createHash("sha256").update(payload).digest("hex"));
step(`bundle: ${mb(code.length)}`);

const main = join(build, "godot-mcp.cjs");
writeFileSync(main, code);

const seaConfig = join(build, "sea-config.json");
const blobFile = join(build, "sea-prep.blob");
writeFileSync(
  seaConfig,
  JSON.stringify({
    main,
    output: blobFile,
    disableExperimentalSEAWarning: true,
    useCodeCache: true,
    assets: { payload: payloadFile },
  }),
);
execFileSync(process.execPath, ["--experimental-sea-config", seaConfig], { stdio: "inherit" });
step(`blob: ${mb(readFileSync(blobFile).length)}`);

// Node 24.18 has --experimental-sea-config but not --build-sea, so postject injects the blob.
// Built aside and moved into place: Linux refuses to overwrite a program that is running.
const fresh = join(build, programName);
copyFileSync(process.execPath, fresh);
if (!WINDOWS) chmodSync(fresh, 0o755);
// Adding the blob breaks Node's signature, and Apple silicon runs only signed programs.
if (MACOS) execFileSync("codesign", ["--remove-signature", fresh]);
await inject(fresh, "NODE_SEA_BLOB", readFileSync(blobFile), {
  sentinelFuse: "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2",
  ...(MACOS ? { machoSegmentName: "NODE_SEA" } : {}),
});
if (MACOS) execFileSync("codesign", ["--sign", "-", fresh]);
renameSync(fresh, program);
step(`program: ${program} (${mb(readFileSync(program).length)})`);

const packages = writeNotices(metafile, join(build, "THIRD_PARTY_NOTICES.md"));
// The standalone installer also carries the notices, before the final bundle is available.
const notices = (folder) => readFileSync(join(folder, "THIRD_PARTY_NOTICES.md"), "utf8").replaceAll("\r\n", "\n");
if (notices(build) !== notices(root)) throw new Error("Run node scripts/notices.mjs before building the plugin.");
step(`notices: ${packages} npm packages`);

// The archive holds exactly what users get: the program, its install guide, LICENSE, the notices
// and the agent skill.
const stage = join(build, "archive");
mkdirSync(stage);
copyFileSync(program, join(stage, programName));
if (!WINDOWS) chmodSync(join(stage, programName), 0o755);
copyFileSync(join(root, "docs", "archive", "INSTALL.md"), join(stage, "INSTALL.md"));
copyFileSync(join(root, "LICENSE"), join(stage, "LICENSE"));
copyFileSync(join(build, "THIRD_PARTY_NOTICES.md"), join(stage, "THIRD_PARTY_NOTICES.md"));
// The standalone skill is also available for clients without plugin support.
mkdirSync(join(stage, "agent-skill"));
for (const name of ["SKILL.md", "gotchas.md", "AGENTS-snippet.md"])
  copyFileSync(join(root, "docs", "agent-skill", name), join(stage, "agent-skill", name));
rmSync(archive, { force: true });
const members = [programName, "INSTALL.md", "LICENSE", "THIRD_PARTY_NOTICES.md", "agent-skill"];
if (WINDOWS) {
  // bsdtar ships with Windows 10+; another tar earlier on PATH (Git's) cannot write zip.
  const tar = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
  execFileSync(tar, ["-a", "-cf", archive, "-C", stage, ...members]);
} else {
  // Owner 0: the archive must not carry the builder's user name.
  const owner = MACOS ? ["--uid", "0", "--gid", "0"] : ["--owner=0", "--group=0"];
  execFileSync("tar", ["-czf", archive, ...owner, "--numeric-owner", "-C", stage, ...members], {
    // Without this, macOS adds a "._" file for each file's extended attributes.
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
}
step(`archive: ${archive} (${mb(readFileSync(archive).length)})`);
