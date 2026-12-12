# BotBridgeServer

Discord と Fluxer の Bot を、ひとつのボット実装で動かすためのブリッジサーバーです。

各プラットフォームの Bot アカウントで接続する「アダプター」と、コマンドやイベント処理を書く「ボット」を WebSocket でつなぎます。ボット側はプラットフォームの違いを意識せず、正規化されたイベントを受け取り、アクションを返します。

## アーキテクチャ

```text
Discord Gateway ── discord.js ────── example/discord ─┐
                                                      ├─ WebSocket ─ server ─ WebSocket ─ bot
Fluxer Gateway  ── @fluxerjs/core ── example/fluxer ──┘
```

- アダプターは各プラットフォームの Gateway に接続し、メッセージやリアクションなどのイベントを正規化してサーバーへ送ります。
- サーバーはアダプターのイベントを接続中のすべてのボットへブロードキャストします。
- ボットは `sendMessage` などのアクションを送り、サーバーが対象プラットフォームのアダプターへ転送します。
- アダプターはアクションを実行し、結果（メッセージ ID など）を返します。ボット側は `Promise` として結果を受け取れます。

## ディレクトリ構成

| パス | 内容 |
| --- | --- |
| `server/` | Go 製 WebSocket サーバー。認証、ルーティング、接続管理 |
| `client/` | TypeScript クライアントライブラリ。`discord.js` / `@fluxerjs/core` アダプターと `BotBridge` |
| `example/discord/` | Discord アダプターの実行例 |
| `example/fluxer/` | Fluxer アダプターの実行例 |
| `bot/` | 共通コマンド・イベントを実装したボットの実行例 |

## 必要環境

- Go 1.26 以降
- Node.js 24 以降 / npm 11 以降

## クイックスタート

### 1. クライアントライブラリをビルド

```powershell
cd client
npm install
npm run build
```

### 2. 各パッケージの依存関係をインストール

```powershell
cd ../example/discord
npm install

cd ../fluxer
npm install

cd ../../bot
npm install
```

### 3. ブリッジサーバーを起動

```powershell
cd ../server
$env:BRIDGE_ADDR = "127.0.0.1:8080"
$env:BRIDGE_TOKEN = "change-me"
go run .
```

`BRIDGE_TOKEN` を設定した場合は、アダプターとボット側にも同じ値を設定してください。未設定の場合は認証なしで接続できます（ローカル開発向け）。

### 4. アダプターを起動

Discord:

```powershell
cd ../example/discord
Copy-Item .env.example .env
# .env の DISCORD_TOKEN を設定
npm run dev
```

Fluxer:

```powershell
cd ../example/fluxer
Copy-Item .env.example .env
# .env の FLUXER_TOKEN を設定
npm run dev
```

### 5. ボットを起動

```powershell
cd ../../bot
Copy-Item .env.example .env
# 必要に応じて BRIDGE_URL / BRIDGE_TOKEN / COMMAND_PREFIX を設定
npm run dev
```

Discord または Fluxer で `!ping` と送信すると `Pong!` が返ります。

## サーバー

### 環境変数

| 変数 | 既定値 | 説明 |
| --- | --- | --- |
| `BRIDGE_ADDR` | `:8080` | 待ち受けアドレス。ローカル専用なら `127.0.0.1:8080` を推奨 |
| `BRIDGE_TOKEN` | なし | 接続時に要求する共有トークン。設定すると認証が必要 |

### エンドポイント

| パス | 内容 |
| --- | --- |
| `GET /ws` | WebSocket 接続 |
| `GET /healthz` | ヘルスチェック（`ok` を返す） |
| `GET /status` | 接続中のアダプター、ボット数、保留中アクション数を JSON で返す |

`/status` の例:

```json
{
  "adapters": {
    "discord": {
      "connected": true,
      "user": {
        "id": "123",
        "username": "mybot",
        "displayName": "My Bot",
        "bot": true
      }
    }
  },
  "bots": 1,
  "pendingActions": 0
}
```

