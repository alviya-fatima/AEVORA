import { createPublicKey, verify, type JsonWebKey } from "node:crypto";

const JWKS_URL =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const IDENTITY_TOOLKIT_URL =
  "https://identitytoolkit.googleapis.com/v1/accounts:lookup";
const JWKS_TTL_MS = 60 * 60 * 1000;
const CLOCK_SKEW_SECONDS = 60;

const FIREBASE_API_KEY =
  process.env.FIREBASE_API_KEY ||
  process.env.NEXT_PUBLIC_FIREBASE_API_KEY ||
  "";

export const FIREBASE_PROJECT_ID =
  process.env.FIREBASE_PROJECT_ID ||
  process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ||
  "aveora-d18d0";

export type FirebaseUser = {
  uid: string;
  email?: string;
  name?: string;
  provider?: string;
};

export class AuthError extends Error {
  status: number;

  constructor(message: string, status = 401) {
    super(message);
    this.name = "AuthError";
    this.status = status;
  }
}

let jwksCache: { keys: Map<string, JsonWebKey>; expiresAt: number } | null = null;

async function fetchJwks(): Promise<Map<string, JsonWebKey>> {
  const res = await fetch(JWKS_URL, { cache: "no-store" });

  if (!res.ok) {
    throw new Error(`JWKS request failed with HTTP ${res.status}`);
  }

  const body = (await res.json()) as { keys?: JsonWebKey[] };
  const keys = new Map<string, JsonWebKey>();

  for (const key of body.keys ?? []) {
    if (key && typeof key.kid === "string" && key.kty === "RSA") {
      keys.set(key.kid, key);
    }
  }

  if (keys.size === 0) {
    throw new Error("JWKS response contained no usable keys");
  }

  jwksCache = { keys, expiresAt: Date.now() + JWKS_TTL_MS };
  return keys;
}

async function getJwks(force: boolean): Promise<Map<string, JsonWebKey>> {
  if (!force && jwksCache && jwksCache.expiresAt > Date.now()) {
    return jwksCache.keys;
  }
  return fetchJwks();
}

function decodeJsonPart(part: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    /* fall through */
  }
  throw new AuthError("Malformed ID token");
}

function splitToken(token: string): {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  signedData: string;
  signature: Buffer;
} {
  const parts = token.split(".");

  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new AuthError("Malformed ID token");
  }

  return {
    header: decodeJsonPart(parts[0]),
    payload: decodeJsonPart(parts[1]),
    signedData: `${parts[0]}.${parts[1]}`,
    signature: Buffer.from(parts[2], "base64url"),
  };
}

function validateClaims(payload: Record<string, unknown>): FirebaseUser {
  const now = Math.floor(Date.now() / 1000);

  if (payload.aud !== FIREBASE_PROJECT_ID) {
    throw new AuthError("Token audience mismatch");
  }

  if (payload.iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`) {
    throw new AuthError("Token issuer mismatch");
  }

  if (typeof payload.exp !== "number" || payload.exp <= now) {
    throw new AuthError("ID token has expired");
  }

  if (
    typeof payload.iat !== "number" ||
    payload.iat > now + CLOCK_SKEW_SECONDS
  ) {
    throw new AuthError("ID token was issued in the future");
  }

  if (
    typeof payload.auth_time !== "number" ||
    payload.auth_time > now + CLOCK_SKEW_SECONDS
  ) {
    throw new AuthError("ID token has an invalid auth_time");
  }

  if (
    typeof payload.sub !== "string" ||
    payload.sub.length === 0 ||
    payload.sub.length > 128
  ) {
    throw new AuthError("ID token has an invalid subject");
  }

  const firebase =
    payload.firebase && typeof payload.firebase === "object"
      ? (payload.firebase as Record<string, unknown>)
      : {};

  return {
    uid: payload.sub,
    email: typeof payload.email === "string" ? payload.email : undefined,
    name: typeof payload.name === "string" ? payload.name : undefined,
    provider:
      typeof firebase.sign_in_provider === "string"
        ? firebase.sign_in_provider
        : undefined,
  };
}

async function lookupIdentityToolkit(token: string): Promise<FirebaseUser> {
  if (!FIREBASE_API_KEY) {
    throw new AuthError("Authentication service unavailable", 503);
  }

  let res: Response;

  try {
    res = await fetch(
      `${IDENTITY_TOOLKIT_URL}?key=${encodeURIComponent(FIREBASE_API_KEY)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken: token }),
        cache: "no-store",
      }
    );
  } catch (error) {
    console.error("[aevora] Identity Toolkit request failed:", error);
    throw new AuthError("Authentication service unavailable", 503);
  }

  const body = (await res.json().catch(() => null)) as {
    users?: Array<{
      localId?: string;
      email?: string;
      displayName?: string;
      providerUserInfo?: Array<{ providerId?: string }>;
    }>;
  } | null;

  const user = body?.users?.[0];

  if (!res.ok || !user || typeof user.localId !== "string" || !user.localId) {
    throw new AuthError("Invalid or expired ID token");
  }

  const provider = user.providerUserInfo?.[0]?.providerId;

  return {
    uid: user.localId,
    email: typeof user.email === "string" ? user.email : undefined,
    name: typeof user.displayName === "string" ? user.displayName : undefined,
    provider: typeof provider === "string" ? provider : "password",
  };
}

export async function verifyFirebaseToken(token: string): Promise<FirebaseUser> {
  const trimmed = typeof token === "string" ? token.trim() : "";

  if (!trimmed) {
    throw new AuthError("Missing ID token");
  }

  const { header, payload, signedData, signature } = splitToken(trimmed);

  let keys: Map<string, JsonWebKey>;

  try {
    keys = await getJwks(false);
  } catch (error) {
    console.error(
      "[aevora] JWKS verification unavailable, falling back to Identity Toolkit:",
      error
    );
    return lookupIdentityToolkit(trimmed);
  }

  if (header.alg !== "RS256") {
    throw new AuthError("Unsupported ID token algorithm");
  }

  const kid = typeof header.kid === "string" ? header.kid : "";
  let jwk = keys.get(kid);

  if (!jwk) {
    try {
      keys = await getJwks(true);
      jwk = keys.get(kid);
    } catch {
      /* fall through to Identity Toolkit */
    }

    if (!jwk) {
      return lookupIdentityToolkit(trimmed);
    }
  }

  let publicKey: ReturnType<typeof createPublicKey>;
  try {
    publicKey = createPublicKey({ key: jwk, format: "jwk" });
  } catch {
    throw new AuthError("Invalid token signing key");
  }

  let valid = false;
  try {
    valid = verify(
      "RSA-SHA256",
      Buffer.from(signedData),
      publicKey,
      signature
    );
  } catch {
    valid = false;
  }

  if (!valid) {
    throw new AuthError("Invalid ID token signature");
  }

  return validateClaims(payload);
}
