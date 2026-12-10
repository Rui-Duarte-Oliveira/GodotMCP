#!/usr/bin/env node
// Downloads the exact Node from .node-version (with the npm it bundles) into gitignored
// tools/node/, checked against the release's SHASUMS256.txt, without touching the system Node.
// CI uses actions/setup-node with .node-version instead.
// Usage: node scripts/provision-toolchain.mjs [--force]
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const root = resolve(import.meta.dirname, "..");
const version = readFileSync(join(root, ".node-version"), "utf8").trim();
if (!/^\d+\.\d+\.\d+$/.test(version)) fail(`.node-version must be an exact version like 24.18.0, not "${version}".`);
const windows = process.platform === "win32";
const platform = { win32: "win", linux: "linux", darwin: "darwin" }[process.platform];
if (!platform || !["x64", "arm64"].includes(process.arch))
  fail(`No official Node build for ${process.platform}/${process.arch}; install Node ${version} by hand.`);
const base = `node-v${version}-${platform}-${process.arch}`;
const archive = `${base}${windows ? ".zip" : ".tar.gz"}`;
const dir = join(root, "tools", "node");
const bin = windows ? join(dir, base) : join(dir, base, "bin");
const node = join(bin, windows ? "node.exe" : "node");
const npmCli = join(dir, base, ...(windows ? [] : ["lib"]), "node_modules", "npm", "bin", "npm-cli.js");

if (process.argv.includes("--force") || nodeVersion() !== `v${version}`) {
  const release = `https://nodejs.org/dist/v${version}/`;
  const downloads = join(dir, "downloads");
  mkdirSync(downloads, { recursive: true });
  const sums = await (await get(`${release}SHASUMS256.txt`)).text();
  const expected = sums
    .split(/\r?\n/)
    .find((l) => l.trim().endsWith(` ${archive}`))
    ?.split(/\s+/)[0];
  if (!expected) fail(`SHASUMS256.txt of Node ${version} lists no ${archive}.`);
  const file = join(downloads, archive);
  console.log(`downloading ${release}${archive}`);
  await pipeline(Readable.fromWeb((await get(`${release}${archive}`)).body), createWriteStream(file));
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  if (hash.digest("hex") !== expected) fail(`${archive} does not match SHASUMS256.txt; delete ${file} and retry.`);
  rmSync(join(dir, base), { recursive: true, force: true });
  // The system tar: bsdtar, which reads .zip too, ships with Windows 10 and later.
  const untar = spawnSync("tar", ["-xf", file, "-C", dir], { stdio: "inherit" });
  if (untar.status !== 0) fail(`tar could not extract ${file}.`);
  if (nodeVersion() !== `v${version}`)
    fail(`${node} does not run after extraction; delete ${join(dir, base)} and retry.`);
}

const npm = spawnSync(node, [npmCli, "--version"], { encoding: "utf8" }).stdout?.trim();
console.log(`Node ${version} with npm ${npm || "(missing)"} is in ${bin}`);
console.log(windows ? `Use it in PowerShell: $env:PATH = "${bin};" + $env:PATH` : `Use it: export PATH=${bin}:$PATH`);

function nodeVersion() {
  return existsSync(node) ? spawnSync(node, ["--version"], { encoding: "utf8" }).stdout?.trim() : undefined;
}

async function get(url) {
  const response = await fetch(url);
  if (!response.ok) fail(`${url} answered HTTP ${response.status}; check .node-version.`);
  return response;
}

function fail(message) {
  console.error(`provision-toolchain: ${message}`);
  process.exit(1);
}
