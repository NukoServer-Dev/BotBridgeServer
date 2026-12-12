import {
  Events,
  Message,
  type Client,
  type Guild,
  type GuildMember,
  type MessageReactionPayload,
  type PartialGuildMember,
  type PartialMessage,
  type TextBasedChannel,
  type User,
} from "@fluxerjs/core";

import type { BridgeConnection } from "../connection.js";
import type {
  ActionEnvelope,
  BridgeActionResult,
  BridgeGuild,
  BridgeGuildMember,
  BridgeMessage,
  BridgeMessageDelete,
  BridgeReaction,
  BridgeUser,
  DeleteMessageActionData,
  EditMessageActionData,
  ReactionActionData,
  SendMessageActionData,
  TypingActionData,
} from "../protocol.js";
import { errorMessage } from "../protocol.js";

/**
 * Bridges a Fluxer.js Client to the BotBridge server.
 *
 * ```ts
 * const bridge = new BridgeConnection({
 *   url: "ws://localhost:8080/ws",
 *   role: "adapter",
 *   platform: "fluxer",
 * });
 * const adapter = new FluxerAdapter(client, bridge);
 * adapter.start();
 * bridge.connect();
 * await client.login(token);
 * ```
 */
export class FluxerAdapter {
  private readonly client: Client;
  private readonly bridge: BridgeConnection;
  private started = false;

  constructor(client: Client, bridge: BridgeConnection) {
    if (bridge.platform !== "fluxer") {
      throw new Error("FluxerAdapter requires a bridge connection with platform \"fluxer\"");
    }
    this.client = client;
    this.bridge = bridge;
  }

  start(): void {
    if (this.started) return;
    this.started = true;

    this.bridge.onEnvelope((envelope) => {
      if (envelope.op !== "action") return;
      void this.handleAction(envelope);
    });

    this.bridge.onStatus((status) => {
      if (status === "open") this.sendReady();
    });

    this.client.on(Events.Ready, () => {
      this.sendReady();
    });

    if (this.client.user) {
      this.sendReady();
    }

    this.client.on(Events.MessageCreate, (message) => {
      if (!this.shouldForwardMessage(message)) return;
      this.bridge.sendEvent("messageCreate", normalizeMessage(message));
    });

    this.client.on(Events.MessageUpdate, async (_old, message) => {
      try {
        const full = await Message.resolve(message);
        if (!this.shouldForwardMessage(full)) return;
        this.bridge.sendEvent("messageUpdate", normalizeMessage(full));
      } catch (error) {
        this.bridge.sendEvent("error", { message: errorMessage(error) });
      }
    });

    this.client.on(Events.MessageDelete, (message) => {
      this.bridge.sendEvent("messageDelete", normalizeDelete(message));
    });

    this.client.on(Events.MessageReactionAdd, (payload) => {
      void this.forwardReaction(payload, "messageReactionAdd");
    });

    this.client.on(Events.MessageReactionRemove, (payload) => {
      void this.forwardReaction(payload, "messageReactionRemove");
    });

    this.client.on(Events.GuildCreate, (guild) => {
      this.bridge.sendEvent("guildCreate", normalizeGuild(guild));
    });

    this.client.on(Events.GuildDelete, (guild) => {
      this.bridge.sendEvent("guildDelete", normalizeGuild(guild));
    });

    this.client.on(Events.GuildMemberAdd, (member) => {
      this.bridge.sendEvent("guildMemberAdd", normalizeMember(member));
    });

    this.client.on(Events.GuildMemberRemove, (member) => {
      this.bridge.sendEvent("guildMemberRemove", normalizeMember(member));
    });

    this.client.on(Events.Error, (error) => {
      this.bridge.sendEvent("error", { message: errorMessage(error) });
    });
  }

  private sendReady(): void {
    this.bridge.sendEvent("ready", {
      platform: "fluxer",
      user: this.client.user ? normalizeUser(this.client.user) : null,
    });
  }

  private shouldForwardMessage(message: Message): boolean {
    return !this.client.user || message.author.id !== this.client.user.id;
  }

