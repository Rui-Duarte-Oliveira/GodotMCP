import { setTimeout as sleep } from "node:timers/promises";
import { fail } from "../errors.ts";

/**
 * Real desktop input on Windows through SendInput (user32 via koffi, loaded on first use). Input goes
 * only to the game window owned by a given pid, and only keys and buttons this class pressed are
 * ever released (on release, on errors and on shutdown). Same surface as X11Input.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
type Fn = (...args: any[]) => any;

const VK_NAMES: Record<string, number> = {
  space: 0x20,
  enter: 0x0d,
  return: 0x0d,
  escape: 0x1b,
  esc: 0x1b,
  tab: 0x09,
  backspace: 0x08,
  delete: 0x2e,
  del: 0x2e,
  insert: 0x2d,
  home: 0x24,
  end: 0x23,
  pageup: 0x21,
  pagedown: 0x22,
  left: 0x25,
  up: 0x26,
  right: 0x27,
  down: 0x28,
  ctrl: 0xa2,
  control: 0xa2,
  shift: 0xa0,
  alt: 0xa4,
  meta: 0x5b,
  super: 0x5b,
  cmd: 0x5b,
  plus: 0xbb,
  minus: 0xbd,
  comma: 0xbc,
  period: 0xbe,
  capslock: 0x14,
  print: 0x2c,
  printscreen: 0x2c,
  pause: 0x13,
  menu: 0x5d,
};
/** Down and up flags (MOUSEEVENTF_*) per button. */
const BUTTONS: Record<string, [number, number]> = {
  left: [0x0002, 0x0004],
  right: [0x0008, 0x0010],
  middle: [0x0020, 0x0040],
};
const INPUT_MOUSE = 0;
const INPUT_KEYBOARD = 1;
const KEYEVENTF_EXTENDEDKEY = 0x1;
const KEYEVENTF_KEYUP = 0x2;
const KEYEVENTF_UNICODE = 0x4;
const MOUSEEVENTF_MOVE_ABSOLUTE_VIRTUALDESK = 0x0001 | 0x8000 | 0x4000;
const MOUSEEVENTF_WHEEL = 0x0800;
const MOUSEEVENTF_HWHEEL = 0x1000;
/** sizeof(INPUT) on 64-bit Windows (Node no longer ships for 32-bit Windows). */
const INPUT_SIZE = 40;

interface Held {
  keys: Set<number>;
  buttons: Set<number>;
}

// Koffi keeps named types for the whole process, including across project switches.
let typesRegistered = false;

export class Win32Input {
  private lib: Record<string, Fn> | undefined;
  /** Keys (virtual-key codes) and buttons (up flags) we pressed and have not released. */
  readonly held: Held = { keys: new Set(), buttons: new Set() };

