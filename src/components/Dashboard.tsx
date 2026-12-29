"use client";

import { useCallback, useEffect, useState } from "react";
import { signOut } from "firebase/auth";
import KeyReveal from "@/components/KeyReveal";
import {
  AVATAR_COLORS,
  AVATAR_EMOJIS,
  avatarColor,
  initialsFor,
} from "@/lib/avatar-presets";
import { auth } from "@/lib/firebase";
import {
  ClientApiError,
  createMainKey,
  fetchAccount,
  requestWelcomeEmail,
  rotateMainKey,
  updateProfile,
  type AccountResponse,
  type CreateKeyResponse,
} from "@/lib/client-api";

type DashboardProps = {
  onClose: () => void;
  onOpenPlans: () => void;
};

type BusyAction = "create" | "rotate" | "email" | "avatar" | null;

function formatDate(iso?: string | null): string | null {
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

function providerLabel(provider?: string | null): string {
  switch (provider) {
    case "google.com":
      return "Google";
    case "github.com":
      return "GitHub";
    case "facebook.com":
      return "Facebook";
    case "apple.com":
      return "Apple";
    case "password":
      return "Email";
    case "phone":
      return "Phone";
    default:
      return "AEVORA";
  }
}

export default function Dashboard({ onClose, onOpenPlans }: DashboardProps) {
  const [account, setAccount] = useState<AccountResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState<BusyAction>(null);
  const [revealed, setRevealed] = useState<CreateKeyResponse | null>(null);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [draftColor, setDraftColor] = useState("blue");
  const [draftEmoji, setDraftEmoji] = useState("");
  const [avatarNotice, setAvatarNotice] = useState("");
  const [emailNotice, setEmailNotice] = useState("");

  const load = useCallback(async (options?: { silent?: boolean; resetDraft?: boolean }) => {
    if (!options?.silent) setLoading(true);

    try {
      const data = await fetchAccount();
      setAccount(data);
      setLoadError("");

      if (!options?.silent || options?.resetDraft) {
        setDraftColor(data.avatar?.color ?? "blue");
        setDraftEmoji(data.avatar?.emoji ?? "");
      }
    } catch (err: unknown) {
      if (!options?.silent) {
        setLoadError(messageOf(err, "Could not load your dashboard."));
      }
    } finally {
      if (!options?.silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    fetchAccount()
      .then((data) => {
        if (cancelled) return;
        setAccount(data);
        setLoadError("");
        setDraftColor(data.avatar?.color ?? "blue");
        setDraftEmoji(data.avatar?.emoji ?? "");
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setLoadError(messageOf(err, "Could not load your dashboard."));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const savedColor = account?.avatar?.color ?? "blue";
  const savedEmoji = account?.avatar?.emoji ?? "";
  const avatarDirty = draftColor !== savedColor || draftEmoji !== savedEmoji;
  const currentKey = account?.keys[0] ?? null;
  const palette = avatarColor(draftColor);
  const displayName = account?.name?.trim() || account?.email?.split("@")[0] || "there";
  const initials = initialsFor(account?.name, account?.email);
  const sentDate = formatDate(account?.welcomeEmailSentAt);
  const emailConfigured = account?.emailConfigured === true;

  async function handleCreate() {
    try {
      setBusy("create");
      setActionError("");
      setConfirmRotate(false);
      const result = await createMainKey();
      setAccount((current) =>
        current ? { ...current, keys: [result.key] } : current
      );
      setRevealed(result);
    } catch (err: unknown) {
      if (err instanceof ClientApiError && err.status === 409) {
        void load({ silent: true, resetDraft: true });
      }
      setActionError(messageOf(err, "Could not create your Main API key."));
    } finally {
      setBusy(null);
    }
  }

  async function handleRotate() {
    try {
      setBusy("rotate");
      setActionError("");
      const result = await rotateMainKey();
      setAccount((current) =>
        current ? { ...current, keys: [result.key] } : current
      );
      setConfirmRotate(false);
      setRevealed(result);
    } catch (err: unknown) {
      setActionError(messageOf(err, "Could not rotate your Main API key."));
    } finally {
      setBusy(null);
    }
  }

  async function handleSaveAvatar() {
    try {
      setBusy("avatar");
      setActionError("");
      setAvatarNotice("");
      const avatar = await updateProfile({ color: draftColor, emoji: draftEmoji });
      setAccount((current) => (current ? { ...current, avatar } : current));
      setDraftColor(avatar.color);
      setDraftEmoji(avatar.emoji);
      setAvatarNotice("AVATAR SAVED");
    } catch (err: unknown) {
      setActionError(messageOf(err, "Could not save your avatar."));
    } finally {
      setBusy(null);
    }
  }

  async function handleSendWelcome() {
    try {
      setBusy("email");
      setActionError("");
      setEmailNotice("");
      const result = await requestWelcomeEmail(account?.provider ?? undefined);

      if (result.sent) {
        setEmailNotice("WELCOME EMAIL SENT");
        void load({ silent: true, resetDraft: true });
        return;
      }

      switch (result.reason) {
        case "already_sent":
          setEmailNotice("WELCOME EMAIL ALREADY SENT");
          void load({ silent: true, resetDraft: true });
          break;
        case "email_not_configured":
          setEmailNotice(
            "Email delivery is not configured yet. Add RESEND_API_KEY on the server to enable it."
          );
          break;
        default:
          setEmailNotice(
            "Could not send the welcome email right now. Try again in a moment."
          );
      }
    } finally {
      setBusy(null);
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

  return (
    <div className="fixed inset-0 z-[270] overflow-auto bg-[#030816] text-[#e6eeff]">
      {/* Atmosphere */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute -top-40 left-1/2 h-[460px] w-[460px] -translate-x-1/2 rounded-full bg-[#3B82F6]/[0.16] blur-[130px]" />
        <div className="absolute bottom-[-15%] right-[-10%] h-[360px] w-[360px] rounded-full bg-[#1D4ED8]/[0.14] blur-[120px]" />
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
              DASHBOARD
            </span>
          </div>

          <div className="flex items-center gap-3">
            {account?.email && (
              <span className="hidden max-w-[210px] truncate rounded-full border border-[#60A5FA]/25 bg-[#60A5FA]/[0.07] px-3 py-1.5 text-[8px] tracking-[0.1em] text-[#dbeafe]/85 md:block">
                {account.email}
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

        {loading && !account ? (
          <main className="flex flex-1 items-center justify-center py-24">
            <div className="text-center">
              <div className="mx-auto mb-5 h-8 w-8 animate-spin rounded-full border border-[#60A5FA]/20 border-t-[#60A5FA]" />
              <p className="text-[8px] tracking-[0.3em] text-[#93a4c8]/70">
                LOADING YOUR DASHBOARD...
              </p>
            </div>
          </main>
        ) : loadError && !account ? (
          <main className="flex flex-1 flex-col items-center justify-center py-24 text-center">
            <p className="max-w-md text-[10px] leading-6 tracking-[0.06em] text-[#fecaca]">
              {loadError}
            </p>
            <button
              type="button"
              onClick={() => void load()}
              className="mt-6 rounded-full border border-[#60A5FA]/35 bg-[#60A5FA]/[0.08] px-6 py-3 text-[8px] tracking-[0.24em] text-[#dbeafe] transition-all duration-300 hover:border-[#60A5FA]/70 hover:bg-[#60A5FA]/[0.16] hover:text-white"
            >
              TRY AGAIN
            </button>
          </main>
        ) : account ? (
          <main className="flex-1 py-10">
            {/* Hero */}
            <section className="flex flex-wrap items-center gap-5">
              <div
                className="flex h-20 w-20 shrink-0 items-center justify-center rounded-full border-2 text-[30px] leading-none shadow-[0_0_40px_rgba(59,130,246,0.35)]"
                style={{
                  background: `linear-gradient(135deg, ${palette.hex}, #020617)`,
                  borderColor: palette.ring,
                }}
                aria-hidden="true"
              >
                {draftEmoji ? (
                  <span>{draftEmoji}</span>
                ) : (
                  <span className="text-[22px] font-light tracking-[0.06em] text-white">
                    {initials}
                  </span>
                )}
              </div>

              <div className="min-w-0">
                <div className="mb-3 flex items-center gap-3">
                  <span className="h-px w-9 bg-[#60A5FA]/50" />
                  <span className="text-[7px] tracking-[0.4em] text-[#60A5FA]/85">
                    SIGNED IN
                  </span>
                </div>

                <h1 className="text-2xl font-extralight tracking-[0.1em] text-[#e6eeff] sm:text-3xl">
                  WELCOME, {displayName.toUpperCase()}
                  <span className="text-[#60A5FA]">.</span>
                </h1>

                <p className="mt-3 text-[9px] leading-5 tracking-[0.1em] text-[#93a4c8]">
                  {account.email ?? "Signed in"}
                  <span className="mx-2 text-[#60A5FA]/40">·</span>
                  {providerLabel(account.provider)} sign-in
                </p>
              </div>
            </section>

            {actionError && (
              <div className="mt-6 rounded-xl border border-[#f87171]/30 bg-[#f87171]/[0.08] px-4 py-3 text-[9px] tracking-[0.06em] text-[#fecaca]">
                {actionError}
              </div>
            )}

            {/* Welcome email */}
            <section className="mt-8 rounded-2xl border border-[#60A5FA]/20 bg-[#071226]/70 p-5 backdrop-blur-sm sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="text-[7px] tracking-[0.3em] text-[#60A5FA]/85">
                  WELCOME EMAIL
                </span>

                {sentDate ? (
                  <span className="flex items-center gap-2 rounded-full border border-[#60A5FA]/40 bg-[#60A5FA]/[0.10] px-3 py-1 text-[7px] tracking-[0.22em] text-[#bfdbfe]">
                    <span className="h-1 w-1 rounded-full bg-[#60A5FA] shadow-[0_0_8px_#60A5FA]" />
                    SENT {sentDate.toUpperCase()}
                  </span>
                ) : (
                  <span className="rounded-full border border-[#60A5FA]/20 px-3 py-1 text-[7px] tracking-[0.22em] text-[#93a4c8]">
                    PENDING
                  </span>
                )}
              </div>

              {sentDate ? (
                <p className="mt-4 text-[9px] leading-6 tracking-[0.05em] text-[#93a4c8]">
                  Your welcome email was delivered to{" "}
                  <span className="text-[#dbeafe]/90">{account.email}</span> on{" "}
                  {sentDate}. It includes your dashboard link and the terminal
                  connection steps.
                </p>
              ) : emailConfigured ? (
                <>
                  <p className="mt-4 text-[9px] leading-6 tracking-[0.05em] text-[#93a4c8]">
                    Send the AEVORA welcome email to{" "}
                    <span className="text-[#dbeafe]/90">{account.email}</span>.
                    It confirms your registration and includes the connection
                    steps.
                  </p>

                  <button
                    type="button"
                    onClick={handleSendWelcome}
                    disabled={busy === "email"}
                    className="mt-4 rounded-full border border-[#60A5FA]/35 bg-[#60A5FA]/[0.08] px-6 py-3 text-[8px] tracking-[0.24em] text-[#dbeafe] transition-all duration-300 hover:border-[#60A5FA]/70 hover:bg-[#60A5FA]/[0.16] hover:text-white disabled:opacity-40"
                  >
                    {busy === "email" ? "SENDING..." : "SEND WELCOME EMAIL"}
                  </button>
                </>
              ) : (
                <p className="mt-4 text-[9px] leading-6 tracking-[0.05em] text-[#93a4c8]">
                  Welcome email delivery is not configured yet. Add{" "}
                  <span className="font-mono text-[#93c5fd]">RESEND_API_KEY</span>{" "}
                  on the server and this card will send the confirmation email
                  automatically.
                </p>
              )}

              {emailNotice && (
                <p className="mt-3 text-[8px] leading-5 tracking-[0.08em] text-[#bfdbfe]">
                  {emailNotice}
                </p>
              )}
            </section>

            {/* Avatar */}
            <section className="mt-6 rounded-2xl border border-[#60A5FA]/20 bg-[#071226]/70 p-5 backdrop-blur-sm sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="text-[7px] tracking-[0.3em] text-[#60A5FA]/85">
                  YOUR AVATAR
                </span>

                <span className="text-[7px] tracking-[0.22em] text-[#93a4c8]/55">
                  {palette.label.toUpperCase()} ·{" "}
                  {draftEmoji ? "EMOJI" : "INITIALS"}
                </span>
              </div>

              <div className="mt-5 flex flex-wrap items-start gap-6">
                <div className="flex flex-col items-center gap-2">
                  <div
                    className="flex h-24 w-24 items-center justify-center rounded-full border-2 shadow-[0_0_46px_rgba(59,130,246,0.3)]"
                    style={{
                      background: `linear-gradient(135deg, ${palette.hex}, #020617)`,
                      borderColor: palette.ring,
                    }}
                    aria-hidden="true"
                  >
                    {draftEmoji ? (
                      <span className="text-[38px] leading-none">{draftEmoji}</span>
                    ) : (
                      <span className="text-[26px] font-light tracking-[0.06em] text-white">
                        {initials}
                      </span>
                    )}
                  </div>
                  <span className="text-[7px] tracking-[0.26em] text-[#93a4c8]/60">
                    PREVIEW
                  </span>
                </div>

                <div className="min-w-[220px] flex-1 space-y-5">
                  <div>
                    <span className="text-[7px] tracking-[0.28em] text-[#93c5fd]/80">
                      COLOR
                    </span>
                    <div className="mt-3 flex flex-wrap gap-2.5">
                      {AVATAR_COLORS.map((color) => {
                        const selected = draftColor === color.id;
                        return (
                          <button
                            key={color.id}
                            type="button"
                            onClick={() => {
                              setDraftColor(color.id);
                              setAvatarNotice("");
                            }}
                            aria-label={`${color.label} avatar color`}
                            aria-pressed={selected}
                            title={color.label}
                            className={`h-8 w-8 rounded-full border-2 transition-all duration-300 ${
                              selected
                                ? "scale-110 border-white shadow-[0_0_16px_rgba(96,165,250,0.6)]"
                                : "border-transparent opacity-75 hover:opacity-100"
                            }`}
                            style={{ backgroundColor: color.hex }}
                          />
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <span className="text-[7px] tracking-[0.28em] text-[#93c5fd]/80">
                      ICON
                    </span>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setDraftEmoji("");
                          setAvatarNotice("");
                        }}
                        aria-label="Use initials"
                        aria-pressed={draftEmoji === ""}
                        title="Initials"
                        className={`flex h-9 w-9 items-center justify-center rounded-xl border text-[9px] tracking-[0.04em] transition-all duration-300 ${
                          draftEmoji === ""
                            ? "border-[#60A5FA]/70 bg-[#60A5FA]/[0.16] text-white"
                            : "border-[#60A5FA]/15 bg-[#030816] text-[#93a4c8] hover:border-[#60A5FA]/40"
                        }`}
                      >
                        {initials}
                      </button>

                      {AVATAR_EMOJIS.map((emoji) => {
                        const selected = draftEmoji === emoji;
                        return (
                          <button
                            key={emoji}
                            type="button"
                            onClick={() => {
                              setDraftEmoji(emoji);
                              setAvatarNotice("");
                            }}
                            aria-label={`Avatar icon ${emoji}`}
                            aria-pressed={selected}
                            className={`flex h-9 w-9 items-center justify-center rounded-xl border text-base leading-none transition-all duration-300 ${
                              selected
                                ? "border-[#60A5FA]/70 bg-[#60A5FA]/[0.16]"
                                : "border-[#60A5FA]/15 bg-[#030816] hover:border-[#60A5FA]/40"
                            }`}
                          >
                            {emoji}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={handleSaveAvatar}
                      disabled={!avatarDirty || busy === "avatar"}
                      className="rounded-full bg-[#3B82F6] px-6 py-3 text-[8px] font-medium tracking-[0.22em] text-white shadow-[0_0_26px_rgba(59,130,246,0.3)] transition-all duration-300 hover:bg-[#60A5FA] disabled:opacity-40"
                    >
                      {busy === "avatar" ? "SAVING..." : "SAVE AVATAR"}
                    </button>

                    {avatarNotice && (
                      <span className="text-[8px] tracking-[0.14em] text-[#bfdbfe]">
                        {avatarNotice}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </section>

            {/* Main API key */}
            <section className="mt-6 rounded-2xl border border-[#60A5FA]/20 bg-[#071226]/70 p-5 backdrop-blur-sm sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="text-[7px] tracking-[0.3em] text-[#60A5FA]/85">
                  MAIN API KEY
                </span>

                <span className="text-[7px] tracking-[0.22em] text-[#93a4c8]/55">
                  {currentKey ? "1 / 1 ACTIVE" : "NO KEY YET"}
                </span>
              </div>

              {revealed ? (
                <div className="mt-5">
                  <KeyReveal
                    token={revealed.token}
                    keyName={revealed.key.name}
                    kindLabel="MAIN API KEY"
                    onDone={() => setRevealed(null)}
                    doneLabel="DONE"
                  />
                </div>
              ) : currentKey ? (
                <>
                  <div className="mt-5 rounded-2xl border border-[#60A5FA]/15 bg-[#030816]/70 p-4 sm:p-5">
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <span className="truncate text-[10px] tracking-[0.1em] text-[#e6eeff]">
                            {currentKey.name}
                          </span>
                          <span className="rounded-full border border-[#60A5FA]/45 bg-[#60A5FA]/[0.14] px-2.5 py-0.5 text-[6px] tracking-[0.26em] text-[#bfdbfe]">
                            MAIN
                          </span>
                        </div>

                        <div className="mt-2.5 font-mono text-[11px] text-[#93c5fd]">
                          {currentKey.prefix}…{currentKey.last4}
                        </div>

                        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[7px] tracking-[0.16em] text-[#93a4c8]/65">
                          {formatDate(currentKey.createdAt) && (
                            <span>
                              CREATED{" "}
                              {formatDate(currentKey.createdAt)?.toUpperCase()}
                            </span>
                          )}
                          <span>
                            {formatDate(currentKey.lastUsedAt)
                              ? `LAST USED ${formatDate(currentKey.lastUsedAt)?.toUpperCase()}`
                              : "NEVER USED"}
                          </span>
                        </div>
                      </div>

                      <div className="shrink-0">
                        {confirmRotate ? (
                          <button
                            type="button"
                            onClick={() => setConfirmRotate(false)}
                            disabled={busy === "rotate"}
                            className="rounded-full border border-[#60A5FA]/20 px-4 py-2 text-[7px] tracking-[0.22em] text-[#93a4c8] transition-all duration-300 hover:text-white disabled:opacity-40"
                          >
                            KEEP CURRENT KEY
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmRotate(true);
                              setActionError("");
                            }}
                            className="rounded-full border border-[#60A5FA]/25 px-4 py-2 text-[7px] tracking-[0.22em] text-[#dbeafe]/85 transition-all duration-300 hover:border-[#f59e0b]/50 hover:text-[#fde68a]"
                          >
                            ROTATE KEY
                          </button>
                        )}
                      </div>
                    </div>

                    {confirmRotate && (
                      <div className="mt-4 rounded-xl border border-[#f59e0b]/30 bg-[#f59e0b]/[0.07] p-4">
                        <p className="text-[8px] leading-5 tracking-[0.06em] text-[#fde68a]">
                          Rotating invalidates your current Main API key
                          immediately. Any terminal using the old key will stop
                          connecting until you run{" "}
                          <span className="font-mono">/account login</span> with
                          the new key.
                        </p>

                        <button
                          type="button"
                          onClick={handleRotate}
                          disabled={busy === "rotate"}
                          className="mt-3 rounded-full bg-[#3B82F6] px-5 py-2.5 text-[8px] font-medium tracking-[0.22em] text-white shadow-[0_0_24px_rgba(59,130,246,0.3)] transition-all duration-300 hover:bg-[#60A5FA] disabled:opacity-40"
                        >
                          {busy === "rotate"
                            ? "ROTATING..."
                            : "ROTATE & INVALIDATE OLD KEY"}
                        </button>
                      </div>
                    )}
                  </div>

                  <p className="mt-4 text-[8px] leading-5 tracking-[0.06em] text-[#93a4c8]/65">
                    Only the key prefix is kept readable on the server — the full
                    key is shown once. Rotate it here if it ever leaks.
                  </p>
                </>
              ) : (
                <>
                  <p className="mt-4 max-w-xl text-[9px] leading-6 tracking-[0.05em] text-[#93a4c8]">
                    One main key per account. Generate it once to connect the
                    AEVORA terminal, then rotate it anytime. The full key is
                    shown only once.
                  </p>

                  <button
                    type="button"
                    onClick={handleCreate}
                    disabled={busy === "create"}
                    className="mt-5 rounded-full bg-[#3B82F6] px-7 py-3.5 text-[9px] font-medium tracking-[0.24em] text-white shadow-[0_0_32px_rgba(59,130,246,0.38)] transition-all duration-300 hover:bg-[#60A5FA] disabled:opacity-40"
                  >
                    {busy === "create"
                      ? "GENERATING KEY..."
                      : "GENERATE MAIN API KEY"}
                  </button>
                </>
              )}
            </section>

            {/* Customization coming soon */}
            <section className="mt-6 rounded-2xl border border-dashed border-[#60A5FA]/30 bg-[#071226]/40 p-5 sm:p-6">
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-[7px] tracking-[0.3em] text-[#60A5FA]/85">
                  MORE AEVORA CUSTOMIZATION COMING SOON
                </span>
                <span className="rounded-full border border-[#60A5FA]/20 px-2.5 py-0.5 text-[6px] tracking-[0.24em] text-[#93a4c8]/70">
                  NEXT UP
                </span>
              </div>
              <p className="mt-3 text-[9px] leading-6 tracking-[0.05em] text-[#93a4c8]">
                Voice styles, themes, wake words and accents are on the way.
                Customize the AEVORA terminal with{" "}
                <span className="font-mono text-[#93c5fd]">/customize</span> and{" "}
                <span className="font-mono text-[#93c5fd]">
                  /voice female|male
                </span>{" "}
                today.
              </p>
            </section>

            <div className="mt-8 flex flex-wrap items-center justify-between gap-4 border-t border-[#60A5FA]/10 pt-6">
              <p className="text-[8px] leading-5 tracking-[0.06em] text-[#93a4c8]/55">
                Need more memory, deeper actions or priority intelligence?
              </p>

              <button
                type="button"
                onClick={onOpenPlans}
                className="rounded-full border border-[#60A5FA]/35 bg-[#60A5FA]/[0.08] px-6 py-3 text-[8px] tracking-[0.24em] text-[#dbeafe] transition-all duration-300 hover:border-[#60A5FA]/70 hover:bg-[#60A5FA]/[0.16] hover:text-white"
              >
                VIEW PLANS
              </button>
            </div>
          </main>
        ) : null}
      </div>
    </div>
  );
}
