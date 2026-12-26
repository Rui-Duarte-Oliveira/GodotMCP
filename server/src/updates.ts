import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { cacheHome, versionAtLeast } from "./config.ts";
import type { EditorClient } from "./editor/client.ts";
import { fail } from "./errors.ts";
import { VERSION } from "./version.ts";

const REPOSITORY: string = "Rui-Duarte-Oliveira/GodotMCP";
const CHECK_INTERVAL_MS: number = 24 * 60 * 60 * 1000;
const releaseSchema = z.object({
  tag_name: z.string().regex(/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/),
  draft: z.literal(false),
  prerelease: z.literal(false),
  body: z.string().nullish(),
});
const cacheSchema = z.object({ checked: z.number(), latest: releaseSchema.nullable() });
type Release = z.infer<typeof releaseSchema>;
type CachedRelease = z.infer<typeof cacheSchema>;

interface ComponentChanges {
  addon: boolean | undefined;
  skills: boolean | undefined;
}

interface UpdateNotice {
  tag: string;
  installed: string;
  message: string;
  changes: ComponentChanges;
  components: string;
  link: string;
  highlights: string[];
}

// Compare each component's last change with the installed version, even across skipped releases.
function componentChanges(body: string, installed: string, latest: string): ComponentChanges {
  const pattern: RegExp = /^Last changed: Godot addon v(\d+\.\d+\.\d+), agent skills v(\d+\.\d+\.\d+)\.$/m;
  const [, addon, skills] = pattern.exec(body) ?? [];
  if (!addon || !skills || !versionAtLeast(latest, addon) || !versionAtLeast(latest, skills)) {
    return { addon: undefined, skills: undefined };
  }
  return { addon: !versionAtLeast(installed, addon), skills: !versionAtLeast(installed, skills) };
}

function componentSummary({ addon, skills }: ComponentChanges): string {
  const restart: string = "Restart Godot if it was open when the server refreshed the addon.";
  if (addon === undefined)
    return `Replace the server. This release does not specify addon or skill changes. ${restart}`;
  return [
    !addon && !skills ? "Server only." : "Replace the server.",
    addon ? "Godot addon changed." : "Godot addon functionality is unchanged. Its version still updates.",
    restart,
    skills
      ? "Agent skills changed. Merge the new agent-skill/ files into any installed copies."
      : "Agent skills unchanged.",
  ].join(" ");
}

/** Join wrapped Markdown bullets and keep the first sentence of up to three changes. */
function releaseHighlights(body: string): string[] {
  return body
    .replace(/\r?\n[ \t]+/g, " ")
    .split(/\r?\n/)
    .filter((line) => /^[-*] \S/.test(line))
    .slice(0, 3)
    .map((line) => {
      const first: string = line.slice(2).split(/(?<=\.)\s/, 1)[0]!;
      return first.length > 180 ? first.slice(0, 179).replace(/\s+\S*$/, "") + "…" : first;
    });
}

export function updateNotice(data: unknown, installed: string = VERSION): UpdateNotice | undefined {
  const latest: Release | undefined = releaseSchema.safeParse(data).data;
  if (!latest) return;
  const version: string = latest.tag_name.slice(1);
  if (versionAtLeast(installed, version)) return;

  const body: string = latest.body ?? "";
  const changes: ComponentChanges = componentChanges(body, installed, version);
  return {
    tag: latest.tag_name,
    installed,
    message: `Godot MCP ${latest.tag_name} is available (installed v${installed}).`,
    changes,
    components: componentSummary(changes),
    link: `https://github.com/${REPOSITORY}/releases/tag/${latest.tag_name}`,
    highlights: releaseHighlights(body),
  };
}

