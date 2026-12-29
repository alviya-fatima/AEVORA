import { promises as fs } from "node:fs";
import path from "node:path";
import type { AvatarConfig } from "../avatar-presets";

export type ApiKeyKind = "login" | "jarvis";

export type ApiKeyRecord = {
  id: string;
  name: string;
  kind: ApiKeyKind;
  prefix: string;
  last4: string;
  hash: string;
  createdAt: string;
  lastUsedAt?: string;
  revokedAt?: string;
};

export type UserRecord = {
  uid: string;
  email?: string;
  name?: string;
  provider?: string;
  avatar?: AvatarConfig;
  welcomeEmailSentAt?: string;
  keys: ApiKeyRecord[];
  createdAt: string;
  updatedAt: string;
};

export type KeyOwner = {
  uid: string;
  keyId: string;
};

export type FirebaseIdentity = {
  uid: string;
  email?: string;
  name?: string;
  provider?: string;
};

export interface Store {
  getUser(uid: string): Promise<UserRecord | null>;
  saveUser(user: UserRecord): Promise<void>;
  getKeyOwner(hash: string): Promise<KeyOwner | null>;
  setKeyOwner(hash: string, owner: KeyOwner): Promise<void>;
  deleteKeyOwner(hash: string): Promise<void>;
}

const USER_PREFIX = "aevora:user:";
const KEY_PREFIX = "aevora:key:";

function parseJson<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw.replace(/^\uFEFF/, "")) as T;
  } catch {
    return null;
  }
}

function parseUser(raw: string | null): UserRecord | null {
  const user = parseJson<UserRecord>(raw);
  if (!user || typeof user !== "object" || typeof user.uid !== "string") return null;
  if (!Array.isArray(user.keys)) user.keys = [];
  return user;
}

function parseOwner(raw: string | null): KeyOwner | null {
  const owner = parseJson<KeyOwner>(raw);
  if (!owner || typeof owner !== "object") return null;
  if (typeof owner.uid !== "string" || typeof owner.keyId !== "string") return null;
  return owner;
}

class RedisStore implements Store {
  private url: string;
  private token: string;

  constructor(url: string, token: string) {
    this.url = url;
    this.token = token;
  }

  private async command(args: Array<string | number>): Promise<unknown> {
    const res = await fetch(this.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(args),
      cache: "no-store",
    });

    const body = (await res.json().catch(() => null)) as
      | { result?: unknown; error?: string }
      | null;

    if (!res.ok || !body || body.error) {
      throw new Error(
        `KV store request failed: ${body?.error ?? `HTTP ${res.status}`}`
      );
    }

    return body.result ?? null;
  }

  async getUser(uid: string): Promise<UserRecord | null> {
    const raw = await this.command(["GET", `${USER_PREFIX}${uid}`]);
    return parseUser(typeof raw === "string" ? raw : null);
  }

  async saveUser(user: UserRecord): Promise<void> {
    await this.command(["SET", `${USER_PREFIX}${user.uid}`, JSON.stringify(user)]);
  }

  async getKeyOwner(hash: string): Promise<KeyOwner | null> {
    const raw = await this.command(["GET", `${KEY_PREFIX}${hash}`]);
    return parseOwner(typeof raw === "string" ? raw : null);
  }

  async setKeyOwner(hash: string, owner: KeyOwner): Promise<void> {
    await this.command(["SET", `${KEY_PREFIX}${hash}`, JSON.stringify(owner)]);
  }

  async deleteKeyOwner(hash: string): Promise<void> {
    await this.command(["DEL", `${KEY_PREFIX}${hash}`]);
  }
}

type FileData = {
  users: Record<string, UserRecord>;
  keys: Record<string, KeyOwner>;
};

let fileQueue: Promise<unknown> = Promise.resolve();

function withFileLock<T>(task: () => Promise<T>): Promise<T> {
  const run = fileQueue.then(task, task);
  fileQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

class FileStore implements Store {
  private file: string;

  constructor(file: string) {
    this.file = file;
  }

  private async read(): Promise<FileData> {
    try {
      const raw = await fs.readFile(this.file, "utf8");
      const parsed = parseJson<Partial<FileData>>(raw);
      return {
        users: parsed && typeof parsed.users === "object" && parsed.users
          ? parsed.users
          : {},
        keys: parsed && typeof parsed.keys === "object" && parsed.keys
          ? parsed.keys
          : {},
      };
    } catch {
      return { users: {}, keys: {} };
    }
  }

  private async write(data: FileData): Promise<void> {
    const dir = path.dirname(this.file);
    await fs.mkdir(dir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data, null, 2), "utf8");
    await fs.rename(tmp, this.file);
  }

  getUser(uid: string): Promise<UserRecord | null> {
    return withFileLock(async () => {
      const data = await this.read();
      return parseUser(JSON.stringify(data.users[uid] ?? null));
    });
  }

  saveUser(user: UserRecord): Promise<void> {
    return withFileLock(async () => {
      const data = await this.read();
      data.users[user.uid] = user;
      await this.write(data);
    });
  }

  getKeyOwner(hash: string): Promise<KeyOwner | null> {
    return withFileLock(async () => {
      const data = await this.read();
      return parseOwner(JSON.stringify(data.keys[hash] ?? null));
    });
  }

  setKeyOwner(hash: string, owner: KeyOwner): Promise<void> {
    return withFileLock(async () => {
      const data = await this.read();
      data.keys[hash] = owner;
      await this.write(data);
    });
  }

  deleteKeyOwner(hash: string): Promise<void> {
    return withFileLock(async () => {
      const data = await this.read();
      if (hash in data.keys) {
        delete data.keys[hash];
        await this.write(data);
      }
    });
  }
}

function redisConfig(): { url: string; token: string } | null {
  const url =
    process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token =
    process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

  if (url && token) return { url, token };
  return null;
}

export function storeBackendName(): "redis" | "file" {
  return redisConfig() ? "redis" : "file";
}

export function getStore(): Store {
  const redis = redisConfig();
  if (redis) return new RedisStore(redis.url, redis.token);

  const file =
    process.env.AEVORA_DATA_FILE ||
    path.join(process.cwd(), ".aevora-data", "store.json");
  return new FileStore(file);
}

export async function ensureUser(
  store: Store,
  identity: FirebaseIdentity
): Promise<UserRecord> {
  const now = new Date().toISOString();
  const existing = await store.getUser(identity.uid);

  if (existing) {
    let changed = false;

    if (identity.email && existing.email !== identity.email) {
      existing.email = identity.email;
      changed = true;
    }
    if (identity.name && existing.name !== identity.name) {
      existing.name = identity.name;
      changed = true;
    }
    if (identity.provider && existing.provider !== identity.provider) {
      existing.provider = identity.provider;
      changed = true;
    }

    if (changed) {
      existing.updatedAt = now;
      await store.saveUser(existing);
    }

    return existing;
  }

  const record: UserRecord = {
    uid: identity.uid,
    email: identity.email,
    name: identity.name,
    provider: identity.provider,
    keys: [],
    createdAt: now,
    updatedAt: now,
  };

  await store.saveUser(record);
  return record;
}
