/** Finds the project's test framework and its test files and test functions, from the sources. */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { fail } from "../errors.ts";

export type Framework = "gut" | "gdunit" | "builtin";

export interface TestFile {
  path: string;
  tests: string[];
}

export const GUT_CLI = "addons/gut/gut_cmdln.gd";
export const GDUNIT_CLI = "addons/gdUnit4/bin/GdUnitCmdTool.gd";
export const BUILTIN_RUNNER = "addons/godot_mcp/testing/runner.gd";

export function detectFramework(root: string, wanted?: Framework): Framework {
  const has = {
    gut: existsSync(join(root, GUT_CLI)),
    gdunit: existsSync(join(root, GDUNIT_CLI)),
    builtin: existsSync(join(root, BUILTIN_RUNNER)),
  };
  if (wanted) {
    if (!has[wanted]) {
      const fix =
        wanted === "builtin"
          ? "install the addon with `godot-mcp install`"
          : `install ${wanted === "gut" ? "GUT (addons/gut)" : "GdUnit4 (addons/gdUnit4)"}`;
      fail(`The project has no ${wanted} runner; ${fix}.`);
    }
    return wanted;
  }
  if (has.gut && has.gdunit) return discover(root, "gut").length || !discover(root, "gdunit").length ? "gut" : "gdunit";
  if (has.gut) return "gut";
  if (has.gdunit) return "gdunit";
  if (has.builtin) return "builtin";
  fail(
    "No test runner found; install GUT or GdUnit4, or the Godot MCP addon (`godot-mcp install`) for the built-in runner.",
  );
}

function walk(dir: string, out: string[], depth = 0): void {
  if (!existsSync(dir) || depth > 10) return;
  for (const name of readdirSync(dir)) {
    if (name.startsWith(".")) continue;
    const full = join(dir, name);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      if (!existsSync(join(full, ".gdignore"))) walk(full, out, depth + 1);
    } else if (name.endsWith(".gd")) out.push(full);
  }
}

function testNames(source: string): string[] {
  return [...new Set([...source.matchAll(/^func\s+(test_\w+)\s*\(/gm)].map((m) => m[1]!))];
}

interface GutConfig {
  dirs?: string[];
  prefix?: string;
  suffix?: string;
  include_subdirs?: boolean;
}

export function gutConfig(root: string): GutConfig | undefined {
  const file = join(root, ".gutconfig.json");
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as GutConfig;
  } catch {
    fail(".gutconfig.json is not valid JSON; fix it or delete it.");
  }
}

/** Default test folders that exist: res://test and res://tests. */
export function testDirs(root: string): string[] {
  return ["test", "tests"].filter((d) => existsSync(join(root, d)));
}

export function discover(root: string, framework: Framework): TestFile[] {
  const res = (abs: string) => `res://${relative(root, abs).split("\\").join("/")}`;
  const files: string[] = [];
  if (framework === "gut") {
    const config = gutConfig(root);
    const dirs = config?.dirs?.map((d) => d.replace(/^res:\/\//, "")) ?? testDirs(root);
    const prefix = config?.prefix ?? "test_";
    const suffix = config?.suffix ?? ".gd";
    for (const dir of dirs) {
      const found: string[] = [];
      walk(join(root, dir), found);
      const subdirs = config?.include_subdirs ?? !config;
      for (const f of found) {
        const name = basename(f);
        if (!subdirs && relative(join(root, dir), f).includes(sep)) continue;
        if (name.startsWith(prefix) && name.endsWith(suffix)) files.push(f);
      }
    }
  } else if (framework === "gdunit") {
    const found: string[] = [];
    for (const dir of testDirs(root)) walk(join(root, dir), found);
    for (const f of found) if (/^extends\s+GdUnitTestSuite\b/m.test(readFileSync(f, "utf8"))) files.push(f);
  } else {
    const found: string[] = [];
    walk(join(root, "tests"), found);
    for (const f of found) if (basename(f).startsWith("test_")) files.push(f);
  }
  return files
    .sort()
    .map((f) => ({ path: res(f), tests: testNames(readFileSync(f, "utf8")) }))
    .filter((f) => f.tests.length > 0);
}
