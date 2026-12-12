import "dotenv/config";

import { Client, Events } from "@fluxerjs/core";

import { BridgeConnection, FluxerAdapter } from "@botbridge/client";

const token = process.env.FLUXER_TOKEN;
if (!token) {
  throw new Error("FLUXER_TOKEN is required");
}

const bridgeUrl = process.env.BRIDGE_URL ?? "ws://localhost:8080/ws";
const bridgeToken = process.env.BRIDGE_TOKEN;

const client = new Client();

const bridge = new BridgeConnection({
  url: bridgeUrl,
  role: "adapter",
  platform: "fluxer",
  token: bridgeToken,
  reconnect: true,
});

const adapter = new FluxerAdapter(client, bridge);

client.on(Events.Ready, () => {
  const user = client.user;
  console.log(`Fluxer に ${user ? user.username : "unknown"} としてログインしました`);
});

client.on(Events.Error, (error) => {
  console.error("[fluxer]", error);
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
