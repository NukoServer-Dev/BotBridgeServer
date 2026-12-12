import "dotenv/config";

import { BotBridge, type SocialType } from "@botbridge/client";

import {
  createContext,
  createDefaultCommands,
  parseCommand,
  type BridgeCommand,
} from "./commands.js";

const bridgeUrl = process.env.BRIDGE_URL ?? "ws://localhost:8080/ws";
const bridgeToken = process.env.BRIDGE_TOKEN;
const prefix = process.env.COMMAND_PREFIX ?? "!";

const welcomeChannels: Partial<Record<SocialType, string>> = {
  ...(process.env.WELCOME_DISCORD_CHANNEL
    ? { discord: process.env.WELCOME_DISCORD_CHANNEL }
    : {}),
  ...(process.env.WELCOME_FLUXER_CHANNEL
    ? { fluxer: process.env.WELCOME_FLUXER_CHANNEL }
    : {}),
};

const bridge = new BotBridge({
  url: bridgeUrl,
  token: bridgeToken,
  reconnect: true,
});

const commands = new Map<string, BridgeCommand>(
  createDefaultCommands().map((command) => [command.name, command]),
);

bridge.on("ready", ({ platform, user }) => {
  console.log(
    `[ready] ${platform}: ${user ? `${user.displayName} (${user.id})` : "ユーザー情報なし"}`,
  );
});

bridge.on("adapterState", ({ connected, user }) => {
  if (connected) {
    console.log(`[adapter] 接続: ${user ? user.displayName : "不明なユーザー"}`);
  } else {
    console.log("[adapter] 切断されました");
  }
});

bridge.on("messageCreate", async (message, meta) => {
  if (message.author.bot) return;

  const parsed = parseCommand(message.content, prefix);
  if (!parsed) return;

  const command = commands.get(parsed.name);
  if (!command) return;

  const context = createContext(
    bridge,
    meta.platform,
    message,
    parsed.name,
    parsed.args,
  );

  try {
    await command.execute(context);
  } catch (error) {
    console.error(`[command:${parsed.name}]`, error);
    await context
      .reply("コマンドの実行中にエラーが発生しました。")
      .catch(() => undefined);
  }
});

bridge.on("guildMemberAdd", async (member, meta) => {
  console.log(
    `[member:add] ${meta.platform}: ${member.displayName} (${member.guildId})`,
  );

  const channelId = welcomeChannels[meta.platform];
  if (!channelId || member.bot) return;

  await bridge
    .sendMessage(meta.platform, {
      channelId,
      content: `ようこそ、${member.displayName} さん！ 🎉`,
    })
    .catch((error: unknown) => {
      console.error("[member:add]", error);
    });
});

bridge.on("guildMemberRemove", (member, meta) => {
  console.log(
    `[member:remove] ${meta.platform}: ${member.displayName} (${member.guildId})`,
  );
});

bridge.on("messageReactionAdd", async (reaction, meta) => {
  if (reaction.userBot) return;
  if (reaction.emoji.name !== "👋") return;

  await bridge
    .addReaction(meta.platform, {
      channelId: reaction.channelId,
      messageId: reaction.messageId,
      emoji: "✅",
    })
    .catch(() => undefined);
});

bridge.on("error", ({ message }, meta) => {
  console.error(`[adapter:error] ${meta.platform}: ${message}`);
});

bridge.onStatus((status, detail) => {
  console.log(`[bridge] ${status}${detail ? ` (${detail})` : ""}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    console.log(`${signal} を受信しました。終了します。`);
    bridge.close();
    process.exit(0);
  });
}

console.log(`BotBridge ボットを起動します (${bridgeUrl}, prefix="${prefix}")`);
bridge.connect();