### ビルド

```powershell
cd server
go build ./...
go vet ./...
# 実行ファイルを作る場合
go build -o botbridge-server.exe .
```

## アダプターの環境変数

### Discord (`example/discord`)

| 変数 | 必須 | 説明 |
| --- | --- | --- |
| `DISCORD_TOKEN` | はい | Discord Bot トークン |
| `BRIDGE_URL` | いいえ | 既定値 `ws://localhost:8080/ws` |
| `BRIDGE_TOKEN` | いいえ | サーバーと同じ共有トークン |

必要な Gateway Intents は `Guilds`, `GuildMessages`, `MessageContent`, `GuildMembers`, `GuildMessageReactions` です。メッセージ本文を扱うため、Discord Developer Portal で **Message Content Intent** を有効にしてください。

### Fluxer (`example/fluxer`)

| 変数 | 必須 | 説明 |
| --- | --- | --- |
| `FLUXER_TOKEN` | はい | Fluxer Bot トークン |
| `BRIDGE_URL` | いいえ | 既定値 `ws://localhost:8080/ws` |
| `BRIDGE_TOKEN` | いいえ | サーバーと同じ共有トークン |

## ボット (`bot`)

### 環境変数

| 変数 | 既定値 | 説明 |
| --- | --- | --- |
| `BRIDGE_URL` | `ws://localhost:8080/ws` | ブリッジサーバーの URL |
| `BRIDGE_TOKEN` | なし | サーバーと同じ共有トークン |
| `COMMAND_PREFIX` | `!` | コマンドのプレフィックス |
| `WELCOME_DISCORD_CHANNEL` | なし | 参加通知を送る Discord チャンネル ID |
| `WELCOME_FLUXER_CHANNEL` | なし | 参加通知を送る Fluxer チャンネル ID |

### 同梱コマンド

| コマンド | 説明 |
| --- | --- |
| `!ping` | 接続確認をします |
| `!hello` | 挨拶を返します |
| `!echo <text>` | 引数をそのまま返します |
| `!server` | 現在のサーバー情報を表示します |
| `!reaction` | メッセージに 👍 を付けます |
| `!help` | コマンド一覧を表示します |

`👋` リアクションが付くと `✅` を返す例や、メンバー参加時にウェルカムメッセージを送る例も含まれています。

## ライブラリとして使う

`@botbridge/client` はアダプター用の低レベル接続と、ボット用の高レベル API を提供します。

### アダプター

```ts
import { Client, GatewayIntentBits } from "discord.js";
import { BridgeConnection, DiscordAdapter } from "@botbridge/client";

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
  url: "ws://127.0.0.1:8080/ws",
  role: "adapter",
  platform: "discord",
  token: process.env.BRIDGE_TOKEN,
  reconnect: true,
});

new DiscordAdapter(client, bridge).start();
bridge.connect();

await client.login(process.env.DISCORD_TOKEN!);
```

Fluxer の場合は `FluxerAdapter` と `@fluxerjs/core` の `Client` を使います。

### ボット

```ts
import { BotBridge } from "@botbridge/client";

const bridge = new BotBridge({
  url: "ws://127.0.0.1:8080/ws",
  token: process.env.BRIDGE_TOKEN,
});

bridge.on("messageCreate", async (message, meta) => {
  if (message.author.bot) return;
  if (message.content !== "!ping") return;

  await bridge.sendMessage(meta.platform, {
    channelId: message.channelId,
    content: "Pong!",
    replyToId: message.id,
  });
});

bridge.connect();
```

`bridge.on()` でイベントを購読し、`bridge.sendMessage()` / `editMessage()` / `deleteMessage()` / `addReaction()` / `removeReaction()` / `sendTyping()` でアクションを実行できます。すべて `Promise` を返し、アダプター側の実行結果またはエラーを受け取ります。

