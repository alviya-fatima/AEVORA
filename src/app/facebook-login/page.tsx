"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  FacebookAuthProvider,
  signInWithPopup,
} from "firebase/auth";
import { auth } from "@/lib/firebase";
import { friendlyAuthError } from "@/lib/auth-errors";
import { requestWelcomeEmail } from "@/lib/client-api";

export default function FacebookLoginPage() {
  const router = useRouter();
  const [error, setError] = useState("");

  useEffect(() => {
    const login = async () => {
      try {
        const provider = new FacebookAuthProvider();

        await signInWithPopup(auth, provider);

        void requestWelcomeEmail(provider.providerId);
        router.replace("/");
      } catch (err: unknown) {
        console.error("Facebook login error:", err);
        setError(
          friendlyAuthError(
            err,
            "Facebook sign-in could not be completed. Please try again."
          )
        );
      }
    };

    login();
  }, [router]);

  return (
    <main className="relative flex min-h-screen items-center justify-center overflow-hidden bg-[#030816] text-[#e6eeff]">
      <div className="pointer-events-none absolute inset-0">
        <div className="absolute left-1/2 top-1/2 h-[460px] w-[460px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#3B82F6]/[0.16] blur-[130px]" />
        <div className="absolute left-1/2 top-1/2 h-[320px] w-[320px] -translate-x-1/2 -translate-y-1/2 rounded-full border border-[#60A5FA]/[0.16]" />
      </div>

      <div className="relative z-10 px-6 text-center">
        <div className="mb-4 flex items-center justify-center gap-2.5 text-[9px] tracking-[0.4em] text-[#60A5FA]/80">
          <span className="h-1.5 w-1.5 rounded-full bg-[#60A5FA] shadow-[0_0_10px_#60A5FA]" />
          AEVORA
        </div>

        <h1 className="text-xl font-light tracking-[0.16em] text-[#e6eeff]">
          CONNECTING WITH FACEBOOK
        </h1>

        <p className="mt-3 text-xs tracking-[0.06em] text-[#93a4c8]">
          Signing you in to AEVORA...
        </p>

        {error && (
          <p className="mt-6 max-w-md text-xs leading-5 text-[#fca5a5]">
            {error}
          </p>
        )}
      </div>
    </main>
  );
}
