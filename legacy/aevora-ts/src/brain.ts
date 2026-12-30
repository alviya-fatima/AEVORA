import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

export interface BrainStep {
  reply: string;
  command: string | null;
  final: boolean;
}

export interface BrainHistoryStep {
  command: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  blocked?: boolean;
}

export interface BrainConversationTurn {
  role: "user" | "assistant";
  text: string;
}

export interface BrainContext {
  cwd: string;
  localTime: string;
  history: BrainHistoryStep[];
  isWindows: boolean;
  /** Prior user/assistant turns from the current chat (oldest first). */
  conversation?: BrainConversationTurn[];
}

export interface Brain {
  /** Short id, e.g. "grok", "codex", "api". */
  name: string;
  /** Human readable label, e.g. "Grok CLI". */
  label: string;
  decide(prompt: string): Promise<BrainStep>;
}

const HISTORY_OUTPUT_LIMIT = 1000;
const MAX_HISTORY_SHOWN = 5;
const MAX_CONVERSATION_SHOWN = 8;
const CONVERSATION_TEXT_LIMIT = 600;

function truncate(text: string, limit: number): string {
  const t = text.trim();
  if (t.length <= limit) return t;
  return t.slice(0, limit) + "\n…(truncated)";
}

export function buildBrainPrompt(userText: string, ctx: BrainContext): string {
  const lines: string[] = [];
  lines.push(
    "You are the brain of AEVORA, a voice-first JARVIS-style assistant running in a terminal on the user's computer.",
  );
  lines.push(
    "You cannot talk to the user directly; the harness speaks your `reply` aloud and shows it on screen. Your `command` is executed by the harness and its output is given back to you.",
  );
  lines.push("");
  lines.push("Respond with ONLY a single JSON object, no markdown fences, no commentary:");
  lines.push('{"reply": "<what to say to the user>", "command": "<shell command or null>", "final": true|false}');
  lines.push("");
  lines.push("Rules:");
  lines.push("- No command needed (answer, chat, clarification): set \"command\": null and \"final\": true.");
  lines.push("- Need to inspect the machine or perform an action: set \"command\" to ONE shell command and \"final\": false (unless the reply alone completes the request).");
  lines.push("- After each command you receive its exit code, stdout and stderr in \"Command history\". Keep calling commands until you can answer, then set \"final\": true.");
  lines.push("- Prefer a single PowerShell command; you can chain with `;` or pipelines. Do not use `cd` (use full paths); avoid interactive programs (no notepad, vim, Read-Host, pause, more).");
  lines.push("- `reply` is spoken aloud: keep it short (1-3 sentences), plain text only, no markdown, no bullet lists, no emoji, no code blocks unless the user asked for code.");
  lines.push("- When you request a command, `reply` is an optional short status line (can be empty). When `final` is true, `reply` is the complete answer for the user.");
  lines.push("- If a command is blocked or fails, read the error, adapt, and try another way (at most 6 steps total).");
  lines.push("- Never invent facts about the machine; run a command to check.");
  lines.push("- If the user asks to delete/overwrite something important, still provide the command: the harness asks the user to confirm dangerous commands before running.");
  lines.push("");
  lines.push("Environment:");
  lines.push(`- OS: ${ctx.isWindows ? "Windows" : process.platform}`);
  lines.push(`- Shell used for commands: ${ctx.isWindows ? "Windows PowerShell 5.1" : "/bin/sh"}`);
  lines.push(`- Working directory: ${ctx.cwd}`);
  lines.push(`- Local time: ${ctx.localTime}`);
  lines.push(`- Patience: keep total commands to 6 or fewer.`);
  if (ctx.history.length > 0) {
    lines.push("");
    lines.push("Command history:");
    for (const step of ctx.history.slice(-MAX_HISTORY_SHOWN)) {
      lines.push(`$ ${step.command}`);
      if (step.blocked) {
        lines.push(`(blocked: ${step.stderr})`);
        continue;
      }
      if (step.timedOut) lines.push("(timed out)");
      lines.push(`exit: ${step.exitCode === null ? "unknown" : step.exitCode}`);
      if (step.stdout.trim()) lines.push(`stdout:\n${truncate(step.stdout, HISTORY_OUTPUT_LIMIT)}`);
      if (step.stderr.trim()) lines.push(`stderr:\n${truncate(step.stderr, HISTORY_OUTPUT_LIMIT)}`);
    }
  }
  const conversation = ctx.conversation ?? [];
  if (conversation.length > 0) {
    lines.push("");
    lines.push("Earlier in this conversation (oldest first; use it to resolve follow-ups like \"it\", \"that\", \"again\"):");
    for (const turn of conversation.slice(-MAX_CONVERSATION_SHOWN)) {
      const speaker = turn.role === "user" ? "User" : "Assistant";
      const text = turn.text.replace(/\s+/g, " ").trim();
      if (text) lines.push(`${speaker}: ${truncate(text, CONVERSATION_TEXT_LIMIT)}`);
    }
  }
  lines.push("");
  lines.push("User said:");
  lines.push(userText.trim());
  lines.push("");
  lines.push("Now respond with the JSON object only.");
  return lines.join("\n");
}

