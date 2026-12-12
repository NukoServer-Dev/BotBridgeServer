/** Supported chat platforms. */
export type SocialType = "discord" | "fluxer";

/** A bridge connection is either a native adapter or the bot runtime. */
export type BridgeRole = "adapter" | "bot";

export interface BridgeUser {
  id: string;
  username: string;
  displayName: string;
  bot: boolean;
}

export interface BridgeMessage {
  id: string;
  channelId: string;
  guildId: string | null;
  guildName: string | null;
  content: string;
  author: BridgeUser;
  createdTimestamp: number;
  replyToId: string | null;
}

export interface BridgeMessageDelete {
  id: string;
  channelId: string;
  guildId: string | null;
}

export interface BridgeEmoji {
  id: string | null;
  name: string | null;
  animated: boolean;
}

export interface BridgeReaction {
  messageId: string;
  channelId: string;
  guildId: string | null;
  userId: string;
  userBot: boolean;
  emoji: BridgeEmoji;
}

export interface BridgeGuild {
  id: string;
  name: string;
  memberCount: number | null;
  iconUrl: string | null;
}

export interface BridgeGuildMember {
  userId: string;
  guildId: string;
  username: string;
  displayName: string;
  bot: boolean;
  joinedTimestamp: number | null;
}

export interface BridgeAdapterState {
  connected: boolean;
  user?: BridgeUser | null;
}

export interface BridgeReadyPayload {
  platform: SocialType;
  user: BridgeUser | null;
}

export interface BridgeErrorPayload {
  message: string;
}

/** Normalized events forwarded from adapters to the bot runtime. */
export interface BridgeEventMap {
  ready: BridgeReadyPayload;
  messageCreate: BridgeMessage;
  messageUpdate: BridgeMessage;
  messageDelete: BridgeMessageDelete;
  messageReactionAdd: BridgeReaction;
  messageReactionRemove: BridgeReaction;
  guildCreate: BridgeGuild;
  guildDelete: BridgeGuild;
  guildMemberAdd: BridgeGuildMember;
  guildMemberRemove: BridgeGuildMember;
  adapterState: BridgeAdapterState;
  error: BridgeErrorPayload;
}

export type BridgeEventName = keyof BridgeEventMap;
export type BridgeEventData<E extends BridgeEventName> = BridgeEventMap[E];

/** Actions the bot runtime can ask an adapter to perform. */
export type BridgeActionName =
  | "sendMessage"
  | "editMessage"
  | "deleteMessage"
  | "addReaction"
  | "removeReaction"
  | "sendTyping";

export interface SendMessageActionData {
  channelId: string;
  content: string;
  replyToId?: string | null;
}

export interface EditMessageActionData {
  channelId: string;
  messageId: string;
  content: string;
}

export interface DeleteMessageActionData {
  channelId: string;
  messageId: string;
}

export interface ReactionActionData {
  channelId: string;
  messageId: string;
  emoji: string;
}

export interface TypingActionData {
  channelId: string;
}

export interface BridgeActionDataMap {
  sendMessage: SendMessageActionData;
  editMessage: EditMessageActionData;
  deleteMessage: DeleteMessageActionData;
  addReaction: ReactionActionData;
  removeReaction: ReactionActionData;
  sendTyping: TypingActionData;
}

export type BridgeActionData<A extends BridgeActionName> = BridgeActionDataMap[A];

export interface BridgeActionResult {
  channelId?: string;
  messageId?: string;
}

export interface HelloMessage {
  op: "hello";
  role: BridgeRole;
  platform?: SocialType;
  token?: string;
}

export interface HelloAck {
  op: "hello";
  role: BridgeRole;
  platform?: string;
}

export interface EventEnvelope<E extends BridgeEventName = BridgeEventName> {
  op: "event";
  event: E;
  platform: SocialType;
  data: BridgeEventMap[E];
  ts: number;
}

export interface ActionEnvelope<A extends BridgeActionName = BridgeActionName> {
  op: "action";
  id: string;
  platform: SocialType;
  action: A;
  data: BridgeActionDataMap[A];
}

export interface ResultEnvelope {
  op: "result";
  id: string;
  ok: boolean;
  data?: unknown;
  error?: string;
}

export interface ErrorEnvelope {
  op: "error";
  error: string;
}

export type ServerEnvelope = HelloAck | EventEnvelope | ActionEnvelope | ResultEnvelope | ErrorEnvelope;
export type ClientEnvelope = HelloMessage | EventEnvelope | ActionEnvelope | ResultEnvelope;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
