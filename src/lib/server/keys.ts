import { createHash, randomBytes } from "node:crypto";
import type { ApiKeyKind, ApiKeyRecord, UserRecord } from "./store";

export const API_KEY_PREFIX = "aev_live_";
export const API_KEY_PATTERN = /^aev_live_[0-9a-f]{48}$/;
export const MAX_ACTIVE_KEYS = 25;
export const MAX_KEY_NAME_LENGTH = 40;

export type ApiKeySummary = Omit<ApiKeyRecord, "hash">;

export function hashApiKey(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function generateKeyMaterial(): {
  token: string;
  hash: string;
  id: string;
  prefix: string;
  last4: string;
} {
  const secret = randomBytes(24).toString("hex");
  const token = `${API_KEY_PREFIX}${secret}`;

  return {
    token,
    hash: hashApiKey(token),
    id: `k_${randomBytes(6).toString("hex")}`,
    prefix: `${API_KEY_PREFIX}${secret.slice(0, 4)}`,
    last4: secret.slice(-4),
  };
}

export function publicKeySummary(key: ApiKeyRecord): ApiKeySummary {
  return {
    id: key.id,
    name: key.name,
    kind: key.kind,
    prefix: key.prefix,
    last4: key.last4,
    createdAt: key.createdAt,
    lastUsedAt: key.lastUsedAt,
    revokedAt: key.revokedAt,
  };
}

export function activeKeys(user: UserRecord): ApiKeyRecord[] {
  return user.keys.filter((key) => !key.revokedAt);
}

export function nextKeyKind(user: UserRecord): ApiKeyKind {
  return activeKeys(user).length === 0 ? "login" : "jarvis";
}

export function normalizeKeyName(value: unknown, fallback: string): string {
  const raw = typeof value === "string" ? value : "";
  const cleaned = raw.replace(/\s+/g, " ").trim().slice(0, MAX_KEY_NAME_LENGTH);
  return cleaned || fallback;
}

export function defaultKeyName(kind: ApiKeyKind, user: UserRecord): string {
  if (kind === "login") return "Terminal login key";

  const count = activeKeys(user).filter((key) => key.kind === "jarvis").length;
  return `Jarvis key ${count + 1}`;
}
