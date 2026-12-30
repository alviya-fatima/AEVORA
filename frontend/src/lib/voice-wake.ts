/**
 * Pure parser for hands-free voice mode phrases.
 *
 * Idle (not active):
 *   "voice" / "voice mode" / "hey voice"      -> wake (turn voice mode on)
 *   "voice, what is the weather"               -> command (wake + run it)
 *   "voice mode on" / "turn on voice mode"     -> wake
 *   "stop" / "stop listening" / "voice off"    -> ignore (not listening yet)
 *   anything else                              -> ignore
 *
 * Active (voice mode on):
 *   "stop" / "stop listening" / "voice off" / "voice mode off" / "stand by"
 *                                              -> stop (leave voice mode)
 *   "voice, stop"                              -> stop
 *   "voice" alone                              -> ignore (stay in voice mode)
 *   any other utterance                        -> command (sent to the AI)
 *
 * Only whole-utterance stop phrases count, so "stop the timer" or "don't stop
 * believing" are still treated as normal commands, not as a request to exit.
 */
export type VoiceUtterance =
  | { type: 'wake' }
  | { type: 'command'; text: string }
  | { type: 'stop' }
  | { type: 'ignore' };

export const VOICE_STOP_PHRASES: readonly string[] = [
  'stop',
  'stop listening',
  'stop voice',
  'stop voice mode',
  'voice stop',
  'voice off',
  'voice mode off',
  'turn off voice',
  'turn off voice mode',
  'disable voice mode',
  'exit voice',
  'exit voice mode',
  'end voice',
  'end voice mode',
  'stand by',
  'standby',
  'be quiet',
  'quiet',
  'silence',
];

export const VOICE_START_PHRASES: readonly string[] = [
  'voice',
  'voice mode',
  'voice mode on',
  'turn on voice mode',
  'start voice mode',
  'enable voice mode',
];

const STOP_SET = new Set(VOICE_STOP_PHRASES);
const START_SET = new Set(VOICE_START_PHRASES);

// Optional greeting ("hey voice", "ok, voice") followed by "voice" or
// "voice mode", then either end of utterance or a separator and a command.
const WAKE_RE =
  /^(?:(?:hi|hey|ok|okay)[\s,]+)?voice(?:\s+mode)?(?=$|[\s,:.!?;])\s*[,:.!?;]?\s*(.*)$/;

function normalize(raw: string): string {
  return raw
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

function stripCommandPunctuation(text: string): string {
  return text.replace(/^[\s,.:;!?\-–—]+/, '').trim();
}

function matchWake(text: string): { command: string } | null {
  const match = WAKE_RE.exec(text);
  if (!match) return null;
  return { command: stripCommandPunctuation(match[1] ?? '') };
}

export function parseVoiceUtterance(raw: string, active: boolean): VoiceUtterance {
  const text = normalize(raw);
  if (!text) return { type: 'ignore' };

  if (STOP_SET.has(text)) {
    return active ? { type: 'stop' } : { type: 'ignore' };
  }
  if (START_SET.has(text)) {
    return active ? { type: 'ignore' } : { type: 'wake' };
  }

  const wake = matchWake(text);
  if (active) {
    if (!wake) return { type: 'command', text };
    if (!wake.command) return { type: 'ignore' };
    if (STOP_SET.has(wake.command) || START_SET.has(wake.command)) {
      return STOP_SET.has(wake.command) ? { type: 'stop' } : { type: 'ignore' };
    }
    return { type: 'command', text: wake.command };
  }

  if (!wake) return { type: 'ignore' };
  if (!wake.command) return { type: 'wake' };
  if (STOP_SET.has(wake.command) || START_SET.has(wake.command)) return { type: 'ignore' };
  return { type: 'command', text: wake.command };
}
