import net from "node:net";
import { parseGodotJson } from "../godot-text.ts";

/**
 * `Content-Length` framing shared by the language server (JSON-RPC) and the debug adapter (DAP).
 */

const MAX_FRAME_BYTES = 32 * 1024 * 1024;
const MAX_HEADER_BYTES = 8192;

export function encodeFrame(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  return Buffer.concat([Buffer.from(`Content-Length: ${body.byteLength}\r\n\r\n`, "ascii"), body]);
}

/** Accumulates socket chunks and yields complete JSON messages. */
export class FrameReader {
  private buffer: Buffer = Buffer.alloc(0);

  /** Returns the messages completed by this chunk. Throws on a malformed stream. */
  push(chunk: Buffer): unknown[] {
    this.buffer = this.buffer.byteLength ? Buffer.concat([this.buffer, chunk]) : chunk;
    const out: unknown[] = [];
    for (;;) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) {
        if (this.buffer.byteLength > MAX_HEADER_BYTES) throw new Error("Frame header too long.");
        break;
      }
      const header = this.buffer.toString("ascii", 0, headerEnd);
      const match = /Content-Length:\s*(\d+)/i.exec(header);
      if (!match) throw new Error("Frame without Content-Length.");
      const length = Number(match[1]);
      if (length > MAX_FRAME_BYTES) throw new Error("Frame too large.");
      const start = headerEnd + 4;
      if (this.buffer.byteLength < start + length) break;
      const body = this.buffer.toString("utf8", start, start + length);
      this.buffer = this.buffer.subarray(start + length);
      out.push(parseGodotJson(body));
    }
    return out;
  }
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

/** A TCP connection to Godot's language server or debug adapter: framed messages, requests by id. */
export abstract class FramedClient {
  private socket: net.Socket | undefined;
  private reader = new FrameReader();
  private nextId = 1;
  private pending = new Map<number, Pending>();
  closed = false;

  /** Who answers, for error messages ("language server"). */
  protected abstract readonly peer: string;
  protected abstract handle(msg: unknown): void;
  /** The message that sends request `id`. */
  protected abstract requestMessage(id: number, method: string, params: unknown): unknown;

  async connect(port: number, timeoutMs = 5000): Promise<void> {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    this.socket = socket;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error(`timed out connecting to port ${port}`));
      }, timeoutMs);
      socket.once("connect", () => {
        clearTimeout(timer);
        resolve();
      });
      socket.once("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
    });
    socket.on("error", () => {});
    socket.on("close", () => this.close());
    socket.on("data", (chunk: Buffer) => {
      let messages: unknown[];
      try {
        messages = this.reader.push(chunk);
      } catch {
        socket.destroy();
        return;
      }
      for (const m of messages) this.handle(m);
    });
  }

  /** Why a request without an answer failed when the connection closed. */
  protected disconnected(): Error {
    return new Error(`The ${this.peer} connection closed.`);
  }

  protected write(message: unknown): void {
    if (!this.socket || this.closed) throw this.disconnected();
    this.socket.write(encodeFrame(message));
  }

  request<T = unknown>(method: string, params: unknown = {}, timeoutMs = 20000): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`The ${this.peer} did not answer ${method} within ${timeoutMs / 1000}s.`));
      }, timeoutMs);
      this.pending.set(id, { resolve: (value) => resolve(value as T), reject, timer });
      try {
        this.write(this.requestMessage(id, method, params));
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e as Error);
      }
    });
  }

  /** Settles request `id`: rejects it with `error`, or resolves it with `result`. */
  protected answer(id: number, error: string | undefined, result?: unknown): void {
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    if (error !== undefined) pending.reject(new Error(error));
    else pending.resolve(result);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.socket?.destroy();
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(this.disconnected());
    }
    this.pending.clear();
  }
}
