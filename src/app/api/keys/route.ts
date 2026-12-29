import {
  ApiError,
  errorResponse,
  jsonResponse,
  rateLimit,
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

function emailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY);
}

export async function GET(request: Request) {
  try {
    const fbUser = await requireFirebaseUser(request);
    const store = getStore();
    const user = await ensureUser(store, fbUser);

    return jsonResponse({
      email: user.email ?? fbUser.email ?? null,
      name: user.name ?? fbUser.name ?? null,
      provider: user.provider ?? fbUser.provider ?? null,
      avatar: user.avatar ?? null,
      welcomeEmailSentAt: user.welcomeEmailSentAt ?? null,
      emailConfigured: emailConfigured(),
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
    rateLimit(request, "keys-create", 10, 10 * 60 * 1000);
    const fbUser = await requireFirebaseUser(request);
    const body = await readJsonObject(request).catch(
      () => ({}) as Record<string, unknown>
    );
    const store = getStore();
    const user = await ensureUser(store, fbUser);

    if (activeKeys(user).length >= MAX_ACTIVE_KEYS) {
      throw new ApiError(
        "You already have an active Main API key. Rotate it to get a new one — the old key stops working immediately.",
        409
      );
    }

    const kind = nextKeyKind(user);
    const material = generateKeyMaterial();
    const now = new Date().toISOString();

    const record: ApiKeyRecord = {
      id: material.id,
      name: normalizeKeyName(body.name, defaultKeyName()),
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