function coerceString(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function coerceCommand(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) {
    const parts = value.map((v) => coerceString(v).trim()).filter(Boolean);
    return parts.length > 0 ? parts.join(" ") : null;
  }
  const cmd = coerceString(value).trim();
  if (!cmd) return null;
  if (/^(?:null|none|n\/a|nil|nothing)$/i.test(cmd)) return null;
  return cmd;
}

function coerceFinal(value: unknown, command: string | null): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const v = value.trim().toLowerCase();
    if (v === "true" || v === "yes" || v === "1") return true;
    if (v === "false" || v === "no" || v === "0") return false;
  }
  return command === null;
}

function stepFromObject(obj: Record<string, unknown>): BrainStep {
  const reply = coerceString(obj.reply ?? obj.say ?? obj.message ?? obj.text ?? obj.answer ?? obj.response ?? "").trim();
  const command = coerceCommand(
    obj.command ?? obj.cmd ?? obj.shell ?? obj.run ?? obj.script ?? obj.execute ?? obj.action ?? null,
  );
  const final = coerceFinal(obj.final ?? obj.done ?? obj.complete ?? obj.finished, command);
  return { reply, command, final };
}

function tryJsonObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  const slice = text.slice(start, end + 1);
  const attempts = [slice, slice.replace(/,\s*([}\]])/g, "$1")];
  for (const attempt of attempts) {
    try {
      const parsed: unknown = JSON.parse(attempt);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      /* try next */
    }
  }
  return null;
}

/**
 * Parse a brain model response into a BrainStep. Handles plain JSON, JSON in
 * code fences, JSON surrounded by chatter, and a raw fenced code-block reply.
 */
export function parseBrainStep(raw: string): BrainStep | null {
  const text = raw.trim();
  if (!text) return null;

  const direct = tryJsonObject(text);
  if (direct) {
    const step = stepFromObject(direct);
    if (step.reply || step.command) return step;
  }

  // Fallback: a fenced code block containing a command, with prose around it.
  const fence = text.match(/```(?:powershell|ps1|ps|sh|bash|shell|console|cmd)?\s*\n([\s\S]*?)```/i);
  if (fence) {
    const command = fence[1]!.trim();
    const prose = text.replace(fence[0], "").trim();
    if (command) {
      return { reply: prose, command, final: false };
    }
  }

  // Fallback: the whole response is the spoken reply.
  return { reply: text, command: null, final: true };
}

/* ------------------------------------------------------------------ */
/* Process helper                                                      */
/* ------------------------------------------------------------------ */

export interface CapturedResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  error?: string;
}

const CAPTURE_LIMIT = 64 * 1024;

