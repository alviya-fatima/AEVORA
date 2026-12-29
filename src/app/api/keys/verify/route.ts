import {
  bearerToken,
  errorResponse,
  jsonResponse,
  rateLimit,
  readJsonObject,
} from "@/lib/server/http";
import {
  API_KEY_PATTERN,
  hashApiKey,
  publicKeySummary,
} from "@/lib/server/keys";
import { getStore } from "@/lib/server/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function invalid(error: string): Response {
  return jsonResponse({ valid: false, error }, 401);
}

export async function POST(request: Request) {
  try {
    rateLimit(request, "keys-verify", 60, 60 * 1000);
    const body = await readJsonObject(request);
    const fromBody = typeof body.token === "string" ? body.token.trim() : "";
    const token = fromBody || bearerToken(request) || "";

    if (!token) {
      return invalid("Missing API key");
    }

    if (!API_KEY_PATTERN.test(token)) {
      return invalid("Invalid API key format");
    }

    const store = getStore();
    const hash = hashApiKey(token);
    const owner = await store.getKeyOwner(hash);

    if (!owner) {
      return invalid("Invalid API key");
    }

    const user = await store.getUser(owner.uid);
    const key = user?.keys.find((entry) => entry.id === owner.keyId);

    if (!user || !key || key.hash !== hash) {
      return invalid("Invalid API key");
    }

    if (key.revokedAt) {
      return invalid("API key has been revoked");
    }

    const now = new Date().toISOString();
    key.lastUsedAt = now;
    user.updatedAt = now;
    await store.saveUser(user);

    return jsonResponse({
      valid: true,
      key: publicKeySummary(key),
      user: {
        uid: user.uid,
        email: user.email ?? null,
        name: user.name ?? null,
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
