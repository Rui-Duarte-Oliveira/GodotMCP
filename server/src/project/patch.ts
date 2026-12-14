import { fail } from "../errors.ts";

/** One edit of a script: a unique exact snippet (search/replace), or lines start..end replaced by text. */
export interface PatchEdit {
  search?: string;
  replace?: string;
  start?: number;
  end?: number;
  text?: string;
}

/**
 * Applies one edit to `before` (the text of `res`) and says where it landed. Fails, naming `res`, when
 * the snippet is missing or ambiguous, the range is outside the file, or nothing would change.
 */
export function patchText(before: string, res: string, a: PatchEdit): { after: string; where: string } {
  let after: string;
  let where: string;
  if (a.search !== undefined) {
    if (a.replace === undefined) fail("Pass replace together with search.");
    if (!a.search) fail("search must not be empty.");
    const hits: number[] = [];
    for (let i = before.indexOf(a.search); i >= 0; i = before.indexOf(a.search, i + 1)) hits.push(i);
    const lineOf = (i: number) => before.slice(0, i).split("\n").length;
    if (!hits.length)
      fail(
        `search text not found in ${res}; read the file again (godot_script read) and copy the exact text, tabs included.`,
      );
    if (hits.length > 1)
      fail(
        `search text matches ${hits.length} times in ${res} (lines ${[...new Set(hits.map(lineOf))].join(", ")}); include more surrounding lines to make it unique.`,
      );
    after = before.slice(0, hits[0]) + a.replace + before.slice(hits[0]! + a.search.length);
    const first = lineOf(hits[0]!);
    where = `lines ${first}-${first + a.replace.split("\n").length - 1}`;
  } else if (a.start !== undefined) {
    if (a.text === undefined) fail("Pass text together with start/end (empty text deletes the lines).");
    const lines = before.split("\n");
    const trailing = lines.at(-1) === "";
    if (trailing) lines.pop();
    const end = a.end ?? a.start;
    if (a.start < 1 || a.start > lines.length + 1 || end < a.start - 1 || end > lines.length) {
      fail(`Line range ${a.start}-${end} is outside ${res} (1-${lines.length}); end = start - 1 inserts before start.`);
    }
    const replacement = a.text === "" ? [] : a.text.replace(/\n$/, "").split("\n");
    lines.splice(a.start - 1, end - a.start + 1, ...replacement);
    after = lines.join("\n") + (trailing ? "\n" : "");
    where = replacement.length ? `lines ${a.start}-${a.start + replacement.length - 1}` : `deleted ${a.start}-${end}`;
  } else {
    fail("Pass search and replace, or start (and end) with text.");
  }
  if (after === before) fail(`The patch changes nothing in ${res}; check search/replace.`);
  return { after, where };
}

/**
 * Applies several edits across files in memory, in order (edits to one file see the earlier ones).
 * `read` gives a file's current text. Any failing edit fails the whole set, naming its index.
 * Returns each file's final text, and per edit where it landed.
 */
export function patchMany(
  edits: Array<PatchEdit & { path: string }>,
  read: (path: string) => string,
): { texts: Map<string, string>; patched: Array<{ path: string; changed: string }> } {
  const texts = new Map<string, string>();
  const patched: Array<{ path: string; changed: string }> = [];
  for (const [i, edit] of edits.entries()) {
    try {
      const before = texts.get(edit.path) ?? read(edit.path);
      const { after, where } = patchText(before, edit.path, edit);
      texts.set(edit.path, after);
      patched.push({ path: edit.path, changed: where });
    } catch (error) {
      fail(`edits[${i}] (${edit.path}): ${(error as Error).message} Nothing was written.`);
    }
  }
  return { texts, patched };
}
