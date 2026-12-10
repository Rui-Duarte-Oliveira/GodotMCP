import { fail } from "../errors.ts";

/**
 * Input map actions as stored in project.godot, with events as readable text:
 * "Key Space", "Key Shift+B", "Key A (logical)", "Joy Button 0", "Joy Axis 1-", "Mouse Left".
 */

const SPECIAL = 1 << 22;

/** Godot's key names (OS.get_keycode_string); special keys are offsets from KEY_SPECIAL. */
const PRINTABLE: Record<number, string> = {
  32: "Space",
  33: "Exclam",
  34: "QuoteDbl",
  35: "NumberSign",
  36: "Dollar",
  37: "Percent",
  38: "Ampersand",
  39: "Apostrophe",
  40: "ParenLeft",
  41: "ParenRight",
  42: "Asterisk",
  43: "Plus",
  44: "Comma",
  45: "Minus",
  46: "Period",
  47: "Slash",
  58: "Colon",
  59: "Semicolon",
  60: "Less",
  61: "Equal",
  62: "Greater",
  63: "Question",
  64: "At",
  91: "BracketLeft",
  92: "BackSlash",
  93: "BracketRight",
  94: "AsciiCircum",
  95: "UnderScore",
  96: "QuoteLeft",
  123: "BraceLeft",
  124: "Bar",
  125: "BraceRight",
  126: "AsciiTilde",
  165: "Yen",
  167: "Section",
};
const SPECIALS: Record<number, string> = {
  1: "Escape",
  2: "Tab",
  3: "Backtab",
  4: "Backspace",
  5: "Enter",
  6: "Kp Enter",
  7: "Insert",
  8: "Delete",
  9: "Pause",
  10: "Print",
  11: "SysReq",
  12: "Clear",
  13: "Home",
  14: "End",
  15: "Left",
  16: "Up",
  17: "Right",
  18: "Down",
  19: "PageUp",
  20: "PageDown",
  21: "Shift",
  22: "Ctrl",
  23: "Meta",
  24: "Alt",
  25: "CapsLock",
  26: "NumLock",
  27: "ScrollLock",
  66: "Menu",
  67: "Hyper",
  69: "Help",
  72: "Back",
  73: "Forward",
  74: "Stop",
  75: "Refresh",
  76: "VolumeDown",
  77: "VolumeMute",
  78: "VolumeUp",
  84: "MediaPlay",
  85: "MediaStop",
  86: "MediaPrevious",
  87: "MediaNext",
  88: "MediaRecord",
  89: "HomePage",
  90: "Favorites",
  91: "Search",
  92: "StandBy",
  93: "OpenURL",
  94: "LaunchMail",
  95: "LaunchMedia",
  112: "Globe",
  129: "Kp Multiply",
  130: "Kp Divide",
  131: "Kp Subtract",
  132: "Kp Period",
  133: "Kp Add",
};

const NAMES = new Map<number, string>();
for (let c = 48; c <= 57; c++) NAMES.set(c, String.fromCharCode(c));
for (let c = 65; c <= 90; c++) NAMES.set(c, String.fromCharCode(c));
for (const [c, n] of Object.entries(PRINTABLE)) NAMES.set(Number(c), n);
for (const [c, n] of Object.entries(SPECIALS)) NAMES.set(SPECIAL + Number(c), n);
for (let i = 1; i <= 35; i++) NAMES.set(SPECIAL + 27 + i, `F${i}`);
for (let i = 0; i <= 9; i++) NAMES.set(SPECIAL + 134 + i, `Kp ${i}`);
for (let i = 0; i <= 9; i++) NAMES.set(SPECIAL + 96 + i, `Launch${i}`);

const fold = (s: string) => s.toLowerCase().replace(/[\s_]/g, "");
const CODES = new Map<string, number>();
for (const [code, name] of NAMES) CODES.set(fold(name), code);
for (const [alias, name] of Object.entries({
  return: "Enter",
  esc: "Escape",
  control: "Ctrl",
  cmd: "Meta",
  command: "Meta",
  del: "Delete",
  spacebar: "Space",
})) {
  CODES.set(alias, CODES.get(fold(name))!);
}

const MOUSE = ["", "Left", "Right", "Middle", "WheelUp", "WheelDown", "WheelLeft", "WheelRight", "Back", "Forward"];
const MODS = ["alt", "shift", "ctrl", "meta"] as const;

export function keyName(code: number): string {
  return NAMES.get(code) ?? (code < SPECIAL && code > 32 ? String.fromCharCode(code) : `Key${code}`);
}

function prop(obj: string, name: string): string | undefined {
  return new RegExp(`"${name}":([^,)]+)`).exec(obj)?.[1]?.trim();
}

function mods(obj: string): string {
  return MODS.filter((m) => prop(obj, `${m}_pressed`) === "true")
    .map((m) => m[0]!.toUpperCase() + m.slice(1))
    .map((m) => `${m}+`)
    .join("");
}

