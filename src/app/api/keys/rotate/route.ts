import {
  errorResponse,
  jsonResponse,
  rateLimit,
  requireFirebaseUser,
} from "@/lib/server/http";
import {
  activeKeys,
  defaultKeyName,
  generateKeyMaterial,
  publicKeySummary,
} from "@/lib/server/keys";
import { ensureUser, getStore, type ApiKeyRecord } from "@/lib/server/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    rateLimit(request, "keys-rotate", 5, 10 * 60 * 1000);
    const fbUser = await requireFirebaseUser(request);
    const store = getStore();
    const user = await ensureUser(store, fbUser);

    const previous = activeKeys(user);
    const material = generateKeyMaterial();
    const now = new Date().toISOString();

    const record: ApiKeyRecord = {
      id: material.id,
      name: defaultKeyName(),
      kind: "login",
      prefix: material.prefix,
      last4: material.last4,
      hash: material.hash,
      createdAt: now,
    };

    await store.setKeyOwner(material.hash, { uid: user.uid, keyId: record.id });

    for (const key of previous) {
      key.revokedAt = now;
    }
    user.keys.push(record);
    user.updatedAt = now;

    try {
      await store.saveUser(user);
    } catch (error) {
      await store.deleteKeyOwner(material.hash).catch(() => undefined);
      throw error;
    }

    for (const key of previous) {
      await store.deleteKeyOwner(key.hash).catch((error) => {
        console.error("[aevora] Failed to remove rotated key owner mapping:", error);
      });
    }

    if (previous.length === 0) {
      return jsonResponse(
        { key: publicKeySummary(record), token: material.token, rotated: false },
        201
      );
    }

    return jsonResponse({
      key: publicKeySummary(record),
      token: material.token,
      rotated: true,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
