/**
 * Pure parser for hands-free voice mode phrases.
 *
 * Idle (not active):
 *   "AEVORA" / "Hey AEVORA" / "OK AEVORA"      -> wake (turn voice mode on)
 *   "AEVORA, what is the weather"               -> command (wake + run it)
 *   "AEVORA voice mode on"                      -> wake
 *   "stop" / "stop listening" / "voice off"     -> ignore (not listening yet)
 *   anything else                               -> ignore
 *
 * Active (voice mode on):
 *   "stop" / "stop listening" / "AEVORA stop" / "voice off" / "stand by"
 *                                              -> stop (leave voice mode)
 *   "AEVORA" alone                              -> ignore (stay in voice mode)
 *   any other utterance                         -> command (sent to the AI)
 *
 * Recognition speech-transcription aliases for the name (for example
 * "Avora" or "Evora") are accepted. Legacy "voice" wake phrases remain
 * supported as aliases. Only whole-utterance stop phrases count, so "stop the
 * timer" or "don't stop believing" are still treated as normal commands.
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
  'aevora',
  'hey aevora',
  'ok aevora',
  'okay aevora',
  'hi aevora',
  'aevora voice',
  'aevora voice mode',
  'aevora voice mode on',
  'a vora',
  'hey a vora',
  'avora',
  'hey avora',
  'evora',
  'hey evora',
  'voice',
  'voice mode',
  'voice mode on',
  'hey voice',
  'ok voice',
  'okay voice',
  'turn on voice mode',
  'start voice mode',
  'enable voice mode',
];

const STOP_SET = new Set(VOICE_STOP_PHRASES);
const START_SET = new Set(VOICE_START_PHRASES);

const WAKE_RE =
  /^(?:(?:hi|hey|ok|okay)[\s,]+)?(?:aevora|a\s+vora|avora|evora)(?=$|[\s,:.!?;])\s*[,:.!?;]?\s*(.*)$/;

// Legacy wake phrase: optional greeting, then "voice" or "voice mode",
// followed by either end of utterance or a separator and a command.
const LEGACY_VOICE_WAKE_RE =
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
  const match = WAKE_RE.exec(text) ?? LEGACY_VOICE_WAKE_RE.exec(text);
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