export function runCaptured(
  file: string,
  args: string[],
  opts: { input?: string; timeoutMs?: number; cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<CapturedResult> {
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const useShell = process.platform === "win32" && /\.(?:cmd|bat)$/i.test(file);
  return new Promise<CapturedResult>((resolveResult) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    let child: ReturnType<typeof spawn>;
    let timer: NodeJS.Timeout | undefined;

    const finish = (exitCode: number | null, error?: string): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolveResult({ exitCode, stdout, stderr, timedOut, error });
    };

    try {
      child = spawn(file, args, {
        cwd: opts.cwd,
        env: opts.env ?? process.env,
        windowsHide: true,
        shell: useShell,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (err) {
      resolveResult({
        exitCode: null,
        stdout: "",
        stderr: "",
        timedOut: false,
        error: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      const forced = setTimeout(() => finish(null), 3000);
      forced.unref?.();
    }, timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < CAPTURE_LIMIT) stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < CAPTURE_LIMIT) stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => finish(null, err.message));
    child.on("close", (code) => finish(code));

    if (child.stdin) {
      child.stdin.on("error", () => {
        /* ignore EPIPE */
      });
      if (opts.input !== undefined) child.stdin.write(opts.input);
      child.stdin.end();
    }
  });
}

function findOnPath(name: string, env: NodeJS.ProcessEnv): string | null {
  const pathVar = env.PATH ?? env.Path ?? "";
  const exts = (env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean);
  const hasExt = exts.some((ext) => name.toLowerCase().endsWith(ext.toLowerCase()));
  const sep = process.platform === "win32" ? ";" : ":";
  for (const dir of pathVar.split(sep)) {
    if (!dir) continue;
    if (hasExt) {
      if (existsSync(join(dir, name))) return join(dir, name);
    } else {
      for (const ext of exts) {
        const candidate = join(dir, name + ext);
        if (existsSync(candidate)) return candidate;
      }
      const bare = join(dir, name);
      if (existsSync(bare)) return bare;
    }
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Brains                                                              */
/* ------------------------------------------------------------------ */

function resultError(name: string, res: CapturedResult): string {
  if (res.error) return `${name}: ${res.error}`;
  if (res.timedOut) return `${name} timed out`;
  const detail = res.stderr.trim() || res.stdout.trim();
  const brief = detail.split(/\r?\n/).filter((l) => l.trim()).slice(-3).join(" ").slice(0, 240);
  return brief ? `${name}: ${brief}` : `${name} exited with code ${res.exitCode ?? "unknown"}`;
}

export class GrokBrain implements Brain {
  readonly name = "grok";
  readonly label = "Grok CLI";

  constructor(private readonly exe: string) {}

  async decide(prompt: string): Promise<BrainStep> {
    const res = await runCaptured(this.exe, ["-p", prompt], { timeoutMs: 180_000 });
    if (res.error || res.timedOut) throw new Error(resultError("grok", res));
    const step = parseBrainStep(res.stdout);
    if (step) return step;
    throw new Error(resultError("grok", res));
  }
}

export class CodexBrain implements Brain {
  readonly name = "codex";
  readonly label = "Codex CLI";

  constructor(private readonly exe: string) {}

  async decide(prompt: string): Promise<BrainStep> {
    const res = await runCaptured(
      this.exe,
      ["exec", "-", "--skip-git-repo-check", "--sandbox", "read-only"],
      { input: prompt, timeoutMs: 180_000, cwd: tmpdir() },
    );
    if (res.error || res.timedOut) throw new Error(resultError("codex", res));
    const step = parseBrainStep(res.stdout);
    if (step) return step;
    throw new Error(resultError("codex", res));
  }
}

export interface ApiBrainConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

function chatEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (/\/chat\/completions$/i.test(trimmed)) return trimmed;
  return trimmed + "/chat/completions";
}

export class ApiBrain implements Brain {
  readonly name = "api";
  readonly label: string;

  constructor(private readonly config: ApiBrainConfig) {
    this.label = `API (${config.model})`;
  }

  async decide(prompt: string): Promise<BrainStep> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 90_000);
    try {
      const res = await fetch(chatEndpoint(this.config.baseUrl), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.config.apiKey}`,
        },
        body: JSON.stringify({
          model: this.config.model,
          temperature: 0.2,
          messages: [{ role: "user", content: prompt }],
        }),
        signal: controller.signal,
      });
      const body = await res.text();
      if (!res.ok) throw new Error(`API ${res.status}: ${body.slice(0, 200)}`);
      const data = JSON.parse(body) as {
        choices?: { message?: { content?: string } }[];
      };
      const content = data.choices?.[0]?.message?.content ?? "";
      const step = parseBrainStep(content);
      if (step && (step.reply || step.command)) return step;
      throw new Error("API returned an empty response");
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") throw new Error("API request timed out");
      throw err instanceof Error ? err : new Error(String(err));
    } finally {
      clearTimeout(timer);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Resolution                                                          */
/* ------------------------------------------------------------------ */

const API_PROVIDERS: { key: string; baseUrl: string; model: string }[] = [
  { key: "OPENAI_API_KEY", baseUrl: "https://api.openai.com/v1/chat/completions", model: "gpt-4o-mini" },
  { key: "OPENROUTER_API_KEY", baseUrl: "https://openrouter.ai/api/v1/chat/completions", model: "openai/gpt-4o-mini" },
  { key: "GROQ_API_KEY", baseUrl: "https://api.groq.com/openai/v1/chat/completions", model: "llama-3.3-70b-versatile" },
  { key: "DEEPSEEK_API_KEY", baseUrl: "https://api.deepseek.com/v1/chat/completions", model: "deepseek-chat" },
  {
    key: "GEMINI_API_KEY",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    model: "gemini-2.0-flash",
  },
];

function apiConfigFromEnv(env: NodeJS.ProcessEnv): ApiBrainConfig | null {
  const baseUrl = (env.AEVORA_LLM_URL ?? env.AEVORA_LLM_BASE_URL ?? "").trim();
  const explicitKey = (env.AEVORA_LLM_API_KEY ?? env.AEVORA_LLM_KEY ?? env.AEVORA_API_KEY ?? "").trim();
  const model = (env.AEVORA_LLM_MODEL ?? "").trim();

  for (const provider of API_PROVIDERS) {
    const providerKey = (env[provider.key] ?? "").trim();
    if (!providerKey && !(explicitKey && !baseUrl)) continue;
    const apiKey = providerKey || explicitKey;
    if (!apiKey) continue;
    return {
      baseUrl: baseUrl || provider.baseUrl,
      apiKey,
      model: model || provider.model,
    };
  }
  if (explicitKey) {
    return {
      baseUrl: baseUrl || API_PROVIDERS[0]!.baseUrl,
      apiKey: explicitKey,
      model: model || API_PROVIDERS[0]!.model,
    };
  }
  if (baseUrl) {
    return { baseUrl, apiKey: explicitKey || "none", model: model || "llama3.2" };
  }
  return null;
}

function findExecutable(
  name: string,
  envOverride: string | undefined,
  extraCandidates: string[],
  env: NodeJS.ProcessEnv,
): string | null {
  const override = (envOverride ?? "").trim();
  if (override) {
    if (existsSync(override)) return override;
    const onPath = findOnPath(override, env);
    if (onPath) return onPath;
  }
  const home = homedir();
  for (const candidate of extraCandidates) {
    const path = candidate.replace(/^~(?=$|[\\/])/, home);
    if (existsSync(path)) return path;
  }
  return findOnPath(name, env);
}

const GROK_CANDIDATES = ["~/.grok/bin/grok.exe", "~/.grok/bin/grok", "~/AppData/Local/Programs/Grok/bin/grok.exe"];
const CODEX_CANDIDATES = [
  "~/AppData/Local/Programs/OpenAI/Codex/bin/codex.exe",
  "~/.codex/bin/codex.exe",
  "~/.codex/bin/codex",
  "~/.local/bin/codex",
];

/** Pick the brain to use from the environment. Returns null when disabled or unavailable. */
export function resolveBrain(env: NodeJS.ProcessEnv = process.env): Brain | null {
  const mode = (env.AEVORA_BRAIN ?? "auto").trim().toLowerCase();
  if (mode === "off" || mode === "none" || mode === "disabled" || mode === "false") return null;
  const auto = mode === "auto" || mode === "";
  const wantsApi = auto || mode === "api" || mode === "llm";
  const wantsGrok = auto || mode === "grok" || mode === "xai";
  const wantsCodex = auto || mode === "codex" || mode === "openai-cli";

  if (wantsApi) {
    const config = apiConfigFromEnv(env);
    if (config) return new ApiBrain(config);
  }
  if (wantsGrok) {
    const exe = findExecutable("grok", env.GROK_PATH, GROK_CANDIDATES, env);
    if (exe) return new GrokBrain(exe);
  }
  if (wantsCodex) {
    const exe = findExecutable("codex", env.CODEX_PATH, CODEX_CANDIDATES, env);
    if (exe) return new CodexBrain(exe);
  }
  return null;
}
