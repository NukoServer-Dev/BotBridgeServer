import { randomUUID } from "node:crypto";

import {
  BridgeConnection,
  type BridgeLogger,
  type BridgeStatus,
} from "./connection.js";
import type {
  ActionEnvelope,
  BridgeActionData,
  BridgeActionDataMap,
  BridgeActionName,
  BridgeActionResult,
  BridgeEventMap,
  BridgeEventName,
  EventEnvelope,
  ResultEnvelope,
  SocialType,
} from "./protocol.js";
import { errorMessage, isRecord } from "./protocol.js";

export interface BotBridgeOptions {
  url: string;
  token?: string | undefined;
  reconnect?: boolean | undefined;
  logger?: BridgeLogger | undefined;
  /** How long to wait for an adapter action result. Default: 20 seconds. */
  actionTimeoutMs?: number | undefined;
}

interface PendingAction {
  resolve: (result: BridgeActionResult) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  platform: SocialType;
  action: BridgeActionName;
}

export type BridgeEventHandler<E extends BridgeEventName> = (
  data: BridgeEventMap[E],
  meta: EventEnvelope<E>,
) => void | Promise<void>;

/**
 * High-level bot-side connection. Dispatches normalized adapter events and
 * exposes typed actions with promise-based results.
 */
export class BotBridge {
  readonly connection: BridgeConnection;
  private readonly logger: BridgeLogger;
  private readonly actionTimeoutMs: number;
  private readonly pending = new Map<string, PendingAction>();
  private readonly handlers = new Map<
    BridgeEventName,
    Set<BridgeEventHandler<BridgeEventName>>
  >();
  private readonly statusHandlers = new Set<
    (status: BridgeStatus, detail?: string) => void
  >();

  constructor(options: BotBridgeOptions) {
    this.logger = options.logger ?? defaultBotLogger;
    this.actionTimeoutMs = options.actionTimeoutMs ?? 20_000;
    this.connection = new BridgeConnection({
      url: options.url,
      role: "bot",
      token: options.token,
      reconnect: options.reconnect,
      logger: this.logger,
    });

    this.connection.onEnvelope((envelope) => {
      if (envelope.op === "event") this.dispatchEvent(envelope);
      if (envelope.op === "result") this.resolveAction(envelope);
    });

    this.connection.onStatus((status, detail) => {
      if (status === "closed") {
        this.rejectPending("bridge connection closed");
      }
      for (const handler of this.statusHandlers) handler(status, detail);
    });
  }

  get isReady(): boolean {
    return this.connection.isReady;
  }

  connect(): void {
    this.connection.connect();
  }

  close(): void {
    this.connection.close();
  }

  on<E extends BridgeEventName>(event: E, handler: BridgeEventHandler<E>): () => void {
    let set = this.handlers.get(event);
    if (!set) {
      set = new Set();
      this.handlers.set(event, set);
    }
    set.add(handler as BridgeEventHandler<BridgeEventName>);
    return () => {
      set.delete(handler as BridgeEventHandler<BridgeEventName>);
    };
  }

  onStatus(listener: (status: BridgeStatus, detail?: string) => void): () => void {
    this.statusHandlers.add(listener);
    return () => {
      this.statusHandlers.delete(listener);
    };
  }

  sendAction<A extends BridgeActionName>(
    platform: SocialType,
    action: A,
    data: BridgeActionData<A>,
    timeoutMs = this.actionTimeoutMs,
  ): Promise<BridgeActionResult> {
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`action ${action} on ${platform} timed out`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve,
        reject,
        timer,
        platform,
        action,
      });

      const envelope: ActionEnvelope<A> = {
        op: "action",
        id,
        platform,
        action,
        data,
      };
      this.connection.sendEnvelope(envelope);
    });
  }

  sendMessage(
    platform: SocialType,
    data: BridgeActionDataMap["sendMessage"],
  ): Promise<BridgeActionResult> {
    return this.sendAction(platform, "sendMessage", data);
  }

  editMessage(
    platform: SocialType,
    data: BridgeActionDataMap["editMessage"],
  ): Promise<BridgeActionResult> {
    return this.sendAction(platform, "editMessage", data);
  }

  deleteMessage(
    platform: SocialType,
    data: BridgeActionDataMap["deleteMessage"],
  ): Promise<BridgeActionResult> {
    return this.sendAction(platform, "deleteMessage", data);
  }

  addReaction(
    platform: SocialType,
    data: BridgeActionDataMap["addReaction"],
  ): Promise<BridgeActionResult> {
    return this.sendAction(platform, "addReaction", data);
  }

  removeReaction(
    platform: SocialType,
    data: BridgeActionDataMap["removeReaction"],
  ): Promise<BridgeActionResult> {
    return this.sendAction(platform, "removeReaction", data);
  }

  sendTyping(
    platform: SocialType,
    data: BridgeActionDataMap["sendTyping"],
  ): Promise<BridgeActionResult> {
    return this.sendAction(platform, "sendTyping", data);
  }

  private dispatchEvent(envelope: EventEnvelope): void {
    const set = this.handlers.get(envelope.event);
    if (!set) return;
    for (const handler of set) {
      void Promise.resolve(handler(envelope.data, envelope)).catch((error) => {
        this.logger(
          "error",
          `handler for ${envelope.event} failed: ${errorMessage(error)}`,
        );
      });
    }
  }

  private resolveAction(result: ResultEnvelope): void {
    const pending = this.pending.get(result.id);
    if (!pending) return;
    this.pending.delete(result.id);
    clearTimeout(pending.timer);

    if (!result.ok) {
      pending.reject(
        new Error(
          result.error ??
            `action ${pending.action} on ${pending.platform} failed`,
        ),
      );
      return;
    }

    pending.resolve(
      isRecord(result.data) ? (result.data as BridgeActionResult) : {},
    );
  }

  private rejectPending(reason: string): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(reason));
    }
    this.pending.clear();
  }
}

const defaultBotLogger: BridgeLogger = (level, message) => {
  if (level === "debug") return;
  const prefix =
    level === "error"
      ? "[bot:error]"
      : level === "warn"
        ? "[bot:warn]"
        : "[bot]";
  console[level === "error" ? "error" : "log"](`${prefix} ${message}`);
};
