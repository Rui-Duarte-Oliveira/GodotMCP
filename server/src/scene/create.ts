/** Text of new .tscn files: a scene with one root node, or a scene inheriting another. */
import { basename } from "node:path";
import { newUid } from "../project/refs.ts";
import { parseTscn } from "./tscn.ts";

/** "my_level.tscn" → "MyLevel". */
export function nodeNameFor(path: string): string {
  const stem = basename(path).replace(/\.[^.]+$/, "");
  const name = stem
    .split(/[_\-\s]+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join("");
  return name || "Root";
}

const q = (s: string) => JSON.stringify(s);

export function newSceneText(name: string, type: string, script?: string): string {
  // Give the editor's first scan the same identity that later saves will use.
  const uid = newUid();
  if (!script) return `[gd_scene format=3 uid="${uid}"]\n\n[node name=${q(name)} type=${q(type)}]\n`;
  return (
    `[gd_scene load_steps=2 format=3 uid="${uid}"]\n\n` +
    `[ext_resource type="Script" path=${q(script)} id="1_script"]\n\n` +
    `[node name=${q(name)} type=${q(type)}]\nscript = ExtResource("1_script")\n`
  );
}

/** A scene whose root instances `base` (Godot's "New Inherited Scene"). */
export function inheritedSceneText(base: string, baseText: string | undefined, name?: string): string {
  const parsed = baseText ? parseTscn(baseText) : undefined;
  const rootName = name ?? parsed?.nodes[0]?.name ?? nodeNameFor(base);
  const uid = parsed?.uid ? ` uid=${q(parsed.uid)}` : "";
  return (
    `[gd_scene load_steps=2 format=3 uid="${newUid()}"]\n\n` +
    `[ext_resource type="PackedScene"${uid} path=${q(base)} id="1_base"]\n\n` +
    `[node name=${q(rootName)} instance=ExtResource("1_base")]\n`
  );
}
