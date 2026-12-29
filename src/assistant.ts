import {
  dangerousReason,
  isBlockedCommand,
  parseLocalIntent,
  runShellCommand,
  summarizeOutput,
  type LocalIntent,
  type ShellResult,
  type TimerIntent,
} from "./actions.js";
import {
  buildBrainPrompt,
  type Brain,
  type BrainConversationTurn,
  type BrainHistoryStep,
  type BrainStep,
} from "./brain.js";

export interface AssistantEvents {
  /** A command is about to run (echo to the log). */
  onCommand?: (command: string) => void;
  /** A command finished (echo output to the log). */
  onOutput?: (result: ShellResult) => void;
  /** Non-spoken status line for the log. */
  onStatus?: (text: string) => void;
  /** Schedule a timer (the host speaks `reply` when it fires). */
  onTimer?: (timer: TimerIntent) => void;
  /**
   * Handle a TUI built-in command. Return the spoken reply ("" for silent) when
   * handled, or null when the text is not a TUI command.
   */
  onTuiCommand?: (text: string) => string | null | Promise<string | null>;
  /** Current working directory for commands. */
  getCwd?: () => string;
  /** Prior user/assistant turns of the active chat (oldest first). */
  getConversation?: () => BrainConversationTurn[];
}

interface PendingConfirmation {
  reason: string;
  execute: () => Promise<string>;
}

const CONFIRM_RE =
  /^(?:confirm|yes|yeah|yep|yup|do it|proceed|go ahead|ok(?:ay)?|sure|run it|affirmative|please do|i confirm)(?:\s+please)?[.!]*$/i;