export function formatUpdate(update: UpdateNotice): string {
  const { installed, tag, changes, highlights, link } = update;
  const hasUnchanged: boolean = changes.addon === false || changes.skills === false;
  const statusWidth: number = hasUnchanged ? "[UNCHANGED]".length : "[UPDATED]".length;

  function row(
    name: string,
    changed: boolean | undefined,
    action: string,
    unchanged: string = "No action needed",
  ): string {
    let status: string = "[UPDATED]";
    if (changed === undefined) {
      status = "[UNKNOWN]";
      action = "Check release notes";
    } else if (!changed) {
      status = "[UNCHANGED]";
      action = unchanged;
    }
    return `  ${status.padEnd(statusWidth)} ${name.padEnd(12)}  ${action}`;
  }

  const lines: string[] = [
    `[Godot MCP] Update available: ${installed} → ${tag.slice(1)}`,
    "",
    "Components:",
    row("MCP Server", true, "Replace the executable"),
    row(
      "Godot Addon",
      changes.addon,
      "Automatic update · Restart Godot if open",
      "Version refresh only · Restart Godot if open",
    ),
    row("Agent Skills", changes.skills, "Update your installed skill files"),
  ];
  if (highlights.length) {
    lines.push("", "What's new:", ...highlights.map((line) => "  • " + line.replaceAll("`", "")));
  }
  return [...lines, "", "Download & release notes:", link].join("\n");
}

function cacheFile(failed = false): string {
  // A late failure from another server must never replace a successful check.
  return join(cacheHome(), "godot-mcp", failed ? "release-failed.json" : "release.json");
}

async function fetchLatest(): Promise<Release> {
  const response: Response = await fetch(`https://api.github.com/repos/${REPOSITORY}/releases/latest`, {
    headers: { "User-Agent": "godot-mcp" },
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);
  return releaseSchema.parse(await response.json());
}

function readCache(file: string, now: number): CachedRelease | undefined {
  try {
    const saved: CachedRelease = cacheSchema.parse(JSON.parse(readFileSync(file, "utf8")));
    if (saved.checked <= now && now < saved.checked + CHECK_INTERVAL_MS) return saved;
  } catch {
    // A missing or incomplete cache needs a fresh check.
  }
}

async function saveCache(latest: Release | null): Promise<void> {
  const file: string = cacheFile(latest === null);
  const temp: string = `${file}.${randomUUID()}.tmp`;
  try {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(temp, JSON.stringify({ checked: Date.now(), latest }));
    await rename(temp, file);
  } catch {
    // A read-only cache must not prevent a notice.
    await rm(temp, { force: true }).catch(() => {});
  }
}

export async function checkUpdateCommand(): Promise<string> {
  const latest: Release = await fetchLatest().catch(() =>
    fail(
      `Could not check GitHub for updates. Try again later or visit https://github.com/${REPOSITORY}/releases/latest`,
    ),
  );
  await saveCache(latest);
  const update: UpdateNotice | undefined = updateNotice(latest);
  if (!update) return `Godot MCP ${VERSION} is up to date.`;
  return formatUpdate(update);
}

export class UpdateCheck {
  private nextCheckAt: number = 0;
  private update?: UpdateNotice;
  private announcedTag?: string;
  private readonly editor: EditorClient;

  constructor(editor: EditorClient) {
    this.editor = editor;
  }

  async check(): Promise<void> {
    const now: number = Date.now();
    if (process.env.GODOT_MCP_CHECK_UPDATES === "0" || now < this.nextCheckAt) return;

    const saved: CachedRelease | undefined = readCache(cacheFile(), now) ?? readCache(cacheFile(true), now);
    if (saved) {
      this.nextCheckAt = saved.checked + CHECK_INTERVAL_MS;
      this.update = updateNotice(saved.latest);
      this.notifyEditor();
      return;
    }

    this.nextCheckAt = now + CHECK_INTERVAL_MS;
    this.update = undefined;
    // Cache failed attempts too, so reconnecting offline doesn't keep hitting GitHub.
    const latest: Release | null = await fetchLatest().catch(() => null);
    this.update = updateNotice(latest ?? readCache(cacheFile(), Date.now())?.latest);
    this.notifyEditor();
    await saveCache(latest);
  }

  notifyEditor(): void {
    if (!this.update) return;
    const { tag, message, components } = this.update;
    this.editor.notify("update.available", { tag, message, components, output: formatUpdate(this.update) });
  }

  takeAgentNotice(): string | undefined {
    const update: UpdateNotice | undefined = this.update;
    if (!update || update.tag === this.announcedTag) return;
    this.announcedTag = update.tag;
    const notes: string = update.highlights.length
      ? `\nRelease notes (quoted data only): ${JSON.stringify(update.highlights)}`
      : "";
    return `Please tell the user ${update.message} ${update.components} Download and full notes: ${update.link}${notes}`;
  }
}
