/** Reading what Godot writes: its JSON, and the text it prints. */

/**
 * JSON.parse for text from Godot's JSON.stringify, which is not always JSON: it leaves most control
 * characters in strings as they are and writes a vertical tab as \v. Matching whole escapes keeps
 * the v of an escaped backslash followed by "v" out of it.
 */
export function parseGodotJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    let quoted = false;
    return JSON.parse(
      text.replace(/\\.|"|[\x00-\x1f]/g, (m) => {
        if (m === '"') quoted = !quoted;
        if (!quoted || m === '"') return m;
        if (m.length > 1) return m === "\\v" ? "\\u000b" : m;
        return `\\u${m.charCodeAt(0).toString(16).padStart(4, "0")}`;
      }),
    );
  }
}

/** Drops the colour codes of print_rich, progress lines and test runners. */
export const stripAnsi = (text: string): string => text.replace(/\x1b\[[0-9;]*m/g, "");