  private async open(): Promise<Record<string, Fn>> {
    if (this.lib) return this.lib;
    let koffi: any;
    let user32: any;
    let kernel32: any;
    try {
      const mod: any = await import("koffi");
      koffi = mod.default ?? mod;
      user32 = koffi.load("user32.dll");
      kernel32 = koffi.load("kernel32.dll");
    } catch (error) {
      fail(
        `Real desktop input could not load koffi/user32 (${(error as Error).message}); reinstall godot-mcp or omit real: true.`,
      );
    }
    // Godot windows are per-monitor DPI aware, so the game reports physical pixels and this thread
    // must use them too (per-monitor v2 needs Windows 10 1703, per-monitor v1 1607).
    let dpiAware = false;
    try {
      const setDpi = user32.func("intptr_t __stdcall SetThreadDpiAwarenessContext(intptr_t ctx)");
      dpiAware = Boolean(setDpi(-4) || setDpi(-3));
    } catch {
      // The function exists from Windows 10 1607 on.
    }
    if (!dpiAware)
      fail("Real desktop input needs Windows 10 1607 or newer (per-monitor DPI awareness); omit real: true.");
    if (!typesRegistered) {
      koffi.struct("MCP_POINT", { x: "int32_t", y: "int32_t" });
      koffi.proto("bool __stdcall MCP_EnumWindowsProc(uintptr_t hwnd, intptr_t param)");
      typesRegistered = true;
    }
    const lib: Record<string, Fn> = {
      enumWindows: user32.func("bool __stdcall EnumWindows(MCP_EnumWindowsProc *cb, intptr_t param)"),
      windowPid: user32.func("uint32_t __stdcall GetWindowThreadProcessId(uintptr_t hwnd, _Out_ uint32_t *pid)"),
      visible: user32.func("bool __stdcall IsWindowVisible(uintptr_t hwnd)"),
      iconic: user32.func("bool __stdcall IsIconic(uintptr_t hwnd)"),
      showAsync: user32.func("bool __stdcall ShowWindowAsync(uintptr_t hwnd, int cmd)"),
      hung: user32.func("bool __stdcall IsHungAppWindow(uintptr_t hwnd)"),
      foreground: user32.func("uintptr_t __stdcall GetForegroundWindow()"),
      setForeground: user32.func("bool __stdcall SetForegroundWindow(uintptr_t hwnd)"),
      attachInput: user32.func("bool __stdcall AttachThreadInput(uint32_t from, uint32_t to, bool attach)"),
      clientToScreen: user32.func("bool __stdcall ClientToScreen(uintptr_t hwnd, _Inout_ MCP_POINT *pt)"),
      windowFromPoint: user32.func("uintptr_t __stdcall WindowFromPoint(MCP_POINT pt)"),
      ancestor: user32.func("uintptr_t __stdcall GetAncestor(uintptr_t hwnd, uint32_t flags)"),
      metrics: user32.func("int __stdcall GetSystemMetrics(int index)"),
      sendInput: user32.func("uint32_t __stdcall SendInput(uint32_t count, void *inputs, int size)"),
      keyState: user32.func("int16_t __stdcall GetAsyncKeyState(int vk)"),
      vkScan: user32.func("int16_t __stdcall VkKeyScanW(uint16_t ch)"),
      mapKey: user32.func("uint32_t __stdcall MapVirtualKeyW(uint32_t code, uint32_t type)"),
      threadId: kernel32.func("uint32_t __stdcall GetCurrentThreadId()"),
    };
    this.lib = lib;
    return lib;
  }

  /** Presses/releases a key combo like "Ctrl+S" in the game window of `pid`. */
  async key(pid: number, combo: string, state: "tap" | "press" | "release"): Promise<void> {
    const w = await this.open();
    const codes = [
      ...new Set(
        combo.split("+").flatMap((part) => {
          const keys = this.keys(w, part.trim() || "plus");
          if (!keys.length)
            fail(`Unknown key "${part}" for Windows; use names like Space, Enter, Escape, A, F5, Left, Ctrl+S.`);
          return keys;
        }),
      ),
    ];
    await this.focusWindow(pid);
    if (state === "release") {
      for (const code of codes.reverse()) this.releaseKey(w, code);
      return;
    }
    const pressedNow: number[] = [];
    try {
      for (const code of codes) {
        if (w.keyState!(code) & 0x8000 && !this.held.keys.has(code)) continue;
        this.checkFocus(w, pid);
        this.pressKey(w, code);
        pressedNow.push(code);
      }
      if (state === "tap") {
        await sleep(60);
        for (const code of pressedNow.reverse()) this.releaseKey(w, code);
      }
    } catch (error) {
      for (const code of pressedNow) this.releaseKey(w, code);
      throw error;
    }
  }

  /** Types text as Unicode key events, which need no keyboard layout. */
  async text(pid: number, text: string): Promise<void> {
    const w = await this.open();
    await this.focusWindow(pid);
    for (const ch of text) {
      this.checkFocus(w, pid);
      if (ch === "\n" || ch === "\t") {
        const code = ch === "\n" ? 0x0d : 0x09;
        this.pressKey(w, code);
        this.releaseKey(w, code);
      } else {
        // A character outside the BMP goes as its two UTF-16 halves; Windows pairs them up.
        const units = [...Array(ch.length).keys()].map((i) => ch.charCodeAt(i));
        this.send(
          w,
          units.flatMap((u) => [key(0, u, KEYEVENTF_UNICODE), key(0, u, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP)]),
        );
      }
      await sleep(15);
    }
  }

  /** Mouse move/click at window pixel coordinates (from the game's input.locate). */
  async mouse(
    pid: number,
    at: [number, number],
    button: string,
    state: "tap" | "press" | "release" | "move",
    double = false,
  ): Promise<void> {
    const w = await this.open();
    const flags = BUTTONS[button];
    if (!flags) fail(`Unknown mouse button "${button}"; use left, right or middle.`);
    const window = await this.focusWindow(pid);
    this.moveTo(w, window, pid, at);
    if (state === "move") return;
    await sleep(30);
    for (let i = 0; i < (double ? 2 : 1); i++) {
      if (state !== "release") this.pressButton(w, flags);
      if (state === "tap") await sleep(60);
      if (state !== "press") this.releaseButton(w, flags[1]);
      await sleep(40);
    }
  }

