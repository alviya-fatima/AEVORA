import type { BrainConversationTurn } from "./brain.js";

export type ChatRole = "user" | "assistant" | "command" | "output";

export interface ChatMessage {
  role: ChatRole;
  text: string;
  at: string;
}

export interface ChatRecord {
  id: string;
  title: string;
  renamed?: boolean;
  createdAt: string;
  updatedAt: string;
  cwd?: string;
  messages: ChatMessage[];
}

export interface HistoryState {
  version: 1;
  activeId: string | null;
  chats: ChatRecord[];
}

export const MAX_CHATS = 100;
export const MAX_MESSAGES_PER_CHAT = 400;
export const MAX_MESSAGE_CHARS = 4000;
export const MAX_TITLE_CHARS = 48;
export const MAX_RENAME_CHARS = 64;
export const MAX_CONVERSATION_TURNS = 8;

const ROLES: ChatRole[] = ["user", "assistant", "command", "output"];
const WAKE_WORD_RE = /^(?:hey|hi|ok|okay)?\s*aevora\b(?:,\s*|\s+)(?=\S)/i;

export function emptyHistory(): HistoryState {
  return { version: 1, activeId: null, chats: [] };
}

export function newChatId(now: Date = new Date(), rand: string = Math.random().toString(36).slice(2, 8)): string {
  return `c_${now.getTime().toString(36)}_${rand}`;
}

export function createChat(cwd?: string, now: Date = new Date()): ChatRecord {
  const stamp = now.toISOString();
  return {
    id: newChatId(now),
    title: "",
    createdAt: stamp,
    updatedAt: stamp,
    ...(cwd ? { cwd } : {}),
    messages: [],
  };
}

export function chatLabel(chat: Pick<ChatRecord, "title">): string {
  const title = chat.title.trim();
  return title || "New chat";
}

