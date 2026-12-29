"use client";

import { useState } from "react";

type KeyRevealProps = {
  token: string;
  keyName?: string;
  kindLabel?: string;
  onDone?: () => void;
  doneLabel?: string;
};

export default function KeyReveal({
  token,
  keyName,
  kindLabel,
  onDone,
  doneLabel = "DONE",
}: KeyRevealProps) {
  const [copied, setCopied] = useState<"token" | "command" | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);

  const command = `/account login ${token}`;

  async function copy(text: string, which: "token" | "command") {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(which);
      setCopyFailed(false);
      window.setTimeout(() => setCopied(null), 2000);
    } catch {
      setCopyFailed(true);
    }
  }

  return (
    <div className="relative overflow-hidden rounded-[22px] border border-[#60A5FA]/40 bg-[#071226]/90 p-6 shadow-[0_20px_70px_rgba(37,99,235,0.22)] backdrop-blur-xl sm:p-7">

      <div className="pointer-events-none absolute -right-20 -top-24 h-56 w-56 rounded-full bg-[#3B82F6]/[0.18] blur-[70px]" />

      <div className="relative">
        <div className="flex flex-wrap items-center gap-3">
          <span className="flex items-center gap-2 rounded-full border border-[#60A5FA]/40 bg-[#60A5FA]/[0.12] px-3 py-1 text-[7px] tracking-[0.28em] text-[#bfdbfe]">
            <span className="h-1 w-1 rounded-full bg-[#60A5FA] shadow-[0_0_8px_#60A5FA]" />
            SHOWN ONCE
          </span>

          {kindLabel && (
            <span className="rounded-full border border-[#60A5FA]/25 px-3 py-1 text-[7px] tracking-[0.28em] text-[#93c5fd]">
              {kindLabel}
            </span>
          )}
        </div>

        <h3 className="mt-4 text-lg font-light tracking-[0.12em] text-[#e6eeff]">
          {keyName || "YOUR API KEY"}
        </h3>

        <p className="mt-2 text-[9px] leading-5 tracking-[0.06em] text-[#93a4c8]">
          Copy this key now. For your security it is not stored in readable form
          and will never be shown again.
        </p>

        <div className="mt-5">
          <span className="text-[7px] tracking-[0.3em] text-[#93c5fd]/80">
            API KEY
          </span>

          <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-stretch">
            <code className="flex-1 select-all break-all rounded-xl border border-[#60A5FA]/25 bg-[#030816] px-4 py-3.5 font-mono text-[11px] leading-5 text-[#bfdbfe]">
              {token}
            </code>

            <button
              type="button"
              onClick={() => copy(token, "token")}
              className="shrink-0 rounded-xl border border-[#60A5FA]/40 bg-[#60A5FA]/[0.10] px-5 py-3 text-[8px] tracking-[0.24em] text-[#dbeafe] transition-all duration-300 hover:border-[#60A5FA]/70 hover:bg-[#60A5FA]/[0.2] hover:text-white"
            >
              {copied === "token" ? "COPIED" : "COPY KEY"}
            </button>
          </div>
        </div>

        <div className="mt-5">
          <span className="text-[7px] tracking-[0.3em] text-[#93c5fd]/80">
            CONNECT FROM THE AEVORA TERMINAL
          </span>

          <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-stretch">
            <code className="flex-1 select-all break-all rounded-xl border border-[#60A5FA]/15 bg-[#030816] px-4 py-3.5 font-mono text-[11px] leading-5 text-[#93a4c8]">
              {command}
            </code>

            <button
              type="button"
              onClick={() => copy(command, "command")}
              className="shrink-0 rounded-xl border border-[#60A5FA]/25 bg-[#071226] px-5 py-3 text-[8px] tracking-[0.24em] text-[#dbeafe]/80 transition-all duration-300 hover:border-[#60A5FA]/60 hover:text-white"
            >
              {copied === "command" ? "COPIED" : "COPY COMMAND"}
            </button>
          </div>
        </div>

        {copyFailed && (
          <p className="mt-3 text-[8px] tracking-[0.08em] text-[#fca5a5]">
            Clipboard is unavailable here. Select the key above and copy it manually.
          </p>
        )}

        <p className="mt-5 text-[8px] leading-5 tracking-[0.06em] text-[#93a4c8]/70">
          Your key starts with <span className="font-mono text-[#93c5fd]">aev_live_</span>.
          Keep it somewhere safe — anyone with this key can connect as you.
        </p>

        {onDone && (
          <button
            type="button"
            onClick={onDone}
            className="mt-6 w-full rounded-full bg-[#3B82F6] py-3.5 text-[9px] font-medium tracking-[0.24em] text-white shadow-[0_0_30px_rgba(59,130,246,0.35)] transition-all duration-300 hover:bg-[#60A5FA]"
          >
            {doneLabel}
          </button>
        )}
      </div>
    </div>
  );
}
