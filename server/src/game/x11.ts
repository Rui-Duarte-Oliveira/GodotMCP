import { setTimeout as sleep } from "node:timers/promises";
import { fail } from "../errors.ts";

/**
 * Real desktop input on Linux X11/XWayland through XTest (libX11/libXtst via koffi, loaded on first
 * use). Input goes only to the game window owned by a given pid, and only keys and buttons this
 * class pressed are ever released (on release, on errors and on shutdown).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
type Fn = (...args: any[]) => any;

const KEYSYM_NAMES: Record<string, string> = {
  space: "space",
  enter: "Return",
  return: "Return",
  escape: "Escape",
  esc: "Escape",
  tab: "Tab",
  backspace: "BackSpace",
  delete: "Delete",
  del: "Delete",
  insert: "Insert",
  home: "Home",
  end: "End",
  pageup: "Prior",
  pagedown: "Next",
  left: "Left",
  right: "Right",
  up: "Up",
  down: "Down",
  ctrl: "Control_L",
  control: "Control_L",
  shift: "Shift_L",
  alt: "Alt_L",
  meta: "Super_L",
  super: "Super_L",
  cmd: "Super_L",
};
const BUTTONS: Record<string, number> = { left: 1, middle: 2, right: 3 };
const PID_PROPERTY = "_NET_WM_PID";

interface Held {
  keys: Set<number>;
  buttons: Set<number>;
}

export class X11Input {
  private lib: Record<string, Fn> | undefined;
  private display: unknown;
  private gdkDisplay: unknown;
  private gdk: any;
  /** Keys and buttons we pressed and have not released, across all windows. */
  readonly held: Held = { keys: new Set(), buttons: new Set() };
  /** Keycodes temporarily remapped to type characters missing from the keymap. */
  private scratch: number[] = [];

  private async open(): Promise<Record<string, Fn>> {
    if (this.lib) return this.lib;
    if (process.platform !== "linux" || !process.env.DISPLAY) {
      fail(
        "Real desktop input needs Windows, or Linux with an X11 or XWayland DISPLAY; use the same action without real: true.",
      );
    }
    let koffi: any;
    let x: any;
    let xt: any;
    try {
      const mod: any = await import("koffi");
      koffi = mod.default ?? mod;
      x = koffi.load("libX11.so.6");
      xt = koffi.load("libXtst.so.6");
      this.gdk = koffi.load("libgdk-3.so.0");
    } catch (error) {
      fail(
        `Real desktop input could not load koffi/libX11/libXtst/libgdk-3 (${(error as Error).message}); install them or omit real: true.`,
      );
    }
    // GDK's X error trap keeps a BadWindow on a vanished game window from killing the server.
    this.gdk.func("void gdk_set_allowed_backends(const char *)")("x11");
    this.gdkDisplay = this.gdk.func("void *gdk_display_open(const char *)")(process.env.DISPLAY);
    if (!this.gdkDisplay) fail(`Cannot open X display ${process.env.DISPLAY}; is the desktop session running?`);
    this.display = this.gdk.func("void *gdk_x11_display_get_xdisplay(void *)")(this.gdkDisplay);
    const trapPush: Fn = this.gdk.func("void gdk_x11_display_error_trap_push(void *)");
    const trapPop: Fn = this.gdk.func("void gdk_x11_display_error_trap_pop_ignored(void *)");
    const wrap = (lib: any, sig: string): Fn => {
      const fn = lib.func(sig);
      return (...args: any[]) => {
        trapPush(this.gdkDisplay);
        try {
          return fn(this.display, ...args);
        } finally {
          trapPop(this.gdkDisplay);
        }
      };
    };
    const lib: Record<string, Fn> = {
      root: wrap(x, "unsigned long XDefaultRootWindow(void *)"),
      focus: wrap(x, "int XGetInputFocus(void *, _Out_ unsigned long *, _Out_ int *)"),
      setFocus: wrap(x, "int XSetInputFocus(void *, unsigned long, int, unsigned long)"),
      raise: wrap(x, "int XRaiseWindow(void *, unsigned long)"),
      sync: wrap(x, "int XSync(void *, int)"),
      atom: wrap(x, "unsigned long XInternAtom(void *, const char *, int)"),
      sendEvent: wrap(x, "int XSendEvent(void *, unsigned long, int, long, void *)"),
      getProperty: wrap(
        x,
        "int XGetWindowProperty(void *, unsigned long, unsigned long, long, long, int, unsigned long, _Out_ unsigned long *, _Out_ int *, _Out_ unsigned long *, _Out_ unsigned long *, _Out_ void **)",
      ),
      queryTree: wrap(
        x,
        "int XQueryTree(void *, unsigned long, _Out_ unsigned long *, _Out_ unsigned long *, _Out_ void **, _Out_ unsigned int *)",
      ),
      translate: wrap(
        x,
        "int XTranslateCoordinates(void *, unsigned long, unsigned long, int, int, _Out_ int *, _Out_ int *, _Out_ unsigned long *)",
      ),
      queryPointer: wrap(
        x,
        "int XQueryPointer(void *, unsigned long, _Out_ unsigned long *, _Out_ unsigned long *, _Out_ int *, _Out_ int *, _Out_ int *, _Out_ int *, _Out_ unsigned int *)",
      ),
      queryKeymap: wrap(x, "int XQueryKeymap(void *, uint8_t *)"),
      stringToKeysym: x.func("unsigned long XStringToKeysym(const char *)"),
      keysymToKeycode: wrap(x, "unsigned char XKeysymToKeycode(void *, unsigned long)"),
      keycodeToKeysym: wrap(x, "unsigned long XkbKeycodeToKeysym(void *, unsigned int, int, int)"),
      displayKeycodes: wrap(x, "int XDisplayKeycodes(void *, _Out_ int *, _Out_ int *)"),
      getMapping: wrap(x, "void *XGetKeyboardMapping(void *, unsigned int, int, _Out_ int *)"),
      changeMapping: wrap(x, "int XChangeKeyboardMapping(void *, int, int, unsigned long *, int)"),
      free: x.func("int XFree(void *)"),
      fakeKey: wrap(xt, "int XTestFakeKeyEvent(void *, unsigned int, int, unsigned long)"),
      fakeButton: wrap(xt, "int XTestFakeButtonEvent(void *, unsigned int, int, unsigned long)"),
      fakeMotion: wrap(xt, "int XTestFakeMotionEvent(void *, int, int, int, unsigned long)"),
    };
    const ev = [0];
    if (
      !xt.func("int XTestQueryExtension(void *, _Out_ int *, _Out_ int *, _Out_ int *, _Out_ int *)")(
        this.display,
        ev,
        [0],
        [0],
        [0],
      )
    ) {
      fail("The X server has no XTEST extension, so real input is unavailable; omit real: true.");
    }
    (lib as any).koffi = koffi;
    this.lib = lib;
    return lib;
  }

  /** Presses/releases a key combo like "Ctrl+S" in the game window of `pid`. */
  async key(pid: number, combo: string, state: "tap" | "press" | "release"): Promise<void> {
    const x = await this.open();
    const codes = combo.split("+").map((part) => {
      const code = this.keycode(x, part.trim() || "plus");
      if (!code) fail(`Unknown key "${part}" for X11; use names like Space, Enter, Escape, A, F5, Left, Ctrl+S.`);
      return code;
    });
    const window = await this.focusWindow(pid);
    const userHeld = this.heldByAnyone(x);
    if (state === "release") {
      for (const code of codes.reverse()) this.releaseKey(x, code);
      x.sync!(0);
      return;
    }
    const pressedNow: number[] = [];
    try {
      for (const code of codes) {
        if (userHeld.has(code) && !this.held.keys.has(code)) continue;
        this.checkFocus(x, window, pid);
        this.pressKey(x, code);
        pressedNow.push(code);
      }
      x.sync!(0);
      if (state === "tap") {
        await sleep(60);
        for (const code of pressedNow.reverse()) this.releaseKey(x, code);
        x.sync!(0);
      }
    } catch (error) {
      for (const code of pressedNow) this.releaseKey(x, code);
      x.sync!(0);
      throw error;
    }
  }

  /**
   * Types text, mapping characters missing from the keymap onto a spare keycode. `gameRead` resolves
   * once the game has read what was typed.
   */
  async text(pid: number, text: string, gameRead: () => Promise<unknown>): Promise<void> {
    const x = await this.open();
    const window = await this.focusWindow(pid);
    const shift = this.keycode(x, "shift");
    let failure: unknown;
    try {
      for (const ch of text) {
        this.checkFocus(x, window, pid);
        const { code, shifted } = this.charKey(x, ch);
        if (shifted) this.pressKey(x, shift);
        this.pressKey(x, code);
        this.releaseKey(x, code);
        if (shifted) this.releaseKey(x, shift);
        x.sync!(0);
        await sleep(15);
      }
    } catch (error) {
      failure = error;
    }
    try {
      // The game looks up a key's character when it reads the event, which a slow game does later.
      if (this.scratch.length) await gameRead();
    } catch (error) {
      failure ??= error;
    } finally {
      this.restoreScratch(x);
    }
    if (failure) throw failure;
  }

  /** Mouse move/click at window pixel coordinates (from the game's input.locate). */
  async mouse(
    pid: number,
    at: [number, number],
    button: string,
    state: "tap" | "press" | "release" | "move",
    double = false,
  ): Promise<void> {
    const x = await this.open();
    const index = BUTTONS[button];
    if (!index) fail(`Unknown mouse button "${button}"; use left, right or middle.`);
    const window = await this.focusWindow(pid);
    this.moveTo(x, window, pid, at);
    if (state === "move") return;
    await sleep(30);
    for (let i = 0; i < (double ? 2 : 1); i++) {
      if (state !== "release") this.pressButton(x, index);
      if (state === "tap") await sleep(60);
      if (state !== "press") this.releaseButton(x, index);
      x.sync!(0);
      await sleep(40);
    }
  }

  async drag(pid: number, from: [number, number], to: [number, number], button: string, steps: number): Promise<void> {
    const x = await this.open();
    const index = BUTTONS[button] ?? 1;
    const window = await this.focusWindow(pid);
    this.moveTo(x, window, pid, from);
    await sleep(30);
    this.pressButton(x, index);
    try {
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        this.moveTo(x, window, pid, [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t]);
        await sleep(16);
      }
    } finally {
      this.releaseButton(x, index);
      x.sync!(0);
    }
  }

  async wheel(pid: number, at: [number, number], dx: number, dy: number): Promise<void> {
    const x = await this.open();
    const window = await this.focusWindow(pid);
    this.moveTo(x, window, pid, at);
    for (const [amount, negative, positive] of [
      [dy, 4, 5],
      [dx, 6, 7],
    ] as const) {
      for (let i = 0; i < Math.min(Math.abs(Math.round(amount)), 64); i++) {
        const b = amount < 0 ? negative : positive;
        x.fakeButton!(b, 1, 0);
        x.fakeButton!(b, 0, 0);
        x.sync!(0);
        await sleep(20);
      }
    }
  }

  /** Releases only the keys and buttons this server pressed. Returns how many. */
  async releaseOwned(): Promise<number> {
    if (!this.lib) return 0;
    const x = this.lib;
    const count = this.held.keys.size + this.held.buttons.size;
    for (const code of [...this.held.keys]) this.releaseKey(x, code);
    for (const b of [...this.held.buttons]) this.releaseButton(x, b);
    this.restoreScratch(x);
    x.sync!(0);
    return count;
  }

  close(): void {
    if (!this.lib) return;
    void this.releaseOwned();
    this.gdk.func("void gdk_display_close(void *)")(this.gdkDisplay);
    this.lib = undefined;
  }

  private pressKey(x: Record<string, Fn>, code: number): void {
    if (!x.fakeKey!(code, 1, 0)) fail("XTest refused a key press; real input is not available on this display.");
    this.held.keys.add(code);
  }

  private releaseKey(x: Record<string, Fn>, code: number): void {
    if (!this.held.keys.has(code)) return;
    x.fakeKey!(code, 0, 0);
    this.held.keys.delete(code);
  }

  private pressButton(x: Record<string, Fn>, b: number): void {
    if (!x.fakeButton!(b, 1, 0)) fail("XTest refused a button press; real input is not available on this display.");
    this.held.buttons.add(b);
  }

  private releaseButton(x: Record<string, Fn>, b: number): void {
    if (!this.held.buttons.has(b)) return;
    x.fakeButton!(b, 0, 0);
    this.held.buttons.delete(b);
  }

  private keycode(x: Record<string, Fn>, name: string): number {
    const lower = name.toLowerCase();
    const sym = KEYSYM_NAMES[lower] ?? (name.length === 1 ? lower : /^f\d+$/.test(lower) ? name.toUpperCase() : name);
    const keysym = x.stringToKeysym!(sym);
    return keysym ? Number(x.keysymToKeycode!(keysym)) : 0;
  }

  private charKey(x: Record<string, Fn>, ch: string): { code: number; shifted: boolean } {
    if (ch === "\n") return { code: this.keycode(x, "enter"), shifted: false };
    if (ch === "\t") return { code: this.keycode(x, "tab"), shifted: false };
    const cp = ch.codePointAt(0)!;
    const keysym = cp >= 0x20 && cp < 0x100 ? cp : 0x1000000 + cp;
    const code = Number(x.keysymToKeycode!(keysym));
    if (code) {
      if (Number(x.keycodeToKeysym!(code, 0, 0)) === keysym) return { code, shifted: false };
      if (Number(x.keycodeToKeysym!(code, 0, 1)) === keysym) return { code, shifted: true };
    }
    return { code: this.mapScratch(x, keysym), shifted: false };
  }

  /** Maps `keysym` onto an unused keycode (restored after typing), the way xdotool types Unicode. */
  private mapScratch(x: Record<string, Fn>, keysym: number): number {
    const koffi = (x as any).koffi;
    const min = [0];
    const max = [0];
    x.displayKeycodes!(min, max);
    const per = [0];
    const count = max[0]! - min[0]! + 1;
    const ptr = x.getMapping!(min[0], count, per);
    const syms = koffi.decode(ptr, "unsigned long", count * per[0]!) as number[];
    x.free!(ptr);
    for (let code = max[0]!; code >= min[0]!; code--) {
      const base = (code - min[0]!) * per[0]!;
      if (this.scratch.includes(code)) continue;
      if (syms.slice(base, base + per[0]!).every((s) => !Number(s))) {
        x.changeMapping!(code, 2, [keysym, keysym], 1);
        x.sync!(0);
        this.scratch.push(code);
        return code;
      }
    }
    fail(`No spare keycode to type "${String.fromCodePoint(keysym & 0xffffff)}"; type it with real: false instead.`);
  }

  private restoreScratch(x: Record<string, Fn>): void {
    for (const code of this.scratch) x.changeMapping!(code, 2, [0, 0], 1);
    if (this.scratch.length) x.sync!(0);
    this.scratch = [];
  }

  private heldByAnyone(x: Record<string, Fn>): Set<number> {
    const keys = Buffer.alloc(32);
    x.queryKeymap!(keys);
    const held = new Set<number>();
    for (let code = 0; code < 256; code++) if (keys[code >> 3]! & (1 << (code & 7))) held.add(code);
    return held;
  }

  /** Finds the window of `pid`, activates and focuses it, and waits until it has focus. */
  private async focusWindow(pid: number): Promise<number> {
    const x = this.lib!;
    const window = this.windowOf(x, pid);
    if (!window) fail(`No X11 window belongs to the game (pid ${pid}); run it visibly with the X11 display driver.`);
    if (this.focusedOwner(x) === pid) return window;
    const koffi = (x as any).koffi;
    const event = Buffer.alloc(192);
    const clientMessage = koffi.struct({
      type: "int",
      serial: "unsigned long",
      send_event: "int",
      display: "void *",
      window: "unsigned long",
      message_type: "unsigned long",
      format: "int",
      data: koffi.array("long", 5),
    });
    koffi.encode(event, clientMessage, {
      type: 33,
      serial: 0,
      send_event: 1,
      display: this.display,
      window,
      message_type: x.atom!("_NET_ACTIVE_WINDOW", 0),
      format: 32,
      data: [2, 0, 0, 0, 0],
    });
    x.sendEvent!(x.root!(), 0, (1 << 19) | (1 << 20), event);
    x.raise!(window);
    x.sync!(0);
    const deadline = Date.now() + 1500;
    while (Date.now() < deadline) {
      if (this.focusedOwner(x) === pid) return window;
      await sleep(30);
    }
    x.setFocus!(window, 2, 0);
    x.sync!(0);
    await sleep(50);
    if (this.focusedOwner(x) !== pid)
      fail("The game window could not get keyboard focus; bring it to the front and retry.");
    return window;
  }

  private checkFocus(x: Record<string, Fn>, _window: number, pid: number): void {
    if (this.focusedOwner(x) !== pid) fail("The game window lost focus during real input; nothing more was sent.");
  }

  private moveTo(x: Record<string, Fn>, window: number, pid: number, at: [number, number]): void {
    const rx = [0];
    const ry = [0];
    const child = [0];
    if (!x.translate!(window, x.root!(), Math.round(at[0]), Math.round(at[1]), rx, ry, child)) {
      fail("Cannot translate game window coordinates; the window may have closed.");
    }
    x.fakeMotion!(-1, rx[0], ry[0], 0);
    x.sync!(0);
    if (this.pointerOwner(x) !== pid) {
      fail(
        `Point (${Math.round(at[0])}, ${Math.round(at[1])}) is not over the game window (covered or outside); nothing was clicked.`,
      );
    }
  }

  private windowOf(x: Record<string, Fn>, pid: number): number {
    const queue = [Number(x.root!())];
    for (let i = 0; i < queue.length && i < 8192; i++) {
      const w = queue[i]!;
      if (this.pidOf(x, w) === pid) return w;
      queue.push(...this.children(x, w));
    }
    return 0;
  }

  /** Pid owning the focused window (walking up to the window that carries _NET_WM_PID). */
  private focusedOwner(x: Record<string, Fn>): number {
    const focus = [0];
    x.focus!(focus, [0]);
    let w = Number(focus[0]);
    for (let depth = 0; depth < 16 && w > 1; depth++) {
      const pid = this.pidOf(x, w);
      if (pid) return pid;
      w = this.parent(x, w);
    }
    return 0;
  }

  /** Pid owning the deepest window under the pointer. */
  private pointerOwner(x: Record<string, Fn>): number {
    let w = Number(x.root!());
    let owner = 0;
    for (let depth = 0; depth < 16; depth++) {
      owner = this.pidOf(x, w) || owner;
      const child = [0];
      if (!x.queryPointer!(w, [0], child, [0], [0], [0], [0], [0]) || !child[0]) break;
      w = Number(child[0]);
    }
    return owner;
  }

  private pidOf(x: Record<string, Fn>, window: number): number {
    const atom = x.atom!(PID_PROPERTY, 1);
    if (!atom) return 0;
    const format = [0];
    const count = [0];
    const value = [null];
    if (x.getProperty!(window, atom, 0, 1, 0, 0, [0], format, count, [0], value) !== 0 || !value[0]) return 0;
    try {
      return format[0] === 32 && count[0]
        ? Number(((x as any).koffi.decode(value[0], "unsigned long", 1) as number[])[0])
        : 0;
    } finally {
      x.free!(value[0]);
    }
  }

  private children(x: Record<string, Fn>, window: number): number[] {
    const value = [null];
    const count = [0];
    if (!x.queryTree!(window, [0], [0], value, count) || !value[0]) return [];
    try {
      return ((x as any).koffi.decode(value[0], "unsigned long", Number(count[0])) as number[]).map(Number);
    } finally {
      x.free!(value[0]);
    }
  }

  private parent(x: Record<string, Fn>, window: number): number {
    const parent = [0];
    const value = [null];
    if (!x.queryTree!(window, [0], parent, value, [0])) return 0;
    if (value[0]) x.free!(value[0]);
    return Number(parent[0]);
  }
}
