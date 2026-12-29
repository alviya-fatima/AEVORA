import {
  ApiError,
  errorResponse,
  jsonResponse,
  readJsonObject,
  requireFirebaseUser,
} from "@/lib/server/http";
import {
  activeKeys,
  defaultKeyName,
  generateKeyMaterial,
  MAX_ACTIVE_KEYS,
  nextKeyKind,
  normalizeKeyName,
  publicKeySummary,
} from "@/lib/server/keys";
import { ensureUser, getStore, type ApiKeyRecord } from "@/lib/server/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const fbUser = await requireFirebaseUser(request);
    const store = getStore();
    const user = await ensureUser(store, fbUser);

    return jsonResponse({
      email: user.email ?? fbUser.email ?? null,
      name: user.name ?? fbUser.name ?? null,
      keys: activeKeys(user)
        .slice()
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(publicKeySummary),
    });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const fbUser = await requireFirebaseUser(request);
    const body = await readJsonObject(request);
    const store = getStore();
    const user = await ensureUser(store, fbUser);

    if (activeKeys(user).length >= MAX_ACTIVE_KEYS) {
      throw new ApiError(
        `Key limit reached (${MAX_ACTIVE_KEYS} active keys). Revoke a key before creating another.`,
        409
      );
    }

    const kind = nextKeyKind(user);
    const material = generateKeyMaterial();
    const now = new Date().toISOString();

    const record: ApiKeyRecord = {
      id: material.id,
      name: normalizeKeyName(body.name, defaultKeyName(kind, user)),
      kind,
      prefix: material.prefix,
      last4: material.last4,
      hash: material.hash,
      createdAt: now,
    };

    await store.setKeyOwner(material.hash, { uid: user.uid, keyId: record.id });

    user.keys.push(record);
    user.updatedAt = now;

    try {
      await store.saveUser(user);
    } catch (error) {
      await store.deleteKeyOwner(material.hash).catch(() => undefined);
      throw error;
    }

    return jsonResponse(
      { key: publicKeySummary(record), token: material.token },
      201
    );
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const fbUser = await requireFirebaseUser(request);
    const id = new URL(request.url).searchParams.get("id");

    if (!id) {
      throw new ApiError("Missing key id", 400);
    }

    const store = getStore();
    const user = await ensureUser(store, fbUser);
    const key = user.keys.find((entry) => entry.id === id);

    if (!key || key.revokedAt) {
      throw new ApiError("Key not found", 404);
    }

    key.revokedAt = new Date().toISOString();
    user.updatedAt = key.revokedAt;

    await store.saveUser(user);
    await store.deleteKeyOwner(key.hash).catch((error) => {
      console.error("[aevora] Failed to remove key owner mapping:", error);
    });

    return jsonResponse({ ok: true, id });
  } catch (error) {
    return errorResponse(error);
  }
}