## プロトコル

WebSocket 上では JSON のエンベロープをやり取りします。接続後、最初に `hello` を送信します。

### ハンドシェイク

アダプター:

```json
{
  "op": "hello",
  "role": "adapter",
  "platform": "discord",
  "token": "change-me"
}
```

ボット:

```json
{
  "op": "hello",
  "role": "bot",
  "token": "change-me"
}
```

サーバーは `hello` を返して接続を確立します。

```json
{
  "op": "hello",
  "role": "adapter",
  "platform": "discord"
}
```

### イベント（アダプター → ボット）

```json
{
  "op": "event",
  "event": "messageCreate",
  "platform": "discord",
  "data": {
    "id": "msg-id",
    "channelId": "channel-id",
    "guildId": "guild-id",
    "guildName": "My Server",
    "content": "!ping",
    "author": {
      "id": "user-id",
      "username": "tester",
      "displayName": "Tester",
      "bot": false
    },
    "createdTimestamp": 1700000000000,
    "replyToId": null
  },
  "ts": 1700000000000
}
```

| イベント | 内容 |
| --- | --- |
| `ready` | アダプターのログイン完了。`platform` と `user` |
| `messageCreate` | メッセージ作成 |
| `messageUpdate` | メッセージ編集 |
| `messageDelete` | メッセージ削除 |
| `messageReactionAdd` | リアクション追加 |
| `messageReactionRemove` | リアクション削除 |
| `guildCreate` | サーバー参加 |
| `guildDelete` | サーバー退出 |
| `guildMemberAdd` | メンバー参加 |
| `guildMemberRemove` | メンバー退出 |
| `adapterState` | アダプターの接続・切断 |
| `error` | アダプター側のエラー |

### アクション（ボット → アダプター）

```json
{
  "op": "action",
  "id": "request-id",
  "platform": "discord",
  "action": "sendMessage",
  "data": {
    "channelId": "channel-id",
    "content": "Pong!",
    "replyToId": "msg-id"
  }
}
```

| アクション | データ |
| --- | --- |
| `sendMessage` | `channelId`, `content`, `replyToId?` |
| `editMessage` | `channelId`, `messageId`, `content` |
| `deleteMessage` | `channelId`, `messageId` |
| `addReaction` | `channelId`, `messageId`, `emoji` |
| `removeReaction` | `channelId`, `messageId`, `emoji` |
| `sendTyping` | `channelId` |

### 結果（アダプター → ボット）

```json
{
  "op": "result",
  "id": "request-id",
  "ok": true,
  "data": {
    "channelId": "channel-id",
    "messageId": "new-message-id"
  }
}
```

失敗時は `ok: false` と `error` が返ります。

## 開発

```powershell
# クライアント
cd client
npm run typecheck
npm run build

# アダプターの例
cd ../example/discord
npm run typecheck

cd ../fluxer
npm run typecheck

# ボット
cd ../../bot
npm run typecheck

# サーバー
cd ../server
go build ./...
go vet ./...
```

アダプターとボットは再接続を自動で行います（指数バックオフ、最大 30 秒）。サーバーは一定間隔で Ping を送り、応答がない接続を切断します。

## 注意事項

- 共通コマンドはプレフィックス方式です。Fluxer には Discord のスラッシュコマンド／インタラクションと同等の仕組みがないため、両方で動くコマンドとして実装しています。
- 現時点で正規化しているのはテキストメッセージ、リアクション、サーバー／メンバーイベントです。添付ファイルや Embed は未対応です。
- 1 プラットフォームにつき 1 アダプター接続です。同じプラットフォームで新しい接続が来ると、古い接続は切断されます。
- `BRIDGE_TOKEN` を設定しない場合、`/ws` に到達できるクライアントは誰でも接続できます。外部に公開する場合は必ずトークンを設定し、TLS 終端やファイアウォールで保護してください。

## ライセンス

MIT
