"use client";

import { useState } from "react";
import {
  GoogleAuthProvider,
  GithubAuthProvider,
  signInWithPopup,
  fetchSignInMethodsForEmail,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
} from "firebase/auth";
import { auth } from "@/lib/firebase";
import { friendlyAuthError } from "@/lib/auth-errors";
import { requestWelcomeEmail } from "@/lib/client-api";

type AuthPanelProps = {
  onSuccess?: () => void;
};

type AuthErrorInfo = {
  code?: string;
  message?: string;
  customData?: { email?: string };
};

function authErrorInfo(error: unknown): AuthErrorInfo {
  return error && typeof error === "object"
    ? (error as AuthErrorInfo)
    : {};
}

export default function AuthPanel({ onSuccess }: AuthPanelProps) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");

  async function handleProvider(
    provider: GoogleAuthProvider | GithubAuthProvider
  ) {
    try {
      setLoading(true);
      setMessage("");

      const result = await signInWithPopup(auth, provider);

      if (!result.user || !auth.currentUser || auth.currentUser.uid !== result.user.uid) {
        setMessage("SIGN-IN DID NOT FINISH. PLEASE TRY AGAIN.");
        return;
      }

      void requestWelcomeEmail(provider.providerId);
      onSuccess?.();
    } catch (error: unknown) {
      const info = authErrorInfo(error);
      console.error("AEVORA: Social authentication failed", error);

      if (info.code === "auth/account-exists-with-different-credential") {
        const existingEmail = info.customData?.email;

        if (existingEmail) {
          try {
            const methods = await fetchSignInMethodsForEmail(auth, existingEmail);

            if (methods.length > 0) {
              setMessage(
                "This email is already registered with: " +
                  methods.join(", ") +
                  ". Please sign in using that method first."
              );
              return;
            }
          } catch {
            /* fall through to the friendly message */
          }
        }
      }

      setMessage(
        friendlyAuthError(error, "Sign-in could not be completed. Please try again.")
      );
    } finally {
      setLoading(false);
    }
  }

  async function handleEmail() {
    if (!email || !password) {
      setMessage("ENTER YOUR EMAIL AND PASSWORD");
      return;
    }

    try {
      setLoading(true);
      setMessage("");

      if (mode === "login") {
        await signInWithEmailAndPassword(auth, email, password);
      } else {
        await createUserWithEmailAndPassword(auth, email, password);
      }

      void requestWelcomeEmail("password");
      onSuccess?.();
    } catch (error: unknown) {
      console.error("AEVORA: Email authentication failed", error);

      setMessage(
        friendlyAuthError(error, "Email authentication failed. Please try again.")
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="relative w-full overflow-hidden text-[#e6eeff]">

      {/* Atmospheric blue layers */}
      <div className="pointer-events-none absolute -top-40 left-1/2 h-[420px] w-[420px] -translate-x-1/2 rounded-full bg-[#3B82F6]/[0.16] blur-[90px]" />

      <div className="pointer-events-none absolute -right-40 top-1/3 h-[260px] w-[260px] rounded-full bg-[#60A5FA]/[0.10] blur-[80px]" />

      <div className="pointer-events-none absolute -left-40 bottom-0 h-[300px] w-[300px] rounded-full bg-[#1D4ED8]/[0.18] blur-[100px]" />

      {/* Soft orbital ring */}
      <div className="pointer-events-none absolute left-1/2 top-[115px] h-[210px] w-[210px] -translate-x-1/2 rounded-full border border-[#60A5FA]/[0.18]" />

      <div className="pointer-events-none absolute left-1/2 top-[132px] h-[176px] w-[176px] -translate-x-1/2 rounded-full border border-[#60A5FA]/[0.10]" />

      {/* Header */}
      <div className="relative z-10 mb-8 text-center">

        <div className="mb-6 flex items-center justify-center gap-3">
          <span className="h-px w-10 bg-[#60A5FA]/25" />

          <span className="text-[8px] tracking-[0.45em] text-[#dbeafe]/60">
            AEVORA
          </span>

          <span className="h-px w-10 bg-[#60A5FA]/25" />
        </div>

        {/* Core */}
        <div className="relative mx-auto mb-7 flex h-14 w-14 items-center justify-center">

          <div className="absolute inset-0 rounded-full border border-[#60A5FA]/30" />

          <div className="absolute inset-[7px] rounded-full border border-[#60A5FA]/20" />

          <div className="absolute inset-[15px] rounded-full bg-[#60A5FA]/10 blur-sm" />

          <div className="relative h-[5px] w-[5px] rounded-full bg-[#60A5FA] shadow-[0_0_14px_#60A5FA]" />
        </div>

        <div className="mb-3 flex items-center justify-center gap-2 text-[9px] tracking-[0.32em] text-[#60A5FA]/70">
          <span className="relative flex h-[5px] w-[5px]">
            <span className="absolute inset-0 animate-ping rounded-full bg-[#60A5FA]/50" />
            <span className="relative h-[5px] w-[5px] rounded-full bg-[#60A5FA] shadow-[0_0_8px_#60A5FA]" />
          </span>

          <span>SECURE SIGN-IN</span>
        </div>

        <h2 className="text-[26px] font-extralight tracking-[0.12em] text-[#e6eeff]">
          {mode === "login"
            ? "WELCOME BACK"
            : "CREATE YOUR ACCOUNT"}
        </h2>

        <p className="mx-auto mt-3 max-w-[260px] text-[10px] leading-5 tracking-[0.05em] text-[#93a4c8]/80">
          {mode === "login"
            ? "Sign in to open your AEVORA dashboard."
            : "Create your account. It takes less than a minute."}
        </p>
      </div>

      {/* Social authentication */}
      <div className="relative z-10 space-y-2.5">

        <button
          onClick={() => handleProvider(new GoogleAuthProvider())}
          disabled={loading}
          className="group relative w-full overflow-hidden rounded-full border border-[#60A5FA]/25 bg-[#60A5FA]/[0.07] px-5 py-3.5 text-[9px] tracking-[0.18em] text-[#dbeafe] backdrop-blur-xl transition-all duration-500 hover:border-[#60A5FA]/60 hover:bg-[#60A5FA]/[0.14] hover:text-white disabled:opacity-30"
        >
          <span className="absolute inset-0 -translate-x-full bg-gradient-to-r from-transparent via-[#60A5FA]/[0.14] to-transparent transition-transform duration-700 group-hover:translate-x-full" />

          <span className="relative">CONTINUE WITH GOOGLE</span>
        </button>

        <button
          onClick={() => handleProvider(new GithubAuthProvider())}
          disabled={loading}
          className="group relative w-full overflow-hidden rounded-full border border-[#60A5FA]/25 bg-[#60A5FA]/[0.07] px-5 py-3.5 text-[9px] tracking-[0.18em] text-[#dbeafe] backdrop-blur-xl transition-all duration-500 hover:border-[#60A5FA]/60 hover:bg-[#60A5FA]/[0.14] hover:text-white disabled:opacity-30"
        >
          <span className="absolute inset-0 -translate-x-full bg-gradient-to-r from-transparent via-[#60A5FA]/[0.14] to-transparent transition-transform duration-700 group-hover:translate-x-full" />

          <span className="relative">CONTINUE WITH GITHUB</span>
        </button>
      </div>

      {/* Divider */}
      <div className="relative z-10 my-7 flex items-center gap-4">

        <div className="h-px flex-1 bg-[#60A5FA]/15" />

        <span className="text-[8px] tracking-[0.35em] text-[#93a4c8]/50">OR</span>

        <div className="h-px flex-1 bg-[#60A5FA]/15" />
      </div>

      {/* Email */}
      <div className="relative z-10 space-y-2.5">

        <input
          type="email"
          placeholder="EMAIL ADDRESS"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="w-full rounded-full border border-[#60A5FA]/15 bg-[#071226]/75 px-5 py-3.5 text-[9px] tracking-[0.12em] text-[#e6eeff] outline-none backdrop-blur-xl placeholder:text-[#93a4c8]/45 transition-all duration-300 focus:border-[#60A5FA]/60 focus:bg-[#0b1a33]/85"
        />

        <input
          type="password"
          placeholder="PASSWORD"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="w-full rounded-full border border-[#60A5FA]/15 bg-[#071226]/75 px-5 py-3.5 text-[9px] tracking-[0.12em] text-[#e6eeff] outline-none backdrop-blur-xl placeholder:text-[#93a4c8]/45 transition-all duration-300 focus:border-[#60A5FA]/60 focus:bg-[#0b1a33]/85"
        />

        <button
          onClick={handleEmail}
          disabled={loading}
          className="relative mt-1 w-full overflow-hidden rounded-full bg-[#3B82F6] py-3.5 text-[9px] font-medium tracking-[0.22em] text-white shadow-[0_0_30px_rgba(59,130,246,0.35)] transition-all duration-300 hover:bg-[#60A5FA] disabled:opacity-30"
        >
          {loading
            ? "CONNECTING..."
            : mode === "login"
              ? "SIGN IN"
              : "CREATE ACCOUNT"}
        </button>
      </div>

      {/* Switch mode */}
      <button
        onClick={() => {
          setMode(mode === "login" ? "signup" : "login");
          setMessage("");
        }}
        className="relative z-10 mt-6 w-full text-center text-[8px] tracking-[0.18em] text-[#93a4c8]/60 transition hover:text-[#dbeafe]"
      >
        {mode === "login"
          ? "NEW TO AEVORA  /  CREATE ACCOUNT"
          : "ALREADY HAVE AN ACCOUNT  /  SIGN IN"}
      </button>

      {/* Error / status */}
      {message && (
        <div className="relative z-10 mt-5 border border-[#60A5FA]/25 bg-[#60A5FA]/[0.07] px-4 py-3 text-center text-[8px] tracking-[0.08em] text-[#dbeafe]/80 backdrop-blur-xl">
          {message}
        </div>
      )}

      {/* Footer signal */}
      <div className="relative z-10 mt-8 flex items-center justify-center gap-2">

        <span className="h-px w-6 bg-[#60A5FA]/20" />

        <span className="h-[3px] w-[3px] rounded-full bg-[#60A5FA] shadow-[0_0_8px_#60A5FA]" />

        <span className="text-[7px] tracking-[0.35em] text-[#93a4c8]/50">
          VOICE · MEMORY · ACTION
        </span>

        <span className="h-[3px] w-[3px] rounded-full bg-[#60A5FA] shadow-[0_0_8px_#60A5FA]" />

        <span className="h-px w-6 bg-[#60A5FA]/20" />
      </div>
    </div>
  );
}
