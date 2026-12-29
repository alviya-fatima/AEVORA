# AEVORA Web

The official AEVORA account platform: landing page, authentication (Firebase), plan selection, and API-key management for the AEVORA terminal and future Jarvis services.

Built with Next.js 16 (App Router), React 19, Tailwind CSS v4, and Firebase Auth.

## Pages

| Route | Description |
| --- | --- |
| `/` | Landing page (iframe of `public/aevora-landing.html`) + auth / plans / onboarding / account overlays + company footer |
| `/login` | Standalone email, Google, GitHub, Apple, and phone sign-in |
| `/facebook-login` | Facebook sign-in redirect |

After signing in, users with no keys are guided through first-key onboarding (creates their **terminal login key**). Signed-in users get a floating **ACCOUNT** button to manage keys.

## API routes

All routes run on Node.js, are dynamic, and send `Cache-Control: no-store`.

| Route | Auth | Description |
| --- | --- | --- |
| `GET /api/health` | none | Service status, active store backend (`redis` / `file`), email configured flag |
| `GET /api/keys` | Firebase ID token (Bearer) | List the caller's active API keys |
| `POST /api/keys` | Firebase ID token (Bearer) | Create a key. First active key is `login`; later keys are `jarvis`. Returns the plaintext token **once** |
| `DELETE /api/keys?id=...` | Firebase ID token (Bearer) | Revoke a key (effective immediately) |
| `POST /api/keys/verify` | API key in body `{ "token": "aev_live_..." }` or `Authorization: Bearer aev_live_...` | Validate a terminal key, update `lastUsedAt`, return key + user summary |
| `POST /api/welcome` | Firebase ID token (Bearer) | Send the welcome email once per user (deduped with `welcomeEmailSentAt`) |

Key format: `aev_live_` + 48 lowercase hex characters. Keys are stored only as SHA-256 hashes. Up to 25 active keys per account.

## Configuration

Copy `.env.example` to `.env.local` and fill in what you need:

- **Redis / Vercel KV** (`KV_REST_API_URL` + `KV_REST_API_TOKEN`, or `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN`): account store in production. Without it, a local JSON file is used (`AEVORA_DATA_FILE`, default `.aevora-data/store.json`, gitignored) — fine for local development, not for serverless production.
- **`RESEND_API_KEY`** (+ optional `AEVORA_EMAIL_FROM`, `AEVORA_EMAIL_REPLY_TO`): enables the welcome email. If unset, the endpoint reports `email_not_configured` and does not mark the user as emailed.
- **`NEXT_PUBLIC_SITE_URL`**: absolute URL used in welcome email links. Defaults to the request origin.
- **Firebase**: ID tokens are verified with Google's JWKS (RS256) with an Identity Toolkit fallback. Project/key default to the public web config; override with `FIREBASE_PROJECT_ID` / `FIREBASE_API_KEY` if needed.

## Development

```bash
npm install
npm run dev        # next dev --webpack
npm run build      # next build --webpack
npm run start      # next start
npm run lint
```

## Quick API smoke test

With the dev or production server running (and no Redis env, so the file store is used):

```bash
curl http://localhost:3000/api/health
# -> { "ok": true, "store": "file", "email": "not_configured", ... }

curl -i http://localhost:3000/api/keys
# -> 401 { "error": "Missing Authorization bearer token" }

curl -i -X POST http://localhost:3000/api/keys/verify \
  -H "Content-Type: application/json" \
  -d '{"token":"aev_live_invalid"}'
# -> 401 { "valid": false, "error": "Invalid API key format" }
```

To test a valid key end-to-end without Firebase Auth, seed `.aevora-data/store.json` with a user and a key record (SHA-256 of the token) and `keys` entry pointing at `{ uid, keyId }`.

## Terminal integration

In the AEVORA harness (`AEVORA-harness`), set `AEVORA_API_URL` to this site's base URL. `/account login <key>` in the terminal validates the key against `POST /api/keys/verify`.