/** Turn the user's first request into a concise chat title. */
export function titleFromRequest(text: string): string {
  let t = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
  t = t.replace(WAKE_WORD_RE, "").trim() || t;
  t = t.replace(/^["'`]+|["'`]+$/g, "").trim();
  t = t.replace(/[.!?…,;:]+$/g, "").trim();
  if (!t) return "New chat";
  if (t.length <= MAX_TITLE_CHARS) return t;
  const cut = t.slice(0, MAX_TITLE_CHARS - 1);
  const lastSpace = cut.lastIndexOf(" ");
  const base = lastSpace > MAX_TITLE_CHARS * 0.5 ? cut.slice(0, lastSpace) : cut;
  return base.replace(/[,;:.\-–—]+$/g, "").trimEnd() + "…";
}

function clipText(text: string, limit: number = MAX_MESSAGE_CHARS): string {
  const t = String(text ?? "").replace(/\r\n?/g, "\n").trim();
  if (t.length <= limit) return t;
  return t.slice(0, limit - 1) + "…";
}

/**
 * Append a message to a chat, updating `updatedAt` and auto-titling the chat
 * from the first user request. Empty messages are ignored (returns null).
 */
export function appendMessage(
  chat: ChatRecord,
  role: ChatRole,
  text: string,
  now: Date = new Date(),
): ChatMessage | null {
  if (!ROLES.includes(role)) return null;
  const value = clipText(text);
  if (!value) return null;
  const hadUserMessage = chat.messages.some((m) => m.role === "user");
  const message: ChatMessage = { role, text: value, at: now.toISOString() };
  chat.messages.push(message);
  if (chat.messages.length > MAX_MESSAGES_PER_CHAT) {
    chat.messages = chat.messages.slice(-MAX_MESSAGES_PER_CHAT);
  }
  if (role === "user" && !chat.renamed && !hadUserMessage) {
    chat.title = titleFromRequest(value);
  }
  chat.updatedAt = message.at;
  return message;
}

/** Manually rename a chat. Returns false when the new title is empty. */
export function renameChat(chat: ChatRecord, title: string, now: Date = new Date()): boolean {
  const clean = String(title ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_RENAME_CHARS)
    .trim();
  if (!clean) return false;
  chat.title = clean;
  chat.renamed = true;
  chat.updatedAt = now.toISOString();
  return true;
}

/** Insert or move a chat to the top of the history (most recent first). */
export function upsertChat(state: HistoryState, chat: ChatRecord): HistoryState {
  const rest = state.chats.filter((c) => c.id !== chat.id);
  state.chats = [chat, ...rest]
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
    .slice(0, MAX_CHATS);
  state.activeId = chat.id;
  return state;
}

/** Validate and sanitize parsed JSON from disk into a HistoryState. */
export function normalizeHistory(parsed: unknown): HistoryState {
  const state = emptyHistory();
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return state;
  const record = parsed as Record<string, unknown>;
  const rawChats = Array.isArray(record.chats) ? record.chats : [];
  const fallbackTime = new Date(0).toISOString();
  const seen = new Set<string>();
  for (const raw of rawChats) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const c = raw as Record<string, unknown>;
    const id = typeof c.id === "string" && c.id.trim() ? c.id.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const createdAt = typeof c.createdAt === "string" && c.createdAt ? c.createdAt : fallbackTime;
    const updatedAt = typeof c.updatedAt === "string" && c.updatedAt ? c.updatedAt : createdAt;
    const chat: ChatRecord = {
      id,
      title: typeof c.title === "string" ? c.title.replace(/\s+/g, " ").trim().slice(0, MAX_RENAME_CHARS) : "",
      createdAt,
      updatedAt,
      messages: [],
    };
    if (c.renamed === true) chat.renamed = true;
    if (typeof c.cwd === "string" && c.cwd) chat.cwd = c.cwd;
    const rawMessages = Array.isArray(c.messages) ? c.messages : [];
    for (const rawMsg of rawMessages) {
      if (!rawMsg || typeof rawMsg !== "object" || Array.isArray(rawMsg)) continue;
      const m = rawMsg as Record<string, unknown>;
      const role = typeof m.role === "string" && ROLES.includes(m.role as ChatRole) ? (m.role as ChatRole) : null;
      const text = typeof m.text === "string" ? clipText(m.text) : "";
      if (!role || !text) continue;
      chat.messages.push({
        role,
        text,
        at: typeof m.at === "string" && m.at ? m.at : updatedAt,
      });
    }
    if (chat.messages.length > MAX_MESSAGES_PER_CHAT) {
      chat.messages = chat.messages.slice(-MAX_MESSAGES_PER_CHAT);
    }
    state.chats.push(chat);
  }
  state.chats.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  state.chats = state.chats.slice(0, MAX_CHATS);
  const activeId = typeof record.activeId === "string" ? record.activeId : null;
  state.activeId = activeId && state.chats.some((c) => c.id === activeId) ? activeId : null;
  return state;
}

/** Map chat messages to prior user/assistant turns for the AI brain prompt. */
export function toConversation(
  messages: ChatMessage[],
  maxTurns: number = MAX_CONVERSATION_TURNS,
): BrainConversationTurn[] {
  const turns: BrainConversationTurn[] = [];
  for (const m of messages) {
    if (m.role !== "user" && m.role !== "assistant") continue;
    const text = m.text.replace(/\s+/g, " ").trim().slice(0, 1200);
    if (!text) continue;
    turns.push({ role: m.role, text });
  }
  return turns.slice(-Math.max(1, maxTurns));
}

/** Find a saved chat by id, 1-based recency number, or title substring. */
export function findChats(chats: ChatRecord[], query: string): ChatRecord[] {
  const q = query.trim();
  if (!q) return chats;
  if (/^\d+$/.test(q)) {
    const idx = Number(q) - 1;
    return chats[idx] ? [chats[idx]!] : [];
  }
  const lower = q.toLowerCase();
  return chats.filter((c) => chatLabel(c).toLowerCase().includes(lower) || c.id.toLowerCase() === lower);
}
