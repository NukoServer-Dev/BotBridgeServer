import {
  Events,
  type Client,
  type Guild,
  type GuildMember,
  type Message,
  type MessageReaction,
  type PartialGuildMember,
  type PartialMessage,
  type PartialMessageReaction,
  type PartialUser,
  type MessageCreateOptions,
  type User,
} from "discord.js";

import type { BridgeConnection } from "../connection.js";
import type {
  ActionEnvelope,
  BridgeActionResult,
  BridgeEmoji,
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
 * Bridges a discord.js Client to the BotBridge server.
 *
 * ```ts
 * const bridge = new BridgeConnection({
 *   url: "ws://localhost:8080/ws",
 *   role: "adapter",
 *   platform: "discord",
 * });
 * const adapter = new DiscordAdapter(client, bridge);
 * adapter.start();
 * bridge.connect();
 * await client.login(token);
 * ```
 */
export class DiscordAdapter {
  private readonly client: Client;
  private readonly bridge: BridgeConnection;
  private started = false;

  constructor(client: Client, bridge: BridgeConnection) {
    if (bridge.platform !== "discord") {
      throw new Error("DiscordAdapter requires a bridge connection with platform \"discord\"");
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

    this.client.on(Events.ClientReady, () => {
      this.sendReady();
    });

    if (this.client.isReady()) {
      this.sendReady();
    }

    this.client.on(Events.MessageCreate, (message) => {
      if (!this.shouldForwardMessage(message)) return;
      this.bridge.sendEvent("messageCreate", normalizeMessage(message));
    });

    this.client.on(Events.MessageUpdate, (_old, message) => {
      if (!this.shouldForwardMessage(message)) return;
      this.bridge.sendEvent("messageUpdate", normalizeMessage(message));
    });

    this.client.on(Events.MessageDelete, (message) => {
      this.bridge.sendEvent("messageDelete", normalizeDelete(message));
    });

    this.client.on(Events.MessageReactionAdd, (reaction, user) => {
      void this.forwardReaction(reaction, user, "messageReactionAdd");
    });

    this.client.on(Events.MessageReactionRemove, (reaction, user) => {
      void this.forwardReaction(reaction, user, "messageReactionRemove");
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
    const user = this.client.user;
    this.bridge.sendEvent("ready", {
      platform: "discord",
      user: user ? normalizeUser(user) : null,
    });
  }

  private shouldForwardMessage(message: Message): boolean {
    return !this.client.user || message.author.id !== this.client.user.id;
  }

  private async forwardReaction(
    reaction: MessageReaction | PartialMessageReaction,
    user: User | PartialUser,
    event: "messageReactionAdd" | "messageReactionRemove",
  ): Promise<void> {
    if (this.client.user && user.id === this.client.user.id) return;

    let fullReaction = reaction;
    if (reaction.partial) {
      try {
        fullReaction = await reaction.fetch();
      } catch {
        // The message may have been deleted; still report what we know.
      }
    }

    const message = fullReaction.message;
    this.bridge.sendEvent(event, {
      messageId: message.id,
      channelId: message.channelId,
      guildId: message.guildId ?? null,
      userId: user.id,
      userBot: Boolean(user.bot),
      emoji: normalizeEmoji(fullReaction),
    });
  }

  private async handleAction(action: ActionEnvelope): Promise<void> {
    try {
      switch (action.action) {
        case "sendMessage": {
          const data = action.data as SendMessageActionData;
          const channel = await this.fetchTextChannel(data.channelId);
          const message = data.replyToId
            ? await channel
                .send({
                  content: data.content,
                  reply: { messageReference: data.replyToId },
                })
                .catch(() => channel.send({ content: data.content }))
            : await channel.send({ content: data.content });
          this.reply(action, { channelId: channel.id, messageId: message.id });
          return;
        }
        case "editMessage": {
          const data = action.data as EditMessageActionData;
          const message = await this.fetchMessage(data.channelId, data.messageId);
          await message.edit({ content: data.content });
          this.reply(action, { channelId: data.channelId, messageId: data.messageId });
          return;
        }
        case "deleteMessage": {
          const data = action.data as DeleteMessageActionData;
          const message = await this.fetchMessage(data.channelId, data.messageId);
          await message.delete();
          this.reply(action, { channelId: data.channelId, messageId: data.messageId });
          return;
        }
        case "addReaction": {
          const data = action.data as ReactionActionData;
          const message = await this.fetchMessage(data.channelId, data.messageId);
          await message.react(data.emoji);
          this.reply(action, { channelId: data.channelId, messageId: data.messageId });
          return;
        }
        case "removeReaction": {
          const data = action.data as ReactionActionData;
          const message = await this.fetchMessage(data.channelId, data.messageId);
          const reaction = message.reactions.cache.find((candidate) => {
            const id = candidate.emoji.id;
            const name = candidate.emoji.name;
            return (
              (id !== null && id === data.emoji) ||
              (name !== null && name === data.emoji) ||
              candidate.emoji.toString() === data.emoji
            );
          });
          if (reaction) {
            await reaction.users.remove();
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

  private async fetchTextChannel(channelId: string): Promise<BridgeTextChannel> {
    const channel = await this.client.channels.fetch(channelId);
    if (
      !channel ||
      !channel.isTextBased() ||
      !("send" in channel) ||
      !("sendTyping" in channel) ||
      !("messages" in channel)
    ) {
      throw new Error(`channel ${channelId} is not text based`);
    }
    return channel as unknown as BridgeTextChannel;
  }

  private async fetchMessage(channelId: string, messageId: string): Promise<Message> {
    const channel = await this.fetchTextChannel(channelId);
    return channel.messages.fetch(messageId);
  }
}

function normalizeUser(user: User): BridgeUser {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    bot: user.bot,
  };
}

function normalizeMessage(message: Message): BridgeMessage {
  return {
    id: message.id,
    channelId: message.channelId,
    guildId: message.guildId ?? null,
    guildName: message.guild?.name ?? null,
    content: message.content,
    author: normalizeUser(message.author),
    createdTimestamp: message.createdTimestamp,
    replyToId: message.reference?.messageId ?? null,
  };
}

function normalizeDelete(message: Message | PartialMessage): BridgeMessageDelete {
  return {
    id: message.id,
    channelId: message.channelId,
    guildId: message.guildId ?? null,
  };
}

function normalizeEmoji(reaction: MessageReaction | PartialMessageReaction): BridgeEmoji {
  return {
    id: reaction.emoji.id,
    name: reaction.emoji.name,
    animated: Boolean(reaction.emoji.animated),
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
    username: member.user?.username ?? "unknown",
    displayName: member.displayName ?? member.user?.username ?? "unknown",
    bot: Boolean(member.user?.bot),
    joinedTimestamp: member.joinedTimestamp ?? null,
  };
}

interface BridgeTextChannel {
  id: string;
  send(options: string | MessageCreateOptions): Promise<Message>;
  sendTyping(): Promise<void>;
  messages: {
    fetch(messageId: string): Promise<Message>;
  };
}
