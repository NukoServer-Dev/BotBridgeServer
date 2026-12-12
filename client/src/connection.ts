import WebSocket from "ws";

import type {
  BridgeEventMap,
  BridgeEventName,
  BridgeRole,
  ClientEnvelope,
  ServerEnvelope,
  SocialType,
} from "./protocol.js";
import { errorMessage, isRecord } from "./protocol.js";

export type BridgeLogLevel = "debug" | "info" | "warn" | "error";

export type BridgeLogger = (level: BridgeLogLevel, message: string) => void;

export type BridgeStatus = "connecting" | "open" | "reconnecting" | "closed";

export interface BridgeConnectionOptions {
  url: string;
  role: BridgeRole;
  platform?: SocialType | undefined;
  token?: string | undefined;
  reconnect?: boolean | undefined;
  logger?: BridgeLogger | undefined;
  onMessage?: ((message: ServerEnvelope) => void) | undefined;
  onStatus?: ((status: BridgeStatus, detail?: string) => void) | undefined;
}

const defaultLogger: BridgeLogger = (level, message) => {
  if (level === "debug") return;
  const prefix =
    level === "error"
      ? "[bridge:error]"
      : level === "warn"
        ? "[bridge:warn]"
        : "[bridge]";
  console[level === "error" ? "error" : "log"](`${prefix} ${message}`);
};

/**
 * Low-level, auto-reconnecting WebSocket connection to the BotBridge server.
 * Adapters and bots build on top of this class.
 */
export class BridgeConnection {
  private readonly options: BridgeConnectionOptions;
  private readonly logger: BridgeLogger;
  private ws: WebSocket | null = null;
  private ready = false;
  private closedByUser = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly queue: string[] = [];
  private readonly envelopeListeners = new Set<
    (envelope: ServerEnvelope) => void
  >();
  private readonly statusListeners = new Set<
    (status: BridgeStatus, detail?: string) => void
  >();

  constructor(options: BridgeConnectionOptions) {
    this.options = options;
    this.logger = options.logger ?? defaultLogger;
  }

  get isReady(): boolean {
    return this.ready;
  }

  get platform(): SocialType | undefined {
    return this.options.platform;
  }

  /** Register a listener for server envelopes (events, actions, results). */
  onEnvelope(listener: (envelope: ServerEnvelope) => void): () => void {
    this.envelopeListeners.add(listener);
    return () => {
      this.envelopeListeners.delete(listener);
    };
  }

  /** Register a listener for connection state changes. */
  onStatus(listener: (status: BridgeStatus, detail?: string) => void): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  connect(): void {
    if (this.ws || this.closedByUser) return;

    this.notifyStatus("connecting", this.options.url);
    this.logger("debug", `connecting to ${this.options.url}`);

    const ws = new WebSocket(this.options.url);
    this.ws = ws;

    ws.on("open", () => {
      this.logger("debug", "socket opened; sending hello");
      this.sendHello();
    });

    ws.on("message", (raw) => {
      this.handleRaw(raw);
    });

    ws.on("close", (code, reason) => {
      const detail = reason.length > 0 ? reason.toString("utf8") : `code ${code}`;
      this.ready = false;
      this.ws = null;
      this.notifyStatus("closed", detail);
      if (!this.closedByUser) {
        this.logger("warn", `connection closed (${detail})`);
        this.scheduleReconnect();
      }
    });

    ws.on("error", (error) => {
      this.logger("error", `socket error: ${errorMessage(error)}`);
    });
  }

  close(): void {
    this.closedByUser = true;
    this.ready = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.close();
    }
    this.notifyStatus("closed", "closed by user");
  }

  /** Send a normalized event. Adapter connections only. */
  sendEvent<E extends BridgeEventName>(event: E, data: BridgeEventMap[E]): void {
    const platform = this.options.platform;
    if (!platform) {
      throw new Error("sendEvent is only available on adapter connections");
    }
    this.sendEnvelope({
      op: "event",
      event,
      platform,
      data,
      ts: Date.now(),
    });
  }

  /** Return an action result to the server. Adapter connections only. */
  sendResult(id: string, ok: boolean, data?: unknown, error?: string): void {
    const result: ClientEnvelope = { op: "result", id, ok };
    if (data !== undefined) result.data = data;
    if (error !== undefined) result.error = error;
    this.sendEnvelope(result);
  }

  /** Send any envelope, queuing while the handshake is in progress. */
  sendEnvelope(envelope: ClientEnvelope): void {
    const text = JSON.stringify(envelope);
    if (!this.ready) {
      this.queue.push(text);
      if (this.queue.length > 1000) this.queue.shift();
      return;
    }
    this.sendRaw(text);
  }

  private sendHello(): void {
    const hello: ClientEnvelope = { op: "hello", role: this.options.role };
    if (this.options.platform) hello.platform = this.options.platform;
    if (this.options.token) hello.token = this.options.token;
    this.sendRaw(JSON.stringify(hello));
  }

  private sendRaw(text: string): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(text);
  }

  private flush(): void {
    while (this.ready && this.queue.length > 0) {
      const text = this.queue.shift();
      if (text !== undefined) this.sendRaw(text);
    }
  }

  private handleRaw(raw: unknown): void {
    const text = rawToString(raw);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.logger("warn", "received invalid JSON from bridge server");
      return;
    }
    if (!isRecord(parsed) || typeof parsed.op !== "string") {
      this.logger("warn", "received an envelope without an op");
      return;
    }

    const envelope = parsed as unknown as ServerEnvelope;
    if (envelope.op === "hello") {
      this.ready = true;
      this.reconnectAttempt = 0;
      this.logger(
        "info",
        `connected to bridge server as ${envelope.role}${
          envelope.platform ? ` (${envelope.platform})` : ""
        }`,
      );
      this.flush();
      this.notifyStatus("open");
      return;
    }

    if (envelope.op === "error") {
      this.logger("error", `bridge server error: ${envelope.error}`);
      return;
    }

    this.options.onMessage?.(envelope);
    for (const listener of this.envelopeListeners) {
      listener(envelope);
    }
  }

  private notifyStatus(status: BridgeStatus, detail?: string): void {
    this.options.onStatus?.(status, detail);
    for (const listener of this.statusListeners) {
      listener(status, detail);
    }
  }

  private scheduleReconnect(): void {
    if (this.options.reconnect === false || this.reconnectTimer) return;

    const delay = Math.min(1000 * 2 ** this.reconnectAttempt, 30_000);
    this.reconnectAttempt += 1;
    this.notifyStatus("reconnecting", `${delay}ms`);
    this.logger("info", `reconnecting in ${delay}ms`);

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }
}

function rawToString(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (Buffer.isBuffer(raw)) return raw.toString("utf8");
  if (Array.isArray(raw)) return Buffer.concat(raw as Buffer[]).toString("utf8");
  if (raw instanceof ArrayBuffer) return Buffer.from(raw).toString("utf8");
  return String(raw);
}
