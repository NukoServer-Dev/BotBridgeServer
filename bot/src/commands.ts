import type {
  BotBridge,
  BridgeActionResult,
  BridgeMessage,
  SocialType,
} from "@botbridge/client";

export interface CommandContext {
  bridge: BotBridge;
  platform: SocialType;
  message: BridgeMessage;
  command: string;
  args: string[];
  reply(content: string): Promise<BridgeActionResult>;
  send(content: string): Promise<BridgeActionResult>;
  react(emoji: string): Promise<BridgeActionResult>;
  typing(): Promise<BridgeActionResult>;
}

export interface BridgeCommand {
  name: string;
  description: string;
  usage?: string;
  execute(context: CommandContext): Promise<void> | void;
}

export interface ParsedCommand {
  name: string;
  args: string[];
}

export function parseCommand(content: string, prefix: string): ParsedCommand | null {
  const trimmed = content.trim();
  if (!trimmed.startsWith(prefix)) return null;

  const body = trimmed.slice(prefix.length).trim();
  if (body.length === 0) return null;

  const [name, ...args] = body.split(/\s+/);
  if (!name) return null;

  return { name: name.toLowerCase(), args };
}

export function createContext(
  bridge: BotBridge,
  platform: SocialType,
  message: BridgeMessage,
  command: string,
  args: string[],
): CommandContext {
  return {
    bridge,
    platform,
    message,
    command,
    args,
    reply: (content) =>
      bridge.sendMessage(platform, {
        channelId: message.channelId,
        content,
        replyToId: message.id,
      }),
    send: (content) =>
      bridge.sendMessage(platform, {
        channelId: message.channelId,
        content,
      }),
    react: (emoji) =>
      bridge.addReaction(platform, {
        channelId: message.channelId,
        messageId: message.id,
        emoji,
      }),
    typing: () =>
      bridge.sendTyping(platform, {
        channelId: message.channelId,
      }),
  };
}

export function createDefaultCommands(): BridgeCommand[] {
  return [
    {
      name: "ping",
      description: "接続確認をします",
      execute: async (context) => {
        await context.reply(`Pong! 🏓 (${context.platform})`);
      },
    },
    {
      name: "hello",
      description: "挨拶を返します",
      execute: async (context) => {
        await context.reply(
          `${context.message.author.displayName} さん、こんにちは！`,
        );
      },
    },
    {
      name: "echo",
      description: "引数をそのまま返します",
      usage: "!echo <text>",
      execute: async (context) => {
        if (context.args.length === 0) {
          await context.reply("使い方: !echo <text>");
          return;
        }
        await context.reply(context.args.join(" "));
      },
    },
    {
      name: "server",
      description: "現在のサーバー情報を表示します",
      execute: async (context) => {
        const { guildId, guildName } = context.message;
        if (!guildId) {
          await context.reply("ここは DM です。");
          return;
        }
        await context.reply(
          `サーバー: ${guildName ?? "(名前不明)"}\nID: ${guildId}`,
        );
      },
    },
    {
      name: "reaction",
      description: "メッセージに 👍 を付けます",
      execute: async (context) => {
        await context.react("👍");
      },
    },
    {
      name: "help",
      description: "コマンド一覧を表示します",
      execute: async (context) => {
        await context.reply(
          [
            "!ping - 接続確認をします",
            "!hello - 挨拶を返します",
            "!echo <text> - 引数をそのまま返します",
            "!server - 現在のサーバー情報を表示します",
            "!reaction - メッセージに 👍 を付けます",
            "!help - コマンド一覧を表示します",
          ].join("\n"),
        );
      },
    },
  ];
}
