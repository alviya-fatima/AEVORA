import { auth } from "@/lib/firebase";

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

export type KeyListResponse = {
  email: string | null;
  name: string | null;
  keys: ApiKeySummary[];
};

export type CreateKeyResponse = {
  key: ApiKeySummary;
  token: string;
};

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

async function authHeaders(): Promise<Record<string, string>> {
  const user = auth.currentUser;

  if (!user) {
    throw new Error("You are not signed in.");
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

export async function fetchMyKeys(): Promise<KeyListResponse> {
  const headers = await authHeaders();
  const res = await fetch("/api/keys", { headers, cache: "no-store" });
  const data = asRecord(await readJson(res));

  if (!res.ok) {
    throw new Error(failureMessage(data, res.status));
  }

  return {
    email: typeof data?.email === "string" ? data.email : null,
    name: typeof data?.name === "string" ? data.name : null,
    keys: Array.isArray(data?.keys) ? (data.keys as ApiKeySummary[]) : [],
  };
}

export async function createApiKey(name?: string): Promise<CreateKeyResponse> {
  const headers = await authHeaders();
  const res = await fetch("/api/keys", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(name ? { name } : {}),
  });
  const data = asRecord(await readJson(res));
  const key = asRecord(data?.key);

  if (!res.ok || typeof data?.token !== "string" || !key) {
    throw new Error(failureMessage(data, res.status));
  }

  return { key: key as ApiKeySummary, token: data.token };
}

export async function revokeApiKey(id: string): Promise<void> {
  const headers = await authHeaders();
  const res = await fetch(`/api/keys?id=${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers,
  });
  const data = asRecord(await readJson(res));

  if (!res.ok) {
    throw new Error(failureMessage(data, res.status));
  }
}

export async function requestWelcomeEmail(provider?: string): Promise<void> {
  try {
    const headers = await authHeaders();
    await fetch("/api/welcome", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(provider ? { provider } : {}),
    });
  } catch {
    /* welcome email is best-effort */
  }
}
