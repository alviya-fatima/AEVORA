"use client";

import { useState } from "react";
import KeyReveal from "@/components/KeyReveal";
import {
  createApiKey,
  type ApiKeySummary,
  type ApiKeyKind,
} from "@/lib/client-api";

type FirstKeyOnboardingProps = {
  email?: string | null;
  onDone: () => void;
};

type RevealedKey = {
  key: ApiKeySummary;
  token: string;
};

const KIND_LABEL: Record<ApiKeyKind, string> = {
  login: "TERMINAL LOGIN KEY",
  jarvis: "JARVIS KEY",
};

export default function FirstKeyOnboarding({
  email,
  onDone,
}: FirstKeyOnboardingProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revealed, setRevealed] = useState<RevealedKey | null>(null);

  async function createLoginKey() {
    try {
      setBusy(true);
      setError("");
      const result = await createApiKey();
      setRevealed(result);
    } catch (err: unknown) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : "Could not create your login key."
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[260] overflow-auto bg-[#030816] text-[#e6eeff]">
      {/* Atmosphere */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute left-1/2 top-[18%] h-[520px] w-[520px] -translate-x-1/2 rounded-full bg-[#3B82F6]/[0.16] blur-[140px]" />
        <div className="absolute left-1/2 top-[18%] h-[300px] w-[300px] -translate-x-1/2 rounded-full border border-[#60A5FA]/[0.16]" />
        <div className="absolute left-1/2 top-[18%] h-[520px] w-[520px] -translate-x-1/2 rounded-full border border-[#60A5FA]/[0.08]" />
        <div
          className="absolute inset-0 opacity-[0.10]"
          style={{
            backgroundImage:
              "linear-gradient(rgba(96,165,250,0.14) 1px, transparent 1px), linear-gradient(90deg, rgba(96,165,250,0.14) 1px, transparent 1px)",
            backgroundSize: "80px 80px",
          }}
        />
      </div>

      <div className="relative z-10 mx-auto flex min-h-full w-full max-w-3xl flex-col px-6 py-8">
        {/* Top bar */}
        <header className="flex items-center justify-between border-b border-[#60A5FA]/15 pb-5">
          <div className="flex items-center gap-4">
            <span className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-[#60A5FA] shadow-[0_0_12px_#60A5FA]" />
              <span className="text-[8px] tracking-[0.4em] text-[#e6eeff]/75">
                AEVORA
              </span>
            </span>

            <span className="h-3 w-px bg-[#60A5FA]/25" />

            <span className="text-[7px] tracking-[0.3em] text-[#93a4c8]/60">
              SECURE ONBOARDING
            </span>
          </div>

          <span className="text-[7px] tracking-[0.22em] text-[#93a4c8]/60">
            STEP 02 / 03
          </span>
        </header>

        <main className="flex flex-1 flex-col justify-center py-12">
          <div className="mb-9">
            <div className="mb-5 flex items-center gap-3">
              <span className="h-px w-12 bg-[#60A5FA]/50" />
              <span className="text-[7px] tracking-[0.4em] text-[#60A5FA]/85">
                ACCOUNT CREATED
              </span>
            </div>

            <h1 className="text-3xl font-extralight tracking-[0.12em] text-[#e6eeff] sm:text-4xl">
              CONNECT YOUR
              <br />
              <span className="text-[#93a4c8]/80">TERMINAL.</span>
            </h1>

            <p className="mt-5 max-w-xl text-[10px] leading-6 tracking-[0.06em] text-[#93a4c8]">
              AEVORA uses API keys to connect your terminal and future Jarvis
              services. Create your first key now — it becomes your terminal
              login key and is shown only once.
            </p>

            {email && (
              <div className="mt-5 inline-flex items-center gap-3 rounded-full border border-[#60A5FA]/25 bg-[#60A5FA]/[0.07] px-4 py-2">
                <span className="h-1.5 w-1.5 rounded-full bg-[#60A5FA] shadow-[0_0_8px_#60A5FA]" />
                <span className="text-[8px] tracking-[0.16em] text-[#dbeafe]/85">
                  {email}
                </span>
              </div>
            )}
          </div>

          {revealed ? (
            <KeyReveal
              token={revealed.token}
              keyName={revealed.key.name}
              kindLabel={KIND_LABEL[revealed.key.kind] ?? "API KEY"}
              onDone={onDone}
              doneLabel="CONTINUE TO PLANS"
            />
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="rounded-2xl border border-[#60A5FA]/20 bg-[#071226]/70 p-5">
                  <span className="text-[7px] tracking-[0.3em] text-[#60A5FA]">
                    01 · IDENTITY
                  </span>
                  <p className="mt-3 text-[9px] leading-5 tracking-[0.05em] text-[#dbeafe]/80">
                    Signed in and verified with Firebase.
                  </p>
                </div>

                <div className="rounded-2xl border border-[#60A5FA]/40 bg-[#60A5FA]/[0.08] p-5">
                  <span className="text-[7px] tracking-[0.3em] text-[#60A5FA]">
                    02 · LOGIN KEY
                  </span>
                  <p className="mt-3 text-[9px] leading-5 tracking-[0.05em] text-[#dbeafe]/85">
                    Create the key that authorizes your AEVORA terminal.
                  </p>
                </div>

                <div className="rounded-2xl border border-[#60A5FA]/15 bg-[#071226]/50 p-5">
                  <span className="text-[7px] tracking-[0.3em] text-[#93a4c8]/70">
                    03 · TERMINAL
                  </span>
                  <p className="mt-3 text-[9px] leading-5 tracking-[0.05em] text-[#93a4c8]/80">
                    Run <span className="font-mono text-[#93c5fd]">aevora</span>{" "}
                    and connect with{" "}
                    <span className="font-mono text-[#93c5fd]">
                      /account login
                    </span>
                    .
                  </p>
                </div>
              </div>

              {error && (
                <div className="mt-5 rounded-xl border border-[#f87171]/30 bg-[#f87171]/[0.08] px-4 py-3 text-[9px] tracking-[0.06em] text-[#fecaca]">
                  {error}
                </div>
              )}

              <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:items-center">
                <button
                  type="button"
                  onClick={createLoginKey}
                  disabled={busy}
                  className="rounded-full bg-[#3B82F6] px-8 py-4 text-[9px] font-medium tracking-[0.24em] text-white shadow-[0_0_36px_rgba(59,130,246,0.4)] transition-all duration-300 hover:bg-[#60A5FA] disabled:opacity-40"
                >
                  {busy ? "GENERATING KEY..." : "CREATE MY LOGIN KEY"}
                </button>

                <button
                  type="button"
                  onClick={onDone}
                  disabled={busy}
                  className="rounded-full border border-[#60A5FA]/25 px-6 py-4 text-[8px] tracking-[0.22em] text-[#93a4c8] transition-all duration-300 hover:border-[#60A5FA]/50 hover:text-[#dbeafe] disabled:opacity-40"
                >
                  SKIP FOR NOW
                </button>
              </div>

              <p className="mt-5 text-[8px] leading-5 tracking-[0.06em] text-[#93a4c8]/60">
                You can create, view and revoke keys anytime from ACCOUNT once
                you are inside AEVORA.
              </p>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
