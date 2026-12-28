import { pathToFileURL } from "node:url";
import { ToolError } from "../errors.ts";
import { FramedClient } from "./frames.ts";

export interface LspDiagnostic {
  range: { start: { line: number; character: number }; end: { line: number; character: number } };
  severity?: number;
  code?: string | number;
  message: string;
}

/**
 * A request Godot does not know. It answers with an error, which shows that it handled all before it.
 * The name must not start with "$/": Godot 4.4 does not answer those.
 */
const MARKER = "godot_mcp/checked";
/** The longest a timer can wait. */
const NO_LIMIT = 2 ** 31 - 1;

/** JSON-RPC client for Godot's GDScript language server (TCP). */
export class LspClient extends FramedClient {
  protected readonly peer = "language server";
  private versions = new Map<string, number>();
  /** Text the server last answered for, per absolute path, so changed files are re-sent. */
  readonly synced = new Map<string, string>();
  /** Latest published diagnostics per file URI. */
  private diagnostics = new Map<string, LspDiagnostic[]>();
  /** The last check of each file. */
  private checks = new Map<string, Promise<unknown>>();
  /** Timeouts of the running checks. */
  private timers = new Set<NodeJS.Timeout>();
  /** Workspace root Godot reported when it serves another project (gdscript_client/changeWorkspace). */
  otherWorkspace: string | undefined;

  async initialize(root: string): Promise<void> {
    await this.request("initialize", {
      processId: process.pid,
      clientInfo: { name: "godot-mcp" },
      rootUri: pathToFileURL(root).href,
      rootPath: root,
      capabilities: {
        textDocument: {
          synchronization: { didSave: true },
          publishDiagnostics: {},
          hover: { contentFormat: ["plaintext", "markdown"] },
          completion: { completionItem: { snippetSupport: false } },
          documentSymbol: { hierarchicalDocumentSymbolSupport: true },
        },
        workspace: { workspaceEdit: { documentChanges: false } },
      },
    });
    this.notify("initialized", {});
    // Godot follows up with gdscript/capabilities, preceded by gdscript_client/changeWorkspace
    // when it serves another project; wait for it so `otherWorkspace` is known.
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 2000);
      this.onCapabilities = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  private onCapabilities: () => void = () => {};

  protected override disconnected(): Error {
    return new ToolError("The language server disconnected during the check; run it again.");
  }

  protected handle(message: unknown): void {
    // A server that answers is at work; only silence counts as a timeout.
    for (const timer of this.timers) timer.refresh();
    const msg = message as {
      id?: unknown;
      method?: string;
      error?: { message?: string };
      result?: unknown;
      params?: { uri?: string; diagnostics?: LspDiagnostic[]; path?: string };
    };
    if (msg.id !== undefined && msg.id !== null && !msg.method) {
      this.answer(
        Number(msg.id),
        msg.error ? String(msg.error.message ?? "LSP request failed") : undefined,
        msg.result,
      );
      return;
    }
    if (msg.method === "textDocument/publishDiagnostics") {
      this.diagnostics.set(normalizeUri(String(msg.params?.uri ?? "")), msg.params?.diagnostics ?? []);
    } else if (msg.method === "gdscript/capabilities") {
      this.onCapabilities();
    } else if (msg.method === "gdscript_client/changeWorkspace") {
      this.otherWorkspace = String(msg.params?.path ?? "?");
    } else if (msg.id !== undefined && msg.method) {
      // A server-to-client request (e.g. workspace/configuration); answer so it never blocks.
      this.write({ jsonrpc: "2.0", id: msg.id, result: null });
    }
  }

  protected requestMessage(id: number, method: string, params: unknown): unknown {
    return { jsonrpc: "2.0", id, method, params };
  }

  notify(method: string, params: unknown): void {
    this.write({ jsonrpc: "2.0", method, params });
  }

  /**
   * Sends the file's current text (didOpen the first time, didChange after) and waits for the
   * diagnostics Godot publishes for it. Those name only the file, so its checks take turns. One that
   * timed out keeps its turn until the server has answered it, or the next would get its answer.
   */
  async sync(absPath: string, text: string, timeoutMs = 10000): Promise<LspDiagnostic[]> {
    const uri = pathToFileURL(absPath).href;
    const key = normalizeUri(uri);
    const before = this.checks.get(key) ?? Promise.resolve();
    const check = before.catch(() => {}).then(() => this.check(uri, key, absPath, text));
    this.checks.set(key, check);
    const late = Promise.withResolvers<never>();
    const timer = setTimeout(
      () => late.reject(new Error(`The language server did not answer for ${absPath}.`)),
      timeoutMs,
    );
    this.timers.add(timer);
    try {
      return await Promise.race([check, late.promise]);
    } finally {
      clearTimeout(timer);
      this.timers.delete(timer);
    }
  }

  private async check(uri: string, key: string, absPath: string, text: string): Promise<LspDiagnostic[]> {
    this.synced.delete(absPath);
    this.diagnostics.delete(key);
    const version = (this.versions.get(key) ?? 0) + 1;
    if (version === 1) {
      this.notify("textDocument/didOpen", { textDocument: { uri, languageId: "gdscript", version, text } });
    } else {
      this.notify("textDocument/didChange", { textDocument: { uri, version }, contentChanges: [{ text }] });
    }
    this.versions.set(key, version);
    // Godot handles messages in order: what it publishes for this text comes before this answer.
    await this.request(MARKER, {}, NO_LIMIT).catch((error: Error) => {
      if (this.closed) throw error;
    });
    const diagnostics = this.diagnostics.get(key);
    if (!diagnostics) throw new Error(`The language server published no diagnostics for ${absPath}.`);
    this.synced.set(absPath, text);
    return diagnostics;
  }
}

/** Godot percent-encodes URIs differently from Node (e.g. ':' and spaces); compare decoded. */
export function normalizeUri(uri: string): string {
  try {
    // Windows clients disagree on the drive letter's case (file:///C:/ and file:///c%3A/).
    return decodeURIComponent(uri)
      .replace(/^file:\/\/\/?/, "file:///")
      .replace(/^file:\/\/\/([A-Z]):/, (_m, drive: string) => `file:///${drive.toLowerCase()}:`);
  } catch {
    return uri;
  }
}
