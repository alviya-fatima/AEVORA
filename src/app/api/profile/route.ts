import { normalizeAvatar } from "@/lib/avatar-presets";
import {
  ApiError,
  errorResponse,
  jsonResponse,
  rateLimit,
  readJsonObject,
  requireFirebaseUser,
} from "@/lib/server/http";
import { ensureUser, getStore } from "@/lib/server/store";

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
      provider: user.provider ?? fbUser.provider ?? null,
      avatar: user.avatar ?? null,
      welcomeEmailSentAt: user.welcomeEmailSentAt ?? null,
      emailConfigured: Boolean(process.env.RESEND_API_KEY),
    });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(request: Request) {
  try {
    rateLimit(request, "profile-update", 30, 60 * 1000);
    const fbUser = await requireFirebaseUser(request);
    const body = await readJsonObject(request);
    const avatar = normalizeAvatar(body.avatar);

    if (!avatar) {
      throw new ApiError(
        "Invalid avatar — pick a preset color and emoji, or use your initials.",
        400
      );
    }

    const store = getStore();
    const user = await ensureUser(store, fbUser);
    user.avatar = avatar;
    user.updatedAt = new Date().toISOString();
    await store.saveUser(user);

    return jsonResponse({ avatar: user.avatar });
  } catch (error) {
    return errorResponse(error);
  }
}