const CANCEL_RE =
  /^(?:cancel|no|nope|nah|abort|never\s?mind|don'?t|stop|forget it|negative|no thanks)[.!]*$/i;

const MAX_BRAIN_STEPS = 6;
const BRAIN_COMMAND_TIMEOUT_MS = 60_000;
const LOCAL_COMMAND_TIMEOUT_MS = 60_000;
const MAX_CONVERSATION_TURNS = 8;
const CONVERSATION_TURN_LIMIT = 2000;

export const NO_BRAIN_MESSAGE =
  "I don't have an AI brain for open-ended requests yet. Say brain status to see how to enable one.";

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function briefError(result: ShellResult): string {
  if (result.timedOut) return "The command timed out.";
  const detail = summarizeOutput((result.stderr || result.stdout || result.error || "").trim(), 2, 220);
  return detail || "The command failed.";
}

/** Build the spoken reply for a local shell-backed intent. */
export function composeLocalReply(intent: LocalIntent, result: ShellResult): string {
  const ok = !result.timedOut && !result.error && (result.exitCode === 0 || result.exitCode === null);
  const out = summarizeOutput(result.stdout ?? "");
  if (!ok) return briefError(result);
  const template = intent.doneReply ?? intent.reply ?? "";
  if (template.includes("{out}")) {
    if (out) return template.replace(/\{out\}/g, out);
    return intent.emptyReply ?? template.replace(/\{out\}/g, "unknown");
  }
  if (template) return template;
  if (out) return out;
  return intent.emptyReply ?? "Done.";
}

export class Assistant {
  private pending: PendingConfirmation | null = null;

  constructor(
    private readonly brain: Brain | null,
    private readonly events: AssistantEvents = {},
  ) {}

  get brainLabel(): string {
    return this.brain ? this.brain.label : "none";
  }

  get hasPendingConfirmation(): boolean {
    return this.pending !== null;
  }

  clearPending(): void {
    this.pending = null;
  }

  /**
   * Process one user utterance (typed or spoken). Returns the text to speak
   * back, or an empty string when there is nothing to say.
   */
  async handle(rawText: string): Promise<string> {
    const raw = rawText.trim();
    if (!raw) return "";
    const text = raw.replace(/^(?:hey|hi|ok|okay)?\s*aevora\b(?:,\s*|\s+)(?=\S)/i, "").trim() || raw;

    // 1. Confirmation of a pending dangerous action.
    if (this.pending) {
      const pending = this.pending;
      if (CONFIRM_RE.test(text)) {
        this.pending = null;
        try {
          return await pending.execute();
        } catch (err) {
          return `That failed: ${errorText(err)}`;
        }
      }
      if (CANCEL_RE.test(text)) {
        this.pending = null;
        return "Cancelled.";
      }
      // Anything else: drop the pending action and treat it as a new request.
      this.pending = null;
    }

    // 2. TUI built-in commands (voice, model, sessions, checks, ...).
    if (this.events.onTuiCommand) {
      try {
        const reply = await this.events.onTuiCommand(text);
        if (reply !== null) return reply;
      } catch (err) {
        this.events.onStatus?.(`TUI command failed: ${errorText(err)}`);
      }
    }

    // 3. Fast local intents (no AI needed, works offline).
    try {
      const parsed = await parseLocalIntent(text, this.cwd());
      if (parsed) {
        if (parsed.kind === "timer") {
          this.events.onTimer?.(parsed.timer);
          return parsed.timer.reply;
        }
        return await this.runLocalIntent(parsed.intent);
      }
    } catch (err) {
      this.events.onStatus?.(`Local intent failed: ${errorText(err)}`);
    }

    // 4. Brain: plan commands and answer open-ended requests.
    if (!this.brain) return NO_BRAIN_MESSAGE;
    return await this.runBrainLoop(text, [], this.conversationFor(text, raw));
  }

  private cwd(): string {
    return this.events.getCwd?.() ?? process.cwd();
  }

  /**
   * Prior chat turns for the brain prompt. Drops the trailing user turn when it
   * is just the request being handled now (it is sent separately as "User said").
   */
  private conversationFor(text: string, raw: string): BrainConversationTurn[] {
    let turns: BrainConversationTurn[] = [];
    try {
      const source = this.events.getConversation?.() ?? [];
      for (const turn of source) {
        if (!turn || (turn.role !== "user" && turn.role !== "assistant")) continue;
        if (typeof turn.text !== "string") continue;
        const value = turn.text.replace(/\r\n?/g, "\n").trim().slice(0, CONVERSATION_TURN_LIMIT);
        if (!value) continue;
        turns.push({ role: turn.role, text: value });
      }
    } catch {
      turns = [];
    }
    const last = turns[turns.length - 1];
    if (last && last.role === "user") {
      const normalized = last.text.replace(/\s+/g, " ").trim();
      if (normalized === text || normalized === raw) turns = turns.slice(0, -1);
    }
    return turns.slice(-MAX_CONVERSATION_TURNS);
  }

  private async executeLocal(intent: LocalIntent, command: string): Promise<string> {
    this.events.onCommand?.(command);
    const result = await runShellCommand(command, {
      cwd: this.cwd(),
      timeoutMs: LOCAL_COMMAND_TIMEOUT_MS,
      detach: intent.detach === true,
    });
    this.events.onOutput?.(result);
    return composeLocalReply(intent, result);
  }

  private async runLocalIntent(intent: LocalIntent, confirmed = false): Promise<string> {
    const command = intent.command;
    if (!command) return intent.reply || "Done.";
    if (intent.confirm && !confirmed) {
      this.pending = {
        reason: intent.confirm,
        execute: () => this.runLocalIntent(intent, true),
      };
      return `Just to confirm: this ${intent.confirm}. Say confirm to proceed, or cancel.`;
    }
    return await this.executeLocal(intent, command);
  }

  private async executeBrainCommand(command: string): Promise<ShellResult> {
    this.events.onCommand?.(command);
    const result = await runShellCommand(command, {
      cwd: this.cwd(),
      timeoutMs: BRAIN_COMMAND_TIMEOUT_MS,
    });
    this.events.onOutput?.(result);
    return result;
  }

  private async runBrainLoop(
    userText: string,
    history: BrainHistoryStep[],
    conversation: BrainConversationTurn[] = [],
  ): Promise<string> {
    const brain = this.brain;
    if (!brain) return NO_BRAIN_MESSAGE;

    for (let index = 0; index < MAX_BRAIN_STEPS; index++) {
      const prompt = buildBrainPrompt(userText, {
        cwd: this.cwd(),
        localTime: new Date().toLocaleString(),
        history,
        isWindows: process.platform === "win32",
        conversation,
      });

      let step: BrainStep;
      try {
        this.events.onStatus?.(`${brain.label} thinking…`);
        step = await brain.decide(prompt);
      } catch (err) {
        return `My brain hit an error: ${errorText(err).slice(0, 220)}`;
      }

      const command = step.command;
      if (!command) {
        return step.reply || "Done.";
      }

      const blocked = isBlockedCommand(command);
      if (blocked) {
        history.push({
          command,
          exitCode: 1,
          stdout: "",
          stderr: `blocked: ${blocked}`,
          timedOut: false,
          blocked: true,
        });
        this.events.onStatus?.(`Blocked command: ${command} (${blocked})`);
        continue;
      }

      const danger = dangerousReason(command);
      if (danger) {
        const stepSnapshot = step;
        this.pending = {
          reason: danger,
          execute: async () => {
            const result = await this.executeBrainCommand(command);
            history.push({
              command,
              exitCode: result.exitCode,
              stdout: result.stdout,
              stderr: result.stderr,
              timedOut: result.timedOut,
            });
            if (stepSnapshot.final) {
              return (
                stepSnapshot.reply ||
                summarizeOutput(result.stdout) ||
                (result.exitCode === 0 ? "Done." : briefError(result))
              );
            }
            return await this.runBrainLoop(userText, history, conversation);
          },
        };
        return `Just to confirm: this ${danger}. Say confirm to proceed, or cancel.`;
      }

      const result = await this.executeBrainCommand(command);
      history.push({
        command,
        exitCode: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr,
        timedOut: result.timedOut,
      });

      if (step.final) {
        if (step.reply) return step.reply;
        const out = summarizeOutput(result.stdout);
        if (out) return out;
        return result.exitCode === 0 || result.exitCode === null ? "Done." : briefError(result);
      }
      if (step.reply) this.events.onStatus?.(step.reply);
    }

    return "I stopped after several steps without reaching a final answer.";
  }
}