  private async forwardReaction(
    payload: MessageReactionPayload,
    event: "messageReactionAdd" | "messageReactionRemove",
  ): Promise<void> {
    if (this.client.user && payload.userId === this.client.user.id) return;

    this.bridge.sendEvent(event, {
      messageId: payload.messageId,
      channelId: payload.channelId,
      guildId: payload.message?.guildId ?? payload.reaction.guildId,
      userId: payload.userId,
      userBot: payload.user.bot,
      emoji: {
        id: payload.emoji.id ?? null,
        name: payload.emoji.name,
        animated: Boolean(payload.emoji.animated),
      },
    });
  }

  private async handleAction(action: ActionEnvelope): Promise<void> {
    try {
      switch (action.action) {
        case "sendMessage": {
          const data = action.data as SendMessageActionData;
          const channel = await this.fetchTextChannel(data.channelId);
          const message = await channel.send({
            content: data.content,
            ...(data.replyToId
              ? {
                  replyTo: {
                    channelId: data.channelId,
                    messageId: data.replyToId,
                  },
                }
              : {}),
          });
          this.reply(action, { channelId: channel.id, messageId: message.id });
          return;
        }
        case "editMessage": {
          const data = action.data as EditMessageActionData;
          const message = await this.client.channels.fetchMessage(
            data.channelId,
            data.messageId,
          );
          await message.edit({ content: data.content });
          this.reply(action, { channelId: data.channelId, messageId: data.messageId });
          return;
        }
        case "deleteMessage": {
          const data = action.data as DeleteMessageActionData;
          const message = await this.client.channels.fetchMessage(
            data.channelId,
            data.messageId,
          );
          await message.delete();
          this.reply(action, { channelId: data.channelId, messageId: data.messageId });
          return;
        }
        case "addReaction": {
          const data = action.data as ReactionActionData;
          const message = await this.client.channels.fetchMessage(
            data.channelId,
            data.messageId,
          );
          await message.react(data.emoji);
          this.reply(action, { channelId: data.channelId, messageId: data.messageId });
          return;
        }
        case "removeReaction": {
          const data = action.data as ReactionActionData;
          const message = await this.client.channels.fetchMessage(
            data.channelId,
            data.messageId,
          );
          if (this.client.user) {
            await message.removeReaction(data.emoji, this.client.user.id);
          } else {
            await message.removeReaction(data.emoji);
          }
          this.reply(action, { channelId: data.channelId, messageId: data.messageId });
          return;
        }
        case "sendTyping": {
          const data = action.data as TypingActionData;
          const channel = await this.fetchTextChannel(data.channelId);
          await channel.sendTyping();
          this.reply(action, { channelId: data.channelId });
          return;
        }
        default: {
          this.reply(action, undefined, `unsupported action: ${action.action}`);
        }
      }
    } catch (error) {
      this.reply(action, undefined, errorMessage(error));
    }
  }

  private reply(
    action: ActionEnvelope,
    data: BridgeActionResult | undefined,
    error?: string,
  ): void {
    this.bridge.sendResult(action.id, error === undefined, data, error);
  }

  private async fetchTextChannel(channelId: string): Promise<TextBasedChannel> {
    const channel = await this.client.channels.fetch(channelId);
    if (!channel.isTextBased()) {
      throw new Error(`channel ${channelId} is not text based`);
    }
    return channel;
  }
}

function normalizeUser(user: User): BridgeUser {
  return {
    id: user.id,
    username: user.username,
    displayName: user.globalName ?? user.username,
    bot: user.bot,
  };
}

function normalizeMessage(message: Message): BridgeMessage {
  return {
    id: message.id,
    channelId: message.channelId,
    guildId: message.guildId,
    guildName: message.guild?.name ?? null,
    content: message.content,
    author: normalizeUser(message.author),
    createdTimestamp: message.createdAt.getTime(),
    replyToId: message.messageReference?.messageId ?? null,
  };
}

function normalizeDelete(message: PartialMessage): BridgeMessageDelete {
  return {
    id: message.id,
    channelId: message.channelId,
    guildId: message.guildId,
  };
}

function normalizeGuild(guild: Guild): BridgeGuild {
  return {
    id: guild.id,
    name: guild.name,
    memberCount: guild.memberCount,
    iconUrl: guild.iconURL(),
  };
}

function normalizeMember(member: GuildMember | PartialGuildMember): BridgeGuildMember {
  return {
    userId: member.id,
    guildId: member.guild.id,
    username: member.user.username,
    displayName: member.user.globalName ?? member.user.username,
    bot: member.user.bot,
    joinedTimestamp: member.partial ? null : member.joinedAt.getTime(),
  };
}
