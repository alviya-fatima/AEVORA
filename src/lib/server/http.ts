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