/** Readable text for an `Object(InputEvent…, …)` literal. */
export function eventText(obj: string): string {
  const type = /^Object\((\w+)/.exec(obj.trim())?.[1] ?? "";
  if (type === "InputEventKey") {
    const physical = Number(prop(obj, "physical_keycode") ?? 0);
    const keycode = Number(prop(obj, "keycode") ?? 0);
    const label = Number(prop(obj, "key_label") ?? 0);
    const [code, how] = physical ? [physical, ""] : keycode ? [keycode, " (logical)"] : [label, " (label)"];
    return `Key ${mods(obj)}${keyName(code)}${how}`;
  }
  if (type === "InputEventJoypadButton") return `Joy Button ${prop(obj, "button_index") ?? 0}`;
  if (type === "InputEventJoypadMotion") {
    return `Joy Axis ${prop(obj, "axis") ?? 0}${Number(prop(obj, "axis_value") ?? 0) < 0 ? "-" : "+"}`;
  }
  if (type === "InputEventMouseButton") {
    const index = Number(prop(obj, "button_index") ?? 0);
    return `Mouse ${mods(obj)}${MOUSE[index] ?? index}`;
  }
  return type || obj.slice(0, 60);
}

const COMMON = '"resource_local_to_scene":false,"resource_name":"","device":-1';
const MOD_PROPS = (m: Set<string>) => MODS.map((k) => `"${k}_pressed":${m.has(k)}`).join(",");

function splitMods(text: string): { mods: Set<string>; rest: string } {
  const parts = text.split("+").map((p) => p.trim());
  // "Key Plus" and "Key Shift++" both mean the + key.
  if (text.endsWith("++")) parts.splice(parts.length - 2, 2, "+");
  const rest = parts.pop() || "+";
  const mods = new Set<string>();
  for (const p of parts) {
    const m = fold(p);
    const name = m === "control" ? "ctrl" : m === "cmd" || m === "command" ? "meta" : m === "option" ? "alt" : m;
    if (!(MODS as readonly string[]).includes(name)) fail(`Unknown modifier "${p}"; use Shift, Ctrl, Alt or Meta.`);
    mods.add(name);
  }
  return { mods, rest };
}

/** `Object(InputEvent…)` literal for readable event text (or a literal passed through as is). */
export function eventLiteral(text: string): string {
  const t = text.trim();
  if (t.startsWith("Object(InputEvent")) return t;
  let m = /^key\s+(.+?)(?:\s*\((physical|logical|label)\))?$/i.exec(t);
  if (m) {
    const { mods, rest } = splitMods(m[1]!);
    const code = CODES.get(fold(rest)) ?? (rest.length === 1 ? rest.toUpperCase().charCodeAt(0) : undefined);
    if (code === undefined) fail(`Unknown key "${rest}"; use names like Space, A, 1, F1, Enter, Kp 0, PageUp.`);
    const how = (m[2] ?? "physical").toLowerCase();
    const keycode = how === "logical" ? code : 0;
    const physical = how === "physical" ? code : 0;
    const label = how === "label" ? code : 0;
    const unicode = code < SPECIAL ? code : 0;
    return `Object(InputEventKey,${COMMON},"window_id":0,${MOD_PROPS(mods)},"pressed":false,"keycode":${keycode},"physical_keycode":${physical},"key_label":${label},"unicode":${unicode},"location":0,"echo":false,"script":null)`;
  }
  m = /^joy(?:pad)?\s+button\s+(\d+)$/i.exec(t);
  if (m)
    return `Object(InputEventJoypadButton,${COMMON},"button_index":${m[1]},"pressure":0.0,"pressed":false,"script":null)`;
  m = /^joy(?:pad)?\s+axis\s+(\d+)\s*([+-])?$/i.exec(t);
  if (m) {
    return `Object(InputEventJoypadMotion,${COMMON},"axis":${m[1]},"axis_value":${m[2] === "-" ? "-1.0" : "1.0"},"script":null)`;
  }
  m = /^mouse\s+(.+)$/i.exec(t);
  if (m) {
    const { mods, rest } = splitMods(m[1]!);
    const index = /^\d+$/.test(rest) ? Number(rest) : MOUSE.findIndex((b) => b && fold(b) === fold(rest));
    if (index < 1) fail(`Unknown mouse button "${rest}"; use Left, Right, Middle, WheelUp, WheelDown or a number.`);
    return `Object(InputEventMouseButton,${COMMON},"window_id":0,${MOD_PROPS(mods)},"button_mask":0,"position":Vector2(0, 0),"global_position":Vector2(0, 0),"factor":1.0,"button_index":${index},"canceled":false,"pressed":false,"double_click":false,"script":null)`;
  }
  fail(
    `Cannot read event "${t}"; write it like "Key Space", "Key Ctrl+S", "Joy Button 0", "Joy Axis 1-" or "Mouse Left".`,
  );
}

/** Splits the top-level `Object(…)` items of an events array literal. */
export function splitObjects(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "(") {
      if (depth === 0) start = text.lastIndexOf("Object", i);
      depth++;
    } else if (c === ")") {
      depth--;
      if (depth === 0 && start >= 0) {
        out.push(text.slice(start, i + 1));
        start = -1;
      }
    }
  }
  return out;
}

export interface Action {
  deadzone: number;
  /** Object(…) literals. */
  events: string[];
}

export function parseAction(literal: string): Action {
  const deadzone = Number(/"deadzone":\s*([-\d.e]+)/.exec(literal)?.[1] ?? 0.2);
  const eventsAt = literal.indexOf('"events"');
  return { deadzone, events: eventsAt < 0 ? [] : splitObjects(literal.slice(eventsAt)) };
}

/** Literal as Godot writes an action in project.godot. */
export function actionLiteral(action: Action): string {
  const deadzone = Number.isInteger(action.deadzone) ? `${action.deadzone}.0` : String(action.deadzone);
  const events = action.events.length ? `[${action.events.join(", ")}\n]` : "[]";
  return `{\n"deadzone": ${deadzone},\n"events": ${events}\n}`;
}
