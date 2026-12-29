import {
  AuthError,
  verifyFirebaseToken,
  type FirebaseUser,
} from "./firebase-auth";

export class ApiError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export function jsonResponse(data: unknown, status = 200): Response {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

export function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : null;
}

export async function requireFirebaseUser(
  request: Request
): Promise<FirebaseUser> {
  const token = bearerToken(request);

  if (!token) {
    throw new ApiError("Missing Authorization bearer token", 401);
  }

  return verifyFirebaseToken(token);
}

export async function readJsonObject(
  request: Request
): Promise<Record<string, unknown>> {
  const raw = await request.text();

  if (!raw.trim()) return {};

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ApiError("Request body must be valid JSON", 400);
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ApiError("Request body must be a JSON object", 400);
  }

  return parsed as Record<string, unknown>;
}

export function errorResponse(error: unknown): Response {
  if (error instanceof ApiError || error instanceof AuthError) {
    return jsonResponse({ error: error.message }, error.status);
  }

  console.error("[aevora] Unhandled API error:", error);
  return jsonResponse({ error: "Internal server error" }, 500);
}

const RATE_BUCKETS = new Map<string, { count: number; resetAt: number }>();

export function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  return request.headers.get("x-real-ip")?.trim() || "local";
}

export function rateLimit(
  request: Request,
  bucket: string,
  limit: number,
  windowMs: number
): void {
  const now = Date.now();

  if (RATE_BUCKETS.size > 5000) {
    for (const [key, entry] of RATE_BUCKETS) {
      if (entry.resetAt <= now) RATE_BUCKETS.delete(key);
    }
  }

  const key = `${bucket}:${clientIp(request)}`;
  const entry = RATE_BUCKETS.get(key);

  if (!entry || entry.resetAt <= now) {
    RATE_BUCKETS.set(key, { count: 1, resetAt: now + windowMs });
    return;
  }

  entry.count += 1;

  if (entry.count > limit) {
    const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    throw new ApiError(
      `Too many requests — please try again in ${retryAfter}s.`,
      429
    );
  }
}
