import { auth } from "@/lib/firebase";
import type { AvatarConfig } from "@/lib/avatar-presets";

export type ApiKeyKind = "login" | "jarvis";

export type ApiKeySummary = {
  id: string;
  name: string;
  kind: ApiKeyKind;
  prefix: string;
  last4: string;
  createdAt: string;
  lastUsedAt?: string;
  revokedAt?: string;
};

export type AccountResponse = {
  email: string | null;
  name: string | null;
  provider: string | null;
  avatar: AvatarConfig | null;
  welcomeEmailSentAt: string | null;
  emailConfigured: boolean;
  keys: ApiKeySummary[];
};

export type CreateKeyResponse = {
  key: ApiKeySummary;
  token: string;
};

export type WelcomeEmailResponse = {
  sent: boolean;
  reason: string | null;
};

type JsonRecord = Record<string, unknown>;

export class ClientApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ClientApiError";
    this.status = status;
  }
}

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function asAvatar(value: unknown): AvatarConfig | null {
  const record = asRecord(value);
  if (!record) return null;
  if (typeof record.color !== "string") return null;
  return {
    color: record.color,
    emoji: typeof record.emoji === "string" ? record.emoji : "",
  };
}

async function authHeaders(): Promise<Record<string, string>> {
  const user = auth.currentUser;

  if (!user) {
    throw new ClientApiError("You are not signed in.", 401);
  }

  const token = await user.getIdToken();

  return { Authorization: `Bearer ${token}` };
}

async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

function failureMessage(data: JsonRecord | null, status: number): string {
  if (data && typeof data.error === "string" && data.error) {
    return data.error;
  }

  return `Request failed (${status}).`;
}

export async function fetchAccount(): Promise<AccountResponse> {
  const headers = await authHeaders();
  const res = await fetch("/api/keys", { headers, cache: "no-store" });
  const data = asRecord(await readJson(res));

  if (!res.ok) {
    throw new ClientApiError(failureMessage(data, res.status), res.status);
  }

  return {
    email: typeof data?.email === "string" ? data.email : null,
    name: typeof data?.name === "string" ? data.name : null,
    provider: typeof data?.provider === "string" ? data.provider : null,
    avatar: asAvatar(data?.avatar),
    welcomeEmailSentAt:
      typeof data?.welcomeEmailSentAt === "string"
        ? data.welcomeEmailSentAt
        : null,
    emailConfigured: data?.emailConfigured === true,
    keys: Array.isArray(data?.keys) ? (data.keys as ApiKeySummary[]) : [],
  };
}

export async function updateProfile(
  avatar: AvatarConfig
): Promise<AvatarConfig> {
  const headers = await authHeaders();
  const res = await fetch("/api/profile", {
    method: "PATCH",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ avatar }),
  });
  const data = asRecord(await readJson(res));

  if (!res.ok) {
    throw new ClientApiError(failureMessage(data, res.status), res.status);
  }

  return asAvatar(data?.avatar) ?? avatar;
}

async function parseCreatedKey(res: Response): Promise<CreateKeyResponse> {
  const data = asRecord(await readJson(res));
  const key = asRecord(data?.key);

  if (!res.ok || typeof data?.token !== "string" || !key) {
    throw new ClientApiError(failureMessage(data, res.status), res.status);
  }

  return { key: key as ApiKeySummary, token: data.token };
}

export async function createMainKey(): Promise<CreateKeyResponse> {
  const headers = await authHeaders();
  const res = await fetch("/api/keys", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });

  return parseCreatedKey(res);
}

export async function rotateMainKey(): Promise<CreateKeyResponse> {
  const headers = await authHeaders();
  const res = await fetch("/api/keys/rotate", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });

  return parseCreatedKey(res);
}

export async function requestWelcomeEmail(
  provider?: string
): Promise<WelcomeEmailResponse> {
  try {
    const headers = await authHeaders();
    const res = await fetch("/api/welcome", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(provider ? { provider } : {}),
    });
    const data = asRecord(await readJson(res));

    if (!res.ok) {
      return { sent: false, reason: "request_failed" };
    }

    return {
      sent: data?.sent === true,
      reason: typeof data?.reason === "string" ? data.reason : null,
    };
  } catch {
    return { sent: false, reason: "request_failed" };
  }
}
