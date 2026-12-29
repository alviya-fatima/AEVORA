import { sendWelcomeEmail } from "@/lib/server/email";
import {
  errorResponse,
  jsonResponse,
  rateLimit,
  readJsonObject,
  requireFirebaseUser,
} from "@/lib/server/http";
import { ensureUser, getStore } from "@/lib/server/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function resolveSiteUrl(request: Request): string {
  const configured =
    process.env.NEXT_PUBLIC_SITE_URL || process.env.AEVORA_SITE_URL;

  if (configured) return configured;

  try {
    return new URL(request.url).origin;
  } catch {
    return "https://alviya-fatima.github.io/AEVORA/";
  }
}

export async function POST(request: Request) {
  try {
    rateLimit(request, "welcome", 6, 10 * 60 * 1000);
    const fbUser = await requireFirebaseUser(request);
    const body = await readJsonObject(request).catch(
      () => ({}) as Record<string, unknown>
    );
    const store = getStore();
    const user = await ensureUser(store, fbUser);

    if (user.welcomeEmailSentAt) {
      return jsonResponse({ sent: false, reason: "already_sent" });
    }

    const email = user.email || fbUser.email;

    if (!email) {
      return jsonResponse({ sent: false, reason: "no_email" });
    }

    const provider =
      typeof body.provider === "string" && body.provider.trim()
        ? body.provider.trim().slice(0, 40)
        : fbUser.provider;

    const result = await sendWelcomeEmail({
      to: email,
      name: user.name ?? fbUser.name ?? null,
      provider,
      siteUrl: resolveSiteUrl(request),
    });

    if (result.sent) {
      user.welcomeEmailSentAt = new Date().toISOString();
      user.updatedAt = user.welcomeEmailSentAt;
      await store.saveUser(user);
    }

    return jsonResponse({ sent: result.sent, reason: result.reason ?? null });
  } catch (error) {
    return errorResponse(error);
  }
}
