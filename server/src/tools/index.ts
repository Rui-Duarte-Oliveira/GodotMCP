import { helpTool } from "./help.ts";
import type { Tool } from "./registry.ts";
import statusTool from "./status.ts";
import projectTool from "./project.ts";
import filesTool from "./files.ts";
import uidTool from "./uid.ts";
import depsTool from "./deps.ts";
import refactorTool from "./refactor.ts";
import editorTool from "./editor.ts";
import sessionTool from "./session.ts";
import execTool from "./exec.ts";
import sceneTool from "./scene.ts";
import nodeTool from "./node.ts";
import signalTool from "./signal.ts";
import uiTool from "./ui.ts";
import scriptTool from "./script.ts";
import codeTool from "./code.ts";
import validateTool from "./validate.ts";
import resourceTool from "./resource.ts";
import animationTool from "./animation.ts";
import animtreeTool from "./animtree.ts";
import spritesTool from "./sprites.ts";
import themeTool from "./theme.ts";
import tilemapTool from "./tilemap.ts";
import shaderTool from "./shader.ts";
import particlesTool from "./particles.ts";
import audioTool from "./audio.ts";
import l10nTool from "./l10n.ts";
import threeDTool from "./three_d.ts";
import physicsTool from "./physics.ts";
import importTool from "./import.ts";
import runTool from "./run.ts";
import logsTool from "./logs.ts";
import gameTool from "./game.ts";
import inputTool from "./input.ts";
import scenarioTool from "./scenario.ts";
import captureTool from "./capture.ts";
import extTool from "./ext.ts";
import debugTool from "./debug.ts";
import perfTool from "./perf.ts";
import testTool from "./test.ts";
import exportTool from "./export.ts";
import docsTool from "./docs.ts";

export const allTools: Tool[] = [
  statusTool,
  projectTool,
  filesTool,
  uidTool,
  depsTool,
  refactorTool,
  editorTool,
  sessionTool,
  execTool,
  sceneTool,
  nodeTool,
  signalTool,
  uiTool,
  scriptTool,
  codeTool,
  validateTool,
  resourceTool,
  animationTool,
  animtreeTool,
  spritesTool,
  themeTool,
  tilemapTool,
  shaderTool,
  particlesTool,
  audioTool,
  l10nTool,
  threeDTool,
  physicsTool,
  importTool,
  runTool,
  logsTool,
  gameTool,
  inputTool,
  scenarioTool,
  captureTool,
  extTool,
  debugTool,
  perfTool,
  testTool,
  exportTool,
  docsTool,
];

/** Named presets of toolsets and tools. */
const PRESETS: Record<string, string[]> = {
  code: ["core", "script", "scene", "godot_resource", "godot_test", "godot_run", "godot_logs"],
};

/** Tools for the configured toolsets ("all", "code", or names like "core,scene,game"); godot_help is always on. */
export function activeTools(toolsets: string[]): Tool[] {
  const wanted = new Set(toolsets.flatMap((t) => PRESETS[t] ?? [t]));
  const picked = wanted.has("all")
    ? allTools
    : allTools.filter((t) => wanted.has(t.toolset ?? "core") || wanted.has(t.name));
  return [...picked, helpTool(picked)];
}
