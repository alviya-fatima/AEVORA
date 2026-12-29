(() => {
  "use strict";

  const API_BASE = (window.AEVORA_API_BASE || "").replace(/\/+$/, "");
  const STORE = "aevora.identity.v1";

  const form = document.getElementById("signup");
  const statusEl = document.getElementById("status");
  const result = document.getElementById("result");
  const tokenEl = document.getElementById("token");
  const copyBtn = document.getElementById("copyBtn");
  const submitBtn = document.getElementById("submitBtn");
  const emailEl = document.getElementById("email");
  const handleEl = document.getElementById("handle");
  const passEl = document.getElementById("passphrase");

  if (!form || !statusEl || !result || !tokenEl || !copyBtn || !submitBtn || !emailEl || !handleEl || !passEl) {
    return;
  }

  function setStatus(text, tone) {
    statusEl.textContent = text;
    statusEl.className = "status-line" + (tone ? " " + tone : "");
  }

  function clearStatus() {
    statusEl.textContent = "";
    statusEl.className = "status-line";
  }

  function randomToken() {
    const bytes = new Uint8Array(24);
    if (window.crypto && window.crypto.getRandomValues) {
      window.crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i += 1) {
        bytes[i] = Math.floor(Math.random() * 256);
      }
    }
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    return "aev_live_" + hex;
  }

  const validEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

  async function createIdentity(email, handle) {
    if (!API_BASE) {
      await new Promise((resolve) => setTimeout(resolve, 450));
      return randomToken();
    }
    const res = await fetch(API_BASE + "/api/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, handle }),
    });
    if (!res.ok) {
      throw new Error("signup failed (HTTP " + res.status + ")");
    }
    const data = await res.json().catch(() => ({}));
    const token = data.token || data.access_token;
    if (!token) throw new Error("signup response missing a token");
    return token;
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();

    const email = emailEl.value.trim().toLowerCase();
    const handle = handleEl.value.trim().replace(/^@/, "");
    const pass = passEl.value;

    result.hidden = true;
    clearStatus();

    if (!validEmail(email)) {
      setStatus("Enter a valid email address.", "err");
      emailEl.focus();
      return;
    }
    if (!/^[a-z0-9_.-]{2,24}$/i.test(handle)) {
      setStatus("Handle: 2–24 characters, a–z 0–9 _ . -", "err");
      handleEl.focus();
      return;
    }
    if (pass.length < 8) {
      setStatus("Passphrase needs at least 8 characters.", "err");
      passEl.focus();
      return;
    }

    submitBtn.disabled = true;
    setStatus("Creating identity…");

    try {
      const token = await createIdentity(email, handle);
      tokenEl.textContent = token;
      result.hidden = false;
      setStatus("");
      try {
        localStorage.setItem(
          STORE,
          JSON.stringify({ email, handle, token, at: new Date().toISOString() }),
        );
      } catch (_) {
        /* storage may be unavailable */
      }
      if (result.scrollIntoView) {
        result.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    } catch (err) {
      const message = err && err.message ? err.message : "could not create identity";
      setStatus(message + ".", "err");
    } finally {
      submitBtn.disabled = false;
    }
  });

  copyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(tokenEl.textContent || "");
      copyBtn.textContent = "Copied";
    } catch (_) {
      copyBtn.textContent = "Select + copy";
    }
    setTimeout(() => {
      copyBtn.textContent = "Copy";
    }, 1500);
  });

  try {
    const saved = JSON.parse(localStorage.getItem(STORE) || "null");
    if (saved && saved.email) {
      emailEl.value = saved.email;
      if (saved.handle) handleEl.value = saved.handle;
    }
  } catch (_) {
    /* ignore corrupt storage */
  }
})();