  async drag(pid: number, from: [number, number], to: [number, number], button: string, steps: number): Promise<void> {
    const w = await this.open();
    const flags = BUTTONS[button] ?? BUTTONS.left!;
    const window = await this.focusWindow(pid);
    this.moveTo(w, window, pid, from);
    await sleep(30);
    this.pressButton(w, flags);
    try {
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        this.moveTo(w, window, pid, [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t]);
        await sleep(16);
      }
    } finally {
      this.releaseButton(w, flags[1]);
    }
  }

  async wheel(pid: number, at: [number, number], dx: number, dy: number): Promise<void> {
    const w = await this.open();
    const window = await this.focusWindow(pid);
    this.moveTo(w, window, pid, at);
    // One notch is 120; positive scrolls up (vertical) or right (horizontal).
    for (const [amount, flag, sign] of [
      [dy, MOUSEEVENTF_WHEEL, -1],
      [dx, MOUSEEVENTF_HWHEEL, 1],
    ] as const) {
      for (let i = 0; i < Math.min(Math.abs(Math.round(amount)), 64); i++) {
        this.send(w, [mouse(0, 0, Math.sign(amount) * sign * 120, flag)]);
        await sleep(20);
      }
    }
  }

  /** Releases only the keys and buttons this server pressed. Returns how many. */
  async releaseOwned(): Promise<number> {
    if (!this.lib) return 0;
    const w = this.lib;
    const count = this.held.keys.size + this.held.buttons.size;
    for (const code of [...this.held.keys]) this.releaseKey(w, code);
    for (const up of [...this.held.buttons]) this.releaseButton(w, up);
    return count;
  }

  close(): void {
    if (!this.lib) return;
    void this.releaseOwned();
    this.lib = undefined;
  }

  private send(w: Record<string, Fn>, inputs: Buffer[]): void {
    if (w.sendInput!(inputs.length, Buffer.concat(inputs), INPUT_SIZE) !== inputs.length) {
      fail(
        "Windows refused the input (SendInput); a game running as administrator only takes input from an elevated server.",
      );
    }
  }

  private pressKey(w: Record<string, Fn>, code: number): void {
    this.send(w, [this.keyInput(w, code, 0)]);
    this.held.keys.add(code);
  }

  private releaseKey(w: Record<string, Fn>, code: number): void {
    if (!this.held.keys.has(code)) return;
    // Forgotten only once released, so a refused release is retried by releaseOwned.
    this.send(w, [this.keyInput(w, code, KEYEVENTF_KEYUP)]);
    this.held.keys.delete(code);
  }

  /** A key event with its scan code too: Godot reads physical keys from it. */
  private keyInput(w: Record<string, Fn>, code: number, flags: number): Buffer {
    const scan = Number(w.mapKey!(code, 4));
    return key(code, scan & 0xff, flags | ((scan & 0xff00) === 0xe000 ? KEYEVENTF_EXTENDEDKEY : 0));
  }

  private pressButton(w: Record<string, Fn>, flags: [number, number]): void {
    this.send(w, [mouse(0, 0, 0, flags[0])]);
    this.held.buttons.add(flags[1]);
  }

  private releaseButton(w: Record<string, Fn>, up: number): void {
    if (!this.held.buttons.has(up)) return;
    this.send(w, [mouse(0, 0, 0, up)]);
    this.held.buttons.delete(up);
  }

  /** Virtual-key codes for a key name; a character that needs Shift, Ctrl or Alt on this layout ("!") brings them along. */
  private keys(w: Record<string, Fn>, name: string): number[] {
    const lower = name.toLowerCase();
    if (VK_NAMES[lower]) return [VK_NAMES[lower]];
    const f = /^f(\d{1,2})$/.exec(lower);
    if (f && Number(f[1]) >= 1 && Number(f[1]) <= 24) return [0x6f + Number(f[1])];
    if (/^[a-z0-9]$/.test(lower)) return [lower.toUpperCase().charCodeAt(0)];
    if (name.length !== 1) return [];
    const scanned = Number(w.vkScan!(name.charCodeAt(0)));
    if (scanned === -1) return [];
    const mods = scanned >> 8;
    return [
      ...(mods & 1 ? [VK_NAMES.shift!] : []),
      ...(mods & 2 ? [VK_NAMES.ctrl!] : []),
      ...(mods & 4 ? [VK_NAMES.alt!] : []),
      scanned & 0xff,
    ];
  }

  /** Finds the window of `pid`, brings it to the foreground, and waits until it is there. */
  private async focusWindow(pid: number): Promise<number> {
    const w = this.lib!;
    const window = this.windowOf(w, pid);
    if (!window) fail(`No window belongs to the game (pid ${pid}); run it visibly, not headless.`);
    if (this.owner(w, w.foreground!()) === pid) return window;
    if (w.iconic!(window)) w.showAsync!(window, 9);
    // Windows hands the foreground only to the thread that has it; sharing its input state for a
    // moment lifts that. Never with a hung window's thread: that would hang this server with it.
    const current = w.foreground!();
    const theirs = current && !w.hung!(current) ? Number(w.windowPid!(current, [0])) : 0;
    const ours = Number(w.threadId!());
    const attached = theirs !== 0 && theirs !== ours && w.attachInput!(ours, theirs, true);
    try {
      w.setForeground!(window);
    } finally {
      if (attached) w.attachInput!(ours, theirs, false);
    }
    const deadline = Date.now() + 1500;
    while (Date.now() < deadline) {
      if (this.owner(w, w.foreground!()) === pid) return window;
      await sleep(30);
    }
    fail("The game window could not get keyboard focus; bring it to the front and retry.");
  }

  private checkFocus(w: Record<string, Fn>, pid: number): void {
    if (this.owner(w, w.foreground!()) !== pid)
      fail("The game window lost focus during real input; nothing more was sent.");
  }

  private moveTo(w: Record<string, Fn>, window: number, pid: number, at: [number, number]): void {
    const pt = { x: Math.round(at[0]), y: Math.round(at[1]) };
    if (!w.clientToScreen!(window, pt)) fail("Cannot translate game window coordinates; the window may have closed.");
    // Absolute moves are in 0..65535 across the whole virtual desktop (SM_X/Y/CX/CYVIRTUALSCREEN).
    const [left, top, width, height] = [76, 77, 78, 79].map((i) => Number(w.metrics!(i)));
    const nx = Math.round(((pt.x - left!) * 65535) / Math.max(1, width! - 1));
    const ny = Math.round(((pt.y - top!) * 65535) / Math.max(1, height! - 1));
    this.send(w, [mouse(nx, ny, 0, MOUSEEVENTF_MOVE_ABSOLUTE_VIRTUALDESK)]);
    const under = w.ancestor!(w.windowFromPoint!(pt), 2);
    if (this.owner(w, under) !== pid) {
      fail(
        `Point (${Math.round(at[0])}, ${Math.round(at[1])}) is not over the game window (covered or outside); nothing was clicked.`,
      );
    }
  }

  /** The game's top-level visible window (EnumWindows lists them front to back). */
  private windowOf(w: Record<string, Fn>, pid: number): number {
    let found = 0;
    w.enumWindows!((hwnd: number) => {
      if (this.owner(w, hwnd) === pid && w.visible!(hwnd)) {
        found = Number(hwnd);
        return false;
      }
      return true;
    }, 0);
    return found;
  }

  private owner(w: Record<string, Fn>, hwnd: number): number {
    if (!hwnd) return 0;
    const pid = [0];
    w.windowPid!(hwnd, pid);
    return Number(pid[0]);
  }
}

/** A keyboard INPUT: type at 0, then KEYBDINPUT at 8 {wVk u16, wScan u16, dwFlags u32, time u32, dwExtraInfo at 24}. */
function key(vk: number, scan: number, flags: number): Buffer {
  const b = Buffer.alloc(INPUT_SIZE);
  b.writeUInt32LE(INPUT_KEYBOARD, 0);
  b.writeUInt16LE(vk, 8);
  b.writeUInt16LE(scan, 10);
  b.writeUInt32LE(flags, 12);
  return b;
}

/** A mouse INPUT: type at 0, then MOUSEINPUT at 8 {dx i32, dy i32, mouseData u32, dwFlags u32, time u32, dwExtraInfo at 32}. */
function mouse(dx: number, dy: number, data: number, flags: number): Buffer {
  const b = Buffer.alloc(INPUT_SIZE);
  b.writeUInt32LE(INPUT_MOUSE, 0);
  b.writeInt32LE(dx, 8);
  b.writeInt32LE(dy, 12);
  b.writeInt32LE(data, 16);
  b.writeUInt32LE(flags, 20);
  return b;
}
