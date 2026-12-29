export type WelcomeEmailInput = {
  to: string;
  name?: string | null;
  provider?: string | null;
  siteUrl: string;
};

export type WelcomeEmailResult = {
  sent: boolean;
  reason?: string;
};

const DEFAULT_FROM = "AEVORA <onboarding@resend.dev>";
const DEFAULT_REPLY_TO = "aevoracomapany1@gmail.com";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeSiteUrl(siteUrl: string): string {
  try {
    const url = new URL(siteUrl);
    if (url.protocol === "https:" || url.protocol === "http:") return url.toString();
  } catch {
    /* fall through */
  }
  return "https://alviya-fatima.github.io/AEVORA/";
}

function providerLabel(provider?: string | null): string | null {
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
      return "email";
    case "phone":
      return "phone";
    default:
      return null;
  }
}

export function buildWelcomeEmail(input: WelcomeEmailInput, from: string): {
  subject: string;
  html: string;
  text: string;
} {
  const site = safeSiteUrl(input.siteUrl);
  const siteDisplay = site.replace(/^https?:\/\//, "").replace(/\/$/, "");
  const name = typeof input.name === "string" ? input.name.trim().slice(0, 60) : "";
  const greeting = name ? `Welcome to AEVORA, ${name}.` : "Welcome to AEVORA.";
  const via = providerLabel(input.provider);
  const viaLine = via ? ` (via ${via})` : "";
  const subject = "You have successfully registered for AEVORA";
  const year = new Date().getFullYear();

  const text = [
    greeting,
    "",
    "You have successfully registered for AEVORA.",
    "",
    `Account: ${input.to}${viaLine}`,
    `Dashboard: ${site}`,
    "",
    "Your dashboard opens automatically after you sign in. Three quick steps:",
    "",
    `1. Open your AEVORA dashboard: ${site}`,
    "2. Create your Main API key — one key per account, shown only once.",
    "   You can rotate it anytime; the old key stops working immediately.",
    "3. Connect the AEVORA terminal with: /account login <your-key>",
    "",
    "Keys are stored only as hashes on our side, so keep yours somewhere safe.",
    "",
    "More AEVORA customization is coming soon — voice styles, themes, wake words and accents.",
    "",
    "Questions or ideas? Reply to this email or write to " + DEFAULT_REPLY_TO + ".",
    "",
    "— AEVORA LLC",
    "Voice · Memory · Action",
    "",
    `You are receiving this email because an AEVORA account was created with ${input.to}.`,
    `© ${year} AEVORA LLC`,
  ].join("\n");

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(subject)}</title>
  </head>
  <body style="margin:0;padding:0;background-color:#030816;color:#e6eeff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;">You have successfully registered for AEVORA — open your dashboard, create your Main API key and connect the terminal.</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#030816;background-image:radial-gradient(circle at 50% 0%,rgba(59,130,246,0.28),transparent 55%);padding:32px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background-color:#071226;border:1px solid rgba(96,165,250,0.28);border-radius:20px;overflow:hidden;">
            <tr>
              <td style="padding:28px 32px 8px 32px;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td style="font-size:12px;letter-spacing:6px;color:#60A5FA;font-weight:600;">AEVORA</td>
                    <td align="right" style="font-size:10px;letter-spacing:2px;color:#93a4c8;">SYSTEM ONLINE</td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td style="padding:18px 32px 0 32px;">
                <h1 style="margin:0;font-size:24px;line-height:1.35;font-weight:300;letter-spacing:1px;color:#e6eeff;">You have successfully registered for AEVORA</h1>
                <p style="margin:14px 0 0 0;font-size:14px;line-height:1.7;color:#93a4c8;">
                  ${escapeHtml(greeting)} Your account <span style="color:#dbeafe;">${escapeHtml(input.to)}</span>${escapeHtml(viaLine)} is ready. Your dashboard opens automatically after you sign in.
                </p>
              </td>
            </tr>
            <tr>
              <td style="padding:22px 32px 0 32px;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#0b1a33;border:1px solid rgba(96,165,250,0.22);border-radius:14px;">
                  <tr>
                    <td style="padding:18px 20px;">
                      <p style="margin:0 0 10px 0;font-size:12px;letter-spacing:2px;color:#60A5FA;">01 · OPEN YOUR DASHBOARD</p>
                      <p style="margin:0 0 16px 0;font-size:13px;line-height:1.7;color:#dbeafe;">
                        Sign in at <a href="${escapeHtml(site)}" style="color:#60A5FA;text-decoration:underline;">${escapeHtml(siteDisplay)}</a> — your AEVORA dashboard opens automatically.
                      </p>
                      <p style="margin:0 0 10px 0;font-size:12px;letter-spacing:2px;color:#60A5FA;">02 · CREATE YOUR MAIN API KEY</p>
                      <p style="margin:0 0 16px 0;font-size:13px;line-height:1.7;color:#dbeafe;">
                        Your Main API key starts with <span style="font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:#93c5fd;">aev_live_</span> and is shown only once. You can rotate it anytime — the old key stops working immediately.
                      </p>
                      <p style="margin:0 0 10px 0;font-size:12px;letter-spacing:2px;color:#60A5FA;">03 · CONNECT THE TERMINAL</p>
                      <p style="margin:0 0 8px 0;font-size:13px;line-height:1.7;color:#dbeafe;">
                        In the AEVORA terminal, run:
                      </p>
                      <p style="margin:0;padding:12px 14px;background-color:#030816;border:1px solid rgba(96,165,250,0.28);border-radius:10px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:13px;color:#bfdbfe;">
                        /account login &lt;your-key&gt;
                      </p>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td style="padding:20px 32px 0 32px;">
                <p style="margin:0;font-size:12px;line-height:1.7;color:#93a4c8;">
                  Keys are stored only as hashes on our side, so keep yours somewhere safe.
                  More AEVORA customization is coming soon — voice styles, themes, wake words and accents.
                </p>
              </td>
            </tr>
            <tr>
              <td style="padding:22px 32px 0 32px;">
                <a href="${escapeHtml(site)}" style="display:inline-block;background-color:#3B82F6;color:#ffffff;text-decoration:none;font-size:12px;letter-spacing:2px;font-weight:600;padding:14px 26px;border-radius:999px;">OPEN DASHBOARD</a>
              </td>
            </tr>
            <tr>
              <td style="padding:26px 32px 28px 32px;">
                <p style="margin:0;font-size:12px;line-height:1.7;color:#dbeafe;">
                  Questions or ideas? Reply to this email or write to
                  <a href="mailto:${DEFAULT_REPLY_TO}" style="color:#60A5FA;text-decoration:underline;">${DEFAULT_REPLY_TO}</a>.
                </p>
                <p style="margin:16px 0 0 0;font-size:12px;letter-spacing:2px;color:#60A5FA;">AEVORA LLC</p>
                <p style="margin:4px 0 0 0;font-size:11px;letter-spacing:2px;color:#93a4c8;">VOICE · MEMORY · ACTION</p>
              </td>
            </tr>
          </table>
          <p style="margin:18px 0 0 0;max-width:560px;font-size:10px;line-height:1.7;color:#5b6b8c;text-align:center;">
            You are receiving this email because an AEVORA account was created with ${escapeHtml(input.to)}.<br />
            © ${year} AEVORA LLC · ${escapeHtml(from.replace(/<[^>]*>/g, "").trim())}
          </p>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return { subject, html, text };
}

export async function sendWelcomeEmail(
  input: WelcomeEmailInput
): Promise<WelcomeEmailResult> {
  const apiKey = process.env.RESEND_API_KEY;

  if (!apiKey) {
    return { sent: false, reason: "email_not_configured" };
  }

  const from = process.env.AEVORA_EMAIL_FROM || DEFAULT_FROM;
  const replyTo = process.env.AEVORA_EMAIL_REPLY_TO || DEFAULT_REPLY_TO;
  const { subject, html, text } = buildWelcomeEmail(input, from);

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [input.to],
        reply_to: replyTo,
        subject,
        html,
        text,
      }),
      cache: "no-store",
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      console.error(
        "[aevora] Resend rejected welcome email:",
        res.status,
        detail.slice(0, 400)
      );
      return { sent: false, reason: `email_provider_${res.status}` };
    }

    return { sent: true };
  } catch (error) {
    console.error("[aevora] Welcome email request failed:", error);
    return { sent: false, reason: "email_error" };
  }
}
