// The public repository has one snapshot per release. Track when each shipped component
// last changed so even users skipping releases can compare against their installed version.
import { execFileSync } from "node:child_process";

/** @param {...string} args */
function git(...args) {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

/** @type {string[]} */
const tags = git("tag", "--merged", "HEAD", "--sort=-version:refname")
  .split("\n")
  .filter((name) => /^v\d+\.\d+\.\d+$/.test(name));
if (!tags.length || tags[0] !== process.env.GITHUB_REF_NAME) throw new Error("Expected the latest stable release tag.");

/**
 * Walk back through consecutive snapshots with the same contents.
 * @param {string} folder
 * @param {string[]} diffOptions
 * @returns {string}
 */
function lastChanged(folder, diffOptions = []) {
  let current = tags[0];
  for (const previous of tags.slice(1)) {
    if (git("diff", "--name-only", ...diffOptions, previous, current, "--", folder)) break;
    current = previous;
  }
  return current;
}

// Every release bumps plugin.cfg, even when the addon code is unchanged.
const addon = lastChanged("addons/godot_mcp", ['-I^version="[0-9.]*"$']);
const skills = lastChanged("docs/agent-skill");
console.log(`\nLast changed: Godot addon ${addon}, agent skills ${skills}.`);
