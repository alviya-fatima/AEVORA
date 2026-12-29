# AEVORA Web

The official AEVORA account platform: landing page, authentication (Firebase), dashboard, avatar customization, plan selection, and Main API key management for the AEVORA terminal and future Jarvis services.

Built with Next.js 16 (App Router), React 19, Tailwind CSS v4, and Firebase Auth.

## Pages

| Route | Description |
| --- | --- |
| `/` | Landing page (sandboxed same-origin iframe of `public/aevora-landing.html`) + auth / plans / dashboard overlays + company footer |
| `/login` | Standalone email, Google, GitHub, Apple, and phone sign-in |
| `/facebook-login` | Facebook sign-in redirect |

After signing in, the **Dashboard** opens automatically (and stays reachable from the floating **DASHBOARD** button). It shows:

- welcome email status (send button when Resend is configured)
- avatar editor (preset color + preset emoji or initials, saved per account)
- **Main API key** card — generate once, or rotate with confirmation; the new key is revealed once
- a "More AEVORA customization coming soon" notice (voice styles, themes, wake words, accents)
- a **View Plans** button

## API routes

All routes run on Node.js, are dynamic, and send `Cache-Control: no-store`.

| Route | Auth | Description |
| --- | --- | --- |
| `GET /api/health` | none | Service status, active store backend (`redis` / `file`), email configured flag |
| `GET /api/keys` | Firebase ID token (Bearer) | Return account info (`email`, `name`, `provider`, `avatar`, `welcomeEmailSentAt`, `emailConfigured`) and active API keys |
| `POST /api/keys` | Firebase ID token (Bearer) | Create the single **Main API key**. Returns `409` if one already exists. Plaintext token is returned **once** |
| `POST /api/keys/rotate` | Firebase ID token (Bearer) | Generate a new Main API key, invalidate the old one immediately, return the new token once |
| `GET /api/profile` | Firebase ID token (Bearer) | Return profile fields (same account fields as `GET /api/keys`, without keys) |
| `PATCH /api/profile` | Firebase ID token (Bearer) | Update `{ "avatar": { "color": "...", "emoji": "" } }`; color must be a preset id, emoji a preset emoji (empty string = initials) |
| `POST /api/keys/verify` | API key in body `{ "token": "aev_live_..." }` or `Authorization: Bearer aev_live_...` | Validate a terminal key, update `lastUsedAt`, return key + user summary |
| `POST /api/welcome` | Firebase ID token (Bearer) | Send the welcome email once per user (deduped with `welcomeEmailSentAt`) |

Key format: `aev_live_` + 48 lowercase hex characters. Keys are stored only as SHA-256 hashes. There is **one active Main API key per account**; `DELETE /api/keys` is intentionally not supported — use rotation instead.

Rate limits (in-memory per IP, per route): create key 10 / 10 min, rotate key 5 / 10 min, verify 60 / min, welcome email 6 / 10 min, profile update 30 / min. Exceeding a limit returns `429` with a retry hint.

## Security (plain English)

The website is HTML/CSS/JS, so **anyone can view the frontend source** — that is normal for every website. The rule is: never put secrets in HTML or frontend code.

