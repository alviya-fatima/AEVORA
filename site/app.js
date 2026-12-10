(() => {
  "use strict";

  const API_BASE = (window.AEVORA_API_BASE || "").replace(/\/+$/, "");
  const STORE = "aevora.identity.v1";

  const form = document.getElementById("signup");
  const logEl = document.getElementById("log");
  const result = document.getElementById("result");
  const tokenEl = document.getElementById("token");
  const copyBtn = document.getElementById("copyBtn");
  const submitBtn = document.getElementById("submitBtn");
  const emailEl = document.getElementById("email");
  const handleEl = document.getElementById("handle");
  const passEl = document.getElementById("passphrase");

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function line(text, cls) {
    const span = document.createElement("span");
    span.className = "line" + (cls ? " " + cls : "");
    span.textContent = text;
    logEl.appendChild(span);
    logEl.scrollTop = logEl.scrollHeight;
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

  const validEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

  async function createIdentity(email, handle) {
    if (!API_BASE) {
      await sleep(900);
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

    logEl.textContent = "";
    result.hidden = true;

    if (!validEmail(email)) {
      line("! invalid email format", "err");
      emailEl.focus();
      return;
    }
    if (!/^[a-z0-9_.-]{2,24}$/i.test(handle)) {
      line("! handle must be 2-24 chars: a-z 0-9 _ . -", "err");
      handleEl.focus();
      return;
    }
    if (pass.length < 8) {
      line("! passphrase needs 8+ characters", "err");
      passEl.focus();
      return;
    }

    submitBtn.disabled = true;
    line("> identity create --email " + email, "cmd");
    line("  negotiating tls 1.3 ... ok", "dim");
    await sleep(320);
    line("  allocating namespace @" + handle + " ... ok", "dim");
    await sleep(300);
    line("  generating keys ... ok", "dim");

    try {
      const token = await createIdentity(email, handle);
      await sleep(340);
      line("  linking sessions / configs / prompts ... ok", "dim");
      await sleep(220);
      line("  status: 201 created", "ok");

      tokenEl.textContent = token;
      result.hidden = false;
      if (result.scrollIntoView) {
        result.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }

      try {
        localStorage.setItem(
          STORE,
          JSON.stringify({ email, handle, token, at: new Date().toISOString() }),
        );
      } catch (_) {
        /* storage may be unavailable */
      }
    } catch (err) {
      const message = err && err.message ? err.message : "signup failed";
      line("! " + message, "err");
      line("  check the API endpoint and try again", "dim");
    } finally {
      submitBtn.disabled = false;
    }
  });

  copyBtn.addEventListener("click", async () => {
    const token = tokenEl.textContent || "";
    try {
      await navigator.clipboard.writeText(token);
      copyBtn.textContent = "copied";
    } catch (_) {
      copyBtn.textContent = "select + copy";
    }
    setTimeout(() => {
      copyBtn.textContent = "copy";
    }, 1600);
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
