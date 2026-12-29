import { FIREBASE_PROJECT_ID } from "@/lib/server/firebase-auth";
import { jsonResponse } from "@/lib/server/http";
import { storeBackendName } from "@/lib/server/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return jsonResponse({
    ok: true,
    service: "aevora-web",
    time: new Date().toISOString(),
    store: storeBackendName(),
    email: process.env.RESEND_API_KEY ? "configured" : "not_configured",
    firebaseProject: FIREBASE_PROJECT_ID,
  });
}