- **No secrets in `src/` or `public/`.** The leaked Google/Firebase key was removed from code and now lives only in the server-side `.env.local` (gitignored, never committed). `.env.example` holds placeholders only. Anything named `NEXT_PUBLIC_*` is compiled into the browser bundle, so only public config belongs there.
- **Firebase web config is public by design.** `NEXT_PUBLIC_FIREBASE_*` values identify the project, not grant admin access. Protect the project in Firebase Console (authorized domains, enabled providers, security rules). The server-only `FIREBASE_API_KEY` / `FIREBASE_PROJECT_ID` are used to verify ID tokens and fall back to the public values.
- **Every account API needs a Firebase ID token.** Requests without a valid token get `401`. The token is verified server-side with Google's JWKS (RS256) and Identity Toolkit fallback.
- **API keys are hashed.** Only a prefix + last 4 characters stay readable for display; the plaintext key is shown once and can be rotated at any time (the old key stops working immediately).
- **Rate limits on every API route** slow down brute force and abuse.
- **Security headers on every response** (`next.config.ts`): Content-Security-Policy (restricts scripts, frames, connections, fonts and images to known origins; blocks objects, base-tag hijacks and external form posts), clickjacking protection (`X-Frame-Options: DENY`, `frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, strict Referrer-Policy, Permissions-Policy (camera/mic/location/payment/USB disabled), `Cross-Origin-Opener-Policy: same-origin-allow-popups` (safe OAuth popups), HSTS in production, and `X-Powered-By` removed.
- **Landing iframe is locked down.** `public/aevora-landing.html` runs in a sandboxed iframe with `referrerPolicy="no-referrer"`, and its auth messages are accepted only from the same-origin iframe (no `postMessage(..., "*")`). Its CSP allows embedding only by this same origin.
- **Friendly auth errors.** Login screens never print raw `Firebase: Error (auth/...)` internals; users get clear messages and the details stay in the console.
- **Welcome email** is sent server-side through Resend; the API key never reaches the browser.

Still required by you (cannot be done in code):

1. Rotate/restrict the old leaked Google API key in Google Cloud Console. It has been removed from the code and scrubbed from git history, but it was public before — treat it as compromised and replace it.
2. Set `RESEND_API_KEY` and Redis/KV env vars in production.
3. Add your production domain to Firebase Auth authorized domains.

## Configuration

Copy `.env.example` to `.env.local` and fill in what you need:

- **Firebase web config (required, public)**: `NEXT_PUBLIC_FIREBASE_API_KEY`, `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN`, `NEXT_PUBLIC_FIREBASE_PROJECT_ID`, `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET`, `NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID`, `NEXT_PUBLIC_FIREBASE_APP_ID`, optional `NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID`.
- **Redis / Vercel KV** (`KV_REST_API_URL` + `KV_REST_API_TOKEN`, or `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN`): account store in production. Without it, a local JSON file is used (`AEVORA_DATA_FILE`, default `.aevora-data/store.json`, gitignored) — fine for local development, not for serverless production.
- **`RESEND_API_KEY`** (+ optional `AEVORA_EMAIL_FROM`, `AEVORA_EMAIL_REPLY_TO`): enables the welcome email. If unset, the endpoint reports `email_not_configured` and does not mark the user as emailed.
- **`NEXT_PUBLIC_SITE_URL`**: absolute URL used in welcome email links. Defaults to the request origin.
- **Server Firebase overrides**: `FIREBASE_API_KEY`, `FIREBASE_PROJECT_ID` (fall back to the `NEXT_PUBLIC_*` values).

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

curl -i -X POST http://localhost:3000/api/keys/rotate
# -> 401 { "error": "Missing Authorization bearer token" }

curl -i -X POST http://localhost:3000/api/keys/verify \
  -H "Content-Type: application/json" \
  -d '{"token":"aev_live_invalid"}'
# -> 401 { "valid": false, "error": "Invalid API key format" }

curl -I http://localhost:3000/
# -> Content-Security-Policy, X-Frame-Options: DENY, X-Content-Type-Options: nosniff, ...
```

To test a valid key end-to-end without Firebase Auth, seed `.aevora-data/store.json` with a user and a key record (SHA-256 of the token) and `keys` entry pointing at `{ uid, keyId }`. The full smoke script lives at `C:\Users\hp\AppData\Local\Temp\opencode\web-api-smoke.ps1`.

## Terminal integration

In the AEVORA harness (`AEVORA-harness`), set `AEVORA_API_URL` to this site's base URL. `/account login <key>` in the terminal validates the key against `POST /api/keys/verify`.
