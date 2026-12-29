"use client";

import { useEffect, useState } from "react";
import { signOut } from "firebase/auth";
import KeyReveal from "@/components/KeyReveal";
import { auth } from "@/lib/firebase";
import {
  createApiKey,
  fetchMyKeys,
  revokeApiKey,
  type ApiKeyKind,
  type ApiKeySummary,
} from "@/lib/client-api";

type AccountKeysProps = {
  onClose: () => void;
};

type RevealedKey = {
  key: ApiKeySummary;
  token: string;
};

const KIND_BADGE: Record<ApiKeyKind, { label: string; className: string }> = {
  login: {
    label: "LOGIN",
    className: "border-[#60A5FA]/45 bg-[#60A5FA]/[0.14] text-[#bfdbfe]",
  },
  jarvis: {
    label: "JARVIS",
    className: "border-[#60A5FA]/20 bg-[#1D4ED8]/[0.18] text-[#93c5fd]",
  },
};

function formatDate(iso?: string): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function messageOf(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

export default function AccountKeys({ onClose }: AccountKeysProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [email, setEmail] = useState<string | null>(null);
  const [keys, setKeys] = useState<ApiKeySummary[]>([]);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<RevealedKey | null>(null);

  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        const data = await fetchMyKeys();
        if (cancelled) return;
        setEmail(data.email);
        setKeys(data.keys);
        setError("");
      } catch (err: unknown) {
        if (!cancelled) setError(messageOf(err, "Could not load your keys."));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  async function handleRefresh() {
    try {
      setLoading(true);
      setError("");
      const data = await fetchMyKeys();
      setEmail(data.email);
      setKeys(data.keys);
    } catch (err: unknown) {
      setError(messageOf(err, "Could not load your keys."));
    } finally {
      setLoading(false);
    }
  }

  async function handleCreate() {
    try {
      setBusy(true);
      setError("");
      setConfirmId(null);
      const result = await createApiKey(name.trim() || undefined);
      setKeys((current) => [result.key, ...current]);
      setRevealed(result);
      setName("");
    } catch (err: unknown) {
      setError(messageOf(err, "Could not create a key."));
    } finally {
      setBusy(false);
    }
  }

  async function handleRevoke(id: string) {
    try {
      setRevokingId(id);
      setError("");
      await revokeApiKey(id);
      setKeys((current) => current.filter((key) => key.id !== id));
      setConfirmId(null);
      if (revealed?.key.id === id) setRevealed(null);
    } catch (err: unknown) {
      setError(messageOf(err, "Could not revoke that key."));
    } finally {
      setRevokingId(null);
    }
  }

  async function handleSignOut() {
    try {
      await signOut(auth);
    } catch {
      /* ignore sign-out failures */
    }
    onClose();
  }

  const nextKindLabel = keys.length === 0 ? "CREATE LOGIN KEY" : "CREATE NEW KEY";

  return (
    <div className="fixed inset-0 z-[250] overflow-auto bg-[#030816] text-[#e6eeff]">
      {/* Atmosphere */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute -top-40 left-1/2 h-[460px] w-[460px] -translate-x-1/2 rounded-full bg-[#3B82F6]/[0.14] blur-[130px]" />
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
        <header className="flex items-center justify-between gap-4 border-b border-[#60A5FA]/15 pb-5">
          <button
            type="button"
            onClick={onClose}
            aria-label="Back to AEVORA"
            className="flex items-center gap-2 text-[8px] tracking-[0.26em] text-[#93a4c8] transition-colors duration-300 hover:text-white"
          >
            <span className="text-base leading-none">←</span>
            BACK
          </button>

          <div className="flex items-center gap-3">
            <span className="hidden items-center gap-2 sm:flex">
              <span className="h-2 w-2 rounded-full bg-[#60A5FA] shadow-[0_0_12px_#60A5FA]" />
              <span className="text-[8px] tracking-[0.4em] text-[#e6eeff]/75">
                AEVORA
              </span>
            </span>

            <span className="hidden h-3 w-px bg-[#60A5FA]/25 sm:block" />

            <span className="text-[7px] tracking-[0.3em] text-[#93a4c8]/60">
              ACCOUNT
            </span>
          </div>

          <div className="flex items-center gap-3">
            {email && (
              <span className="hidden max-w-[210px] truncate rounded-full border border-[#60A5FA]/25 bg-[#60A5FA]/[0.07] px-3 py-1.5 text-[8px] tracking-[0.1em] text-[#dbeafe]/85 md:block">
                {email}
              </span>
            )}

            <button
              type="button"
              onClick={handleSignOut}
              className="rounded-full border border-[#60A5FA]/20 px-3.5 py-1.5 text-[7px] tracking-[0.22em] text-[#93a4c8] transition-all duration-300 hover:border-[#60A5FA]/50 hover:text-white"
            >
              SIGN OUT
            </button>
          </div>
        </header>

        <main className="flex-1 py-12">
          <div className="mb-9">
            <div className="mb-5 flex items-center gap-3">
              <span className="h-px w-12 bg-[#60A5FA]/50" />
              <span className="text-[7px] tracking-[0.4em] text-[#60A5FA]/85">
                IDENTITY VERIFIED
              </span>
            </div>

            <h1 className="text-3xl font-extralight tracking-[0.12em] text-[#e6eeff] sm:text-4xl">
              API KEYS<span className="text-[#60A5FA]">.</span>
            </h1>

            <p className="mt-5 max-w-xl text-[10px] leading-6 tracking-[0.06em] text-[#93a4c8]">
              Keys authenticate the AEVORA terminal and future Jarvis services.
              They are shown once and stored only as hashes. Up to 25 active
              keys can exist at a time.
            </p>

            {email && (
              <p className="mt-3 text-[8px] tracking-[0.12em] text-[#93a4c8]/70 md:hidden">
                {email}
              </p>
            )}
          </div>

          {revealed && (
            <div className="mb-8">
              <KeyReveal
                token={revealed.token}
                keyName={revealed.key.name}
                kindLabel={KIND_BADGE[revealed.key.kind]?.label ?? "API KEY"}
                onDone={() => setRevealed(null)}
                doneLabel="DONE"
              />
            </div>
          )}

          {/* Create key */}
          <section className="rounded-2xl border border-[#60A5FA]/20 bg-[#071226]/70 p-5 backdrop-blur-sm sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-[7px] tracking-[0.3em] text-[#60A5FA]/85">
                CREATE A KEY
              </span>

              <span className="text-[7px] tracking-[0.22em] text-[#93a4c8]/55">
                {keys.length} / 25 ACTIVE
              </span>
            </div>

            <div className="mt-4 flex flex-col gap-2.5 sm:flex-row">
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={40}
                placeholder="Key name (optional) — e.g. Laptop terminal"
                className="flex-1 rounded-full border border-[#60A5FA]/15 bg-[#030816] px-5 py-3.5 text-[9px] tracking-[0.1em] text-[#e6eeff] outline-none placeholder:text-[#93a4c8]/45 transition-all duration-300 focus:border-[#60A5FA]/60"
              />

              <button
                type="button"
                onClick={handleCreate}
                disabled={busy || loading}
                className="rounded-full bg-[#3B82F6] px-6 py-3.5 text-[8px] font-medium tracking-[0.22em] text-white shadow-[0_0_30px_rgba(59,130,246,0.32)] transition-all duration-300 hover:bg-[#60A5FA] disabled:opacity-40"
              >
                {busy ? "GENERATING..." : nextKindLabel}
              </button>
            </div>

            <p className="mt-3 text-[8px] leading-5 tracking-[0.05em] text-[#93a4c8]/65">
              {keys.length === 0
                ? "Your first key becomes your terminal login key. Extra keys are for Jarvis and future devices."
                : "New keys are Jarvis keys. The terminal accepts any active key."}
            </p>
          </section>

          {error && (
            <div className="mt-5 rounded-xl border border-[#f87171]/30 bg-[#f87171]/[0.08] px-4 py-3 text-[9px] tracking-[0.06em] text-[#fecaca]">
              {error}
            </div>
          )}

          {/* Key list */}
          <section className="mt-8">
            <div className="mb-4 flex items-center justify-between">
              <span className="text-[7px] tracking-[0.3em] text-[#93a4c8]/65">
                ACTIVE KEYS
              </span>

              <button
                type="button"
                onClick={handleRefresh}
                disabled={loading}
                className="text-[7px] tracking-[0.24em] text-[#60A5FA]/80 transition-colors duration-300 hover:text-[#dbeafe] disabled:opacity-40"
              >
                {loading ? "REFRESHING..." : "REFRESH"}
              </button>
            </div>

            {loading && keys.length === 0 ? (
              <div className="rounded-2xl border border-[#60A5FA]/15 bg-[#071226]/50 px-5 py-8 text-center text-[8px] tracking-[0.26em] text-[#93a4c8]/60">
                LOADING KEYS...
              </div>
            ) : keys.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[#60A5FA]/25 bg-[#071226]/40 px-5 py-8 text-center">
                <p className="text-[9px] tracking-[0.14em] text-[#dbeafe]/80">
                  NO ACTIVE KEYS
                </p>
                <p className="mt-2 text-[8px] leading-5 tracking-[0.06em] text-[#93a4c8]/65">
                  Create your login key above to connect the AEVORA terminal.
                </p>
              </div>
            ) : (
              <ul className="space-y-2.5">
                {keys.map((key) => {
                  const badge = KIND_BADGE[key.kind] ?? {
                    label: key.kind.toUpperCase(),
                    className:
                      "border-[#60A5FA]/25 bg-[#60A5FA]/[0.08] text-[#bfdbfe]",
                  };
                  const created = formatDate(key.createdAt);
                  const used = formatDate(key.lastUsedAt);
                  const confirming = confirmId === key.id;
                  const revoking = revokingId === key.id;

                  return (
                    <li
                      key={key.id}
                      className="rounded-2xl border border-[#60A5FA]/15 bg-[#071226]/70 p-4 backdrop-blur-sm transition-colors duration-300 hover:border-[#60A5FA]/35 sm:p-5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-4">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2.5">
                            <span className="truncate text-[10px] tracking-[0.1em] text-[#e6eeff]">
                              {key.name}
                            </span>

                            <span
                              className={`rounded-full border px-2.5 py-0.5 text-[6px] tracking-[0.26em] ${badge.className}`}
                            >
                              {badge.label}
                            </span>
                          </div>

                          <div className="mt-2.5 font-mono text-[10px] text-[#93c5fd]">
                            {key.prefix}…{key.last4}
                          </div>

                          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[7px] tracking-[0.16em] text-[#93a4c8]/65">
                            {created && <span>CREATED {created.toUpperCase()}</span>}
                            <span>
                              {used
                                ? `LAST USED ${used.toUpperCase()}`
                                : "NEVER USED"}
                            </span>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          {confirming ? (
                            <>
                              <button
                                type="button"
                                onClick={() => handleRevoke(key.id)}
                                disabled={revoking}
                                className="rounded-full border border-[#f87171]/45 bg-[#f87171]/[0.12] px-4 py-2 text-[7px] tracking-[0.22em] text-[#fecaca] transition-all duration-300 hover:bg-[#f87171]/[0.22] disabled:opacity-40"
                              >
                                {revoking ? "REVOKING..." : "CONFIRM REVOKE"}
                              </button>

                              <button
                                type="button"
                                onClick={() => setConfirmId(null)}
                                disabled={revoking}
                                className="rounded-full border border-[#60A5FA]/20 px-3.5 py-2 text-[7px] tracking-[0.22em] text-[#93a4c8] transition-all duration-300 hover:text-white disabled:opacity-40"
                              >
                                KEEP
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmId(key.id)}
                              className="rounded-full border border-[#60A5FA]/20 px-4 py-2 text-[7px] tracking-[0.22em] text-[#93a4c8] transition-all duration-300 hover:border-[#f87171]/45 hover:text-[#fecaca]"
                            >
                              REVOKE
                            </button>
                          )}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <p className="mt-8 text-[8px] leading-5 tracking-[0.06em] text-[#93a4c8]/55">
            If a key leaks, revoke it here and create a new one. Revoking takes
            effect immediately for the terminal.
          </p>
        </main>
      </div>
    </div>
  );
}
