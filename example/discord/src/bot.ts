import "dotenv/config";

import { Client, Events, GatewayIntentBits } from "discord.js";

import { BridgeConnection, DiscordAdapter } from "@botbridge/client";

const token = process.env.DISCORD_TOKEN;
if (!token) {
  throw new Error("DISCORD_TOKEN is required");
}

const bridgeUrl = process.env.BRIDGE_URL ?? "ws://localhost:8080/ws";
const bridgeToken = process.env.BRIDGE_TOKEN;

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessageReactions,
  ],
});

const bridge = new BridgeConnection({
  url: bridgeUrl,
  role: "adapter",
  platform: "discord",
  token: bridgeToken,
  reconnect: true,
});

const adapter = new DiscordAdapter(client, bridge);

client.once(Events.ClientReady, (readyClient) => {
  console.log(`Discord に ${readyClient.user.tag} としてログインしました`);
});

client.on(Events.Error, (error) => {
  console.error("[discord]", error);
});

adapter.start();
bridge.connect();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    console.log(`${signal} を受信しました。終了します。`);
    bridge.close();
    void client.destroy();
    process.exit(0);
  });
}

await client.login(token);
