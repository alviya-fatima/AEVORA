"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  GoogleAuthProvider,
  GithubAuthProvider,
  OAuthProvider,
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  RecaptchaVerifier,
  signInWithPhoneNumber,
  type ConfirmationResult,
} from "firebase/auth";
import { auth } from "@/lib/firebase";
import { friendlyAuthError } from "@/lib/auth-errors";
import { requestWelcomeEmail } from "@/lib/client-api";

declare global {
  interface Window {
    recaptchaVerifier?: RecaptchaVerifier;
  }
}

const inputClass =
  "w-full rounded-xl border border-[#60A5FA]/15 bg-[#071226]/75 px-4 py-3.5 text-sm text-[#e6eeff] outline-none transition placeholder:text-[#93a4c8]/45 focus:border-[#60A5FA]/60 focus:bg-[#0b1a33]/85";

function errorMessage(error: unknown, fallback: string): string {
  return friendlyAuthError(error, fallback);
}

export default function LoginPage() {
  const router = useRouter();

  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [phone, setPhone] = useState("");
  const [verificationCode, setVerificationCode] = useState("");
  const [confirmationResult, setConfirmationResult] =
    useState<ConfirmationResult | null>(null);

  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");

  async function handleGoogle() {
    try {
      setLoading(true);
      setMessage("");

      const provider = new GoogleAuthProvider();
      await signInWithPopup(auth, provider);

      void requestWelcomeEmail(provider.providerId);
      router.push("/");
    } catch (error: unknown) {
      setMessage(errorMessage(error, "Google sign-in failed."));
    } finally {
      setLoading(false);
    }
  }

  async function handleGitHub() {
    try {
      setLoading(true);
      setMessage("");

      const provider = new GithubAuthProvider();
      await signInWithPopup(auth, provider);

      void requestWelcomeEmail(provider.providerId);
      router.push("/");
    } catch (error: unknown) {
      setMessage(errorMessage(error, "GitHub sign-in failed."));
    } finally {
      setLoading(false);
    }
  }

  async function handleApple() {
    try {
      setLoading(true);
      setMessage("");

      const provider = new OAuthProvider("apple.com");
      await signInWithPopup(auth, provider);

      void requestWelcomeEmail(provider.providerId);
      router.push("/");
    } catch (error: unknown) {
      setMessage(errorMessage(error, "Apple sign-in failed."));
    } finally {
      setLoading(false);
    }
  }

  async function handleEmail() {
    try {
      setLoading(true);
      setMessage("");

      if (mode === "login") {
        await signInWithEmailAndPassword(auth, email, password);
      } else {
        await createUserWithEmailAndPassword(auth, email, password);
      }

      void requestWelcomeEmail("password");
      router.push("/");
    } catch (error: unknown) {
      setMessage(errorMessage(error, "Email authentication failed."));
    } finally {
      setLoading(false);
    }
  }

  async function sendPhoneCode() {
    try {
      setLoading(true);
      setMessage("");

      if (!phone.startsWith("+")) {
        setMessage(
          "Enter your phone number with the country code, for example +91XXXXXXXXXX."
        );
        return;
      }

      if (!window.recaptchaVerifier) {
        window.recaptchaVerifier = new RecaptchaVerifier(
          auth,
          "recaptcha-container",
          {
            size: "invisible",
          }
        );
      }

      const result = await signInWithPhoneNumber(
        auth,
        phone,
        window.recaptchaVerifier
      );

      setConfirmationResult(result);
      setMessage("Verification code sent.");
    } catch (error: unknown) {
      setMessage(errorMessage(error, "Could not send verification code."));
    } finally {
      setLoading(false);
    }
  }

  async function verifyPhoneCode() {
    try {
      setLoading(true);
      setMessage("");

      if (!confirmationResult) {
        setMessage("Send a verification code first.");
        return;
      }

      await confirmationResult.confirm(verificationCode);

      void requestWelcomeEmail("phone");
      router.push("/");
    } catch (error: unknown) {
      setMessage(errorMessage(error, "Invalid verification code."));
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="relative flex min-h-screen items-center justify-center overflow-hidden bg-[#030816] px-6 py-12 text-[#e6eeff]">
      {/* Atmosphere */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute left-1/2 top-[-10%] h-[520px] w-[520px] -translate-x-1/2 rounded-full bg-[#3B82F6]/[0.16] blur-[140px]" />
        <div className="absolute bottom-[-15%] right-[-10%] h-[380px] w-[380px] rounded-full bg-[#1D4ED8]/[0.18] blur-[130px]" />
        <div
          className="absolute inset-0 opacity-[0.10]"
          style={{
            backgroundImage:
              "linear-gradient(rgba(96,165,250,0.14) 1px, transparent 1px), linear-gradient(90deg, rgba(96,165,250,0.14) 1px, transparent 1px)",
            backgroundSize: "80px 80px",
          }}
        />
      </div>

      <div className="relative z-10 w-full max-w-md">
        <div className="rounded-[24px] border border-[#60A5FA]/25 bg-[#071226]/80 p-8 shadow-[0_20px_90px_rgba(2,6,23,0.7),0_0_70px_rgba(59,130,246,0.16)] backdrop-blur-xl sm:p-9">

          <div className="mb-9 text-center">
            <div className="flex items-center justify-center gap-3">
              <span className="h-2 w-2 rounded-full bg-[#60A5FA] shadow-[0_0_12px_#60A5FA]" />
              <span className="text-2xl font-semibold tracking-[0.34em] text-[#e6eeff]">
                AEVORA
              </span>
            </div>

            <p className="mt-4 text-[10px] leading-5 tracking-[0.06em] text-[#93a4c8]">
              Your personal AI assistant — voice, memory, action.
            </p>
          </div>

          <div className="space-y-3">

            <button
              onClick={handleGoogle}
              disabled={loading}
              className="w-full rounded-xl bg-[#3B82F6] py-3.5 text-sm font-medium tracking-wide text-white shadow-[0_0_28px_rgba(59,130,246,0.3)] transition hover:bg-[#60A5FA] disabled:opacity-50"
            >
              Continue with Google
            </button>

            <button
              onClick={handleGitHub}
              disabled={loading}
              className="w-full rounded-xl border border-[#60A5FA]/25 bg-[#60A5FA]/[0.06] py-3.5 text-sm font-medium tracking-wide text-[#dbeafe] transition hover:border-[#60A5FA]/50 hover:bg-[#60A5FA]/[0.14] disabled:opacity-50"
            >
              Continue with GitHub
            </button>

            <button
              onClick={handleApple}
              disabled={loading}
              className="w-full rounded-xl border border-[#60A5FA]/25 bg-[#60A5FA]/[0.06] py-3.5 text-sm font-medium tracking-wide text-[#dbeafe] transition hover:border-[#60A5FA]/50 hover:bg-[#60A5FA]/[0.14] disabled:opacity-50"
            >
              Continue with Apple
            </button>

          </div>

          <div className="my-7 flex items-center gap-4">
            <div className="h-px flex-1 bg-[#60A5FA]/15" />
            <span className="text-[9px] tracking-[0.25em] text-[#93a4c8]/60">OR</span>
            <div className="h-px flex-1 bg-[#60A5FA]/15" />
          </div>

          <div className="space-y-3">

            <input
              type="email"
              placeholder="Email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className={inputClass}
            />

            <input
              type="password"
              placeholder="Password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={inputClass}
            />

            <button
              onClick={handleEmail}
              disabled={loading}
              className="w-full rounded-xl bg-[#3B82F6] py-3.5 text-sm font-medium tracking-wide text-white shadow-[0_0_28px_rgba(59,130,246,0.3)] transition hover:bg-[#60A5FA] disabled:opacity-50"
            >
              {mode === "login" ? "Sign In" : "Create Account"}
            </button>

          </div>

          <button
            onClick={() =>
              setMode(mode === "login" ? "signup" : "login")
            }
            className="mt-4 w-full text-center text-xs text-[#93a4c8]/70 transition hover:text-[#dbeafe]"
          >
            {mode === "login"
              ? "Don't have an account? Create one"
              : "Already have an account? Sign in"}
          </button>

          <div className="my-7 flex items-center gap-4">
            <div className="h-px flex-1 bg-[#60A5FA]/15" />
            <span className="text-[9px] tracking-[0.25em] text-[#93a4c8]/60">PHONE</span>
            <div className="h-px flex-1 bg-[#60A5FA]/15" />
          </div>

          <div className="space-y-3">

            <input
              type="tel"
              placeholder="+91XXXXXXXXXX"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className={inputClass}
            />

            {!confirmationResult ? (
              <button
                onClick={sendPhoneCode}
                disabled={loading}
                className="w-full rounded-xl border border-[#60A5FA]/25 bg-[#60A5FA]/[0.06] py-3.5 text-sm font-medium tracking-wide text-[#dbeafe] transition hover:border-[#60A5FA]/50 hover:bg-[#60A5FA]/[0.14] disabled:opacity-50"
              >
                Send verification code
              </button>
            ) : (
              <>
                <input
                  type="text"
                  placeholder="Verification code"
                  value={verificationCode}
                  onChange={(e) =>
                    setVerificationCode(e.target.value)
                  }
                  className={inputClass}
                />

                <button
                  onClick={verifyPhoneCode}
                  disabled={loading}
                  className="w-full rounded-xl bg-[#3B82F6] py-3.5 text-sm font-medium tracking-wide text-white shadow-[0_0_28px_rgba(59,130,246,0.3)] transition hover:bg-[#60A5FA] disabled:opacity-50"
                >
                  Verify phone
                </button>
              </>
            )}

          </div>

          <div id="recaptcha-container" />

          {message && (
            <div className="mt-5 rounded-xl border border-[#60A5FA]/25 bg-[#60A5FA]/[0.07] p-4 text-xs leading-5 text-[#dbeafe]/85">
              {message}
            </div>
          )}

          <div className="mt-7 text-center">
            <Link
              href="/"
              className="text-[10px] tracking-[0.2em] text-[#93a4c8]/60 transition hover:text-[#dbeafe]"
            >
              ← BACK TO AEVORA
            </Link>
          </div>

        </div>
      </div>
    </main>
  );
}
