/** Finds the project's test framework and its test files and test functions, from the sources. */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { fail } from "../errors.ts";
import { outline } from "../project/gdscript.ts";
import { within, Project } from "../project/paths.ts";
import { basePath, ProjectIndex } from "../project/refs.ts";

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
    } else if (/\.gd$/i.test(name)) out.push(full);
  }
}

function testNames(source: string): string[] {
  return [...new Set([...source.matchAll(/^func\s+(test_\w+)\s*\(/gm)].map((m) => m[1]!))];
}

interface GutConfig {
  dirs?: string[];
  tests?: string[];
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

/** The scripts and folders to test, as res:// paths; undefined for the project's own selection. */
export function selectedPaths(project: Project, framework: Framework, path?: string | string[]): string[] | undefined {
  if (!path) return undefined;
  const paths = [...new Set([path].flat().map((p) => project.normalize(p)))];
  const gone = paths.filter((p) => !existsSync(project.abs(p)));
  if (gone.length)
    fail(`${gone.join(", ")} ${gone.length > 1 ? "do" : "does"} not exist; see godot_test {action: "discover"}.`);
  // The runners stop or say nothing when they get another file.
  const other = paths.filter((p) => !/\.(gd|cs)$/i.test(p) && !statSync(project.abs(p)).isDirectory());
  if (other.length) fail(`${other.join(", ")} cannot hold tests; pass test scripts or folders in \`path\`.`);
  // GdUnit4's suite scanner silently skips uppercase extensions even for explicit files.
  if (framework === "gdunit") {
    const skipped = paths.find(
      (p) => /\.(gd|cs)$/i.test(p) && !/\.(gd|cs)$/.test(p) && statSync(project.abs(p)).isFile(),
    );
    if (skipped) fail(`GdUnit4 skips ${skipped}; rename its extension to lowercase and retry.`);
  }
  return paths;
}

/** Whether a file, or the test of a result, is `path` or inside it. */
export function isUnder(path: string, id: string): boolean {
  // GdUnit4's report leaves out the extension, so its C# suites are listed as .gd too.
  const script = path.replace(/\.cs$/i, ".gd");
  return id.startsWith(/(\.gd|\/)$/i.test(script) ? script : `${path}/`);
}

/** `paths` without those that a listed folder brings in: GdUnit4 runs a suite once per mention. */
export function withoutCovered(project: Project, paths: string[]): string[] {
  // GdUnit4 does not look into folders with .gdignore, so what is listed from there stays.
  const ignored = (folder: string, path: string) => {
    const top = project.abs(folder);
    for (let dir = dirname(project.abs(path)); within(top, dir); dir = dirname(dir))
      if (existsSync(join(dir, ".gdignore"))) return true;
    return false;
  };
  return paths.filter((p) => !paths.some((f) => f !== p && isUnder(f, p) && !ignored(f, p)));
}

/** Test files with their tests. With `paths`, those that a run of these paths selects. */
export function discover(root: string, framework: Framework, paths?: string[]): TestFile[] {
  const res = (abs: string) => `res://${relative(root, abs).split("\\").join("/")}`;
  const files = new Set<string>();
  // A run by path does not use GUT's config.
  const config = framework === "gut" && !paths ? gutConfig(root) : undefined;
  const prefix = framework === "gdunit" ? "" : (config?.prefix ?? "test_");
  const suffix = config?.suffix ?? ".gd";
  const subdirs = config?.include_subdirs ?? !config;
  const project = new Project(root);
  const dirs = config ? (config.dirs ?? []) : framework === "builtin" ? ["tests"] : testDirs(root);
  for (const test of config?.tests ?? []) {
    const file = project.abs(project.normalize(test));
    if (/\.gd$/i.test(file) && existsSync(file) && statSync(file).isFile()) files.add(file);
  }
  for (const path of paths ?? dirs) {
    const start = project.abs(config ? project.normalize(path) : path);
    if (paths && !statSync(start).isDirectory()) {
      if (/\.gd$/i.test(start)) files.add(start);
      continue;
    }
    const found: string[] = [];
    walk(start, found);
    for (const f of found) {
      if (!subdirs && relative(start, f).includes(sep)) continue;
      if (basename(f).startsWith(prefix) && (framework === "builtin" || f.endsWith(suffix))) files.add(f);
    }
  }
  // Only suites with project-specific bases need the project index.
  let index: ProjectIndex | undefined;
  let classes: Map<string, string> | undefined;
  function isSuite(path: string, source: string): boolean {
    const seen = new Set<string>();
    while (!seen.has(path)) {
      seen.add(path);
      const { extends: base, class_name } = outline(source);
      if (base === "GdUnitTestSuite" || class_name === "GdUnitTestSuite") return true;
      if (!base) return false;
      index ??= new ProjectIndex(project);
      const parent = /^["']/.test(base) ? basePath(index, path, base) : (classes ??= index.classNames()).get(base);
      if (!parent || !parent.startsWith("res://")) return false;
      path = parent;
      source = index.cache.get(path) ?? "";
    }
    return false;
  }
  const found: TestFile[] = [];
  for (const file of [...files].sort()) {
    const path = res(file);
    const source = readFileSync(file, "utf8");
    const tests = testNames(source);
    if (tests.length && (framework !== "gdunit" || isSuite(path, source))) found.push({ path, tests });
  }
  return found;
}
