import { pathToFileURL } from "node:url";
import { FramedClient } from "./frames.ts";

export interface LspDiagnostic {
  range: { start: { line: number; character: number }; end: { line: number; character: number } };
  severity?: number;
  code?: string | number;
  message: string;
}

/** JSON-RPC client for Godot's GDScript language server (TCP). */
export class LspClient extends FramedClient {
  protected readonly peer = "language server";
  private versions = new Map<string, number>();
  /** Latest published diagnostics per file URI. */
  readonly diagnostics = new Map<string, LspDiagnostic[]>();
  private diagnosticWaiters = new Set<(uri: string) => void>();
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

  protected handle(message: unknown): void {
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
      const uri = String(msg.params?.uri ?? "");
      this.diagnostics.set(normalizeUri(uri), msg.params?.diagnostics ?? []);
      for (const waiter of this.diagnosticWaiters) waiter(normalizeUri(uri));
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
   * diagnostics Godot publishes for it.
   */
  async sync(absPath: string, text: string, timeoutMs = 10000): Promise<LspDiagnostic[]> {
    const uri = pathToFileURL(absPath).href;
    const key = normalizeUri(uri);
    const waiting = this.waitDiagnostics(key, timeoutMs);
    const version = (this.versions.get(key) ?? 0) + 1;
    this.versions.set(key, version);
    if (version === 1) {
      this.notify("textDocument/didOpen", { textDocument: { uri, languageId: "gdscript", version, text } });
    } else {
      this.notify("textDocument/didChange", { textDocument: { uri, version }, contentChanges: [{ text }] });
    }
    const got = await waiting;
    if (!got) throw new Error(`The language server published no diagnostics for ${absPath}.`);
    return this.diagnostics.get(key) ?? [];
  }

  private waitDiagnostics(key: string, timeoutMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      const done = (ok: boolean) => {
        clearTimeout(timer);
        this.diagnosticWaiters.delete(waiter);
        resolve(ok);
      };
      const waiter = (uri: string) => {
        if (uri === key) done(true);
      };
      const timer = setTimeout(() => done(false), timeoutMs);
      this.diagnosticWaiters.add(waiter);
    });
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
