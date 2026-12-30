import { create } from 'zustand';
import { synthesizeSpeech, fetchTtsHealth } from './api';
import { toSpeakableText } from './message-text';

export type TtsState = 'idle' | 'loading' | 'speaking';

/**
 * Voice output is a single shared resource: one utterance at a time, for the
 * whole app. The state lives in one store rather than per component, because a
 * per-component hook would give every message its own audio element -- two
 * replies would then talk over each other, and autoplay would make that the
 * normal case rather than the exception.
 */
interface TtsStore {
  state: TtsState;
  /** id of the message currently loading or speaking, if any. */
  speakingId: string | null;
  error: string | null;
  /** Message whose read-aloud attempt failed, if any. */
  errorId: string | null;
  /** null until the health probe has answered. */
  available: boolean | null;
  /** Last message spoken by autoplay, so a re-render never repeats it. */
  autoSpokenId: string | null;
  speak: (id: string, text: string) => Promise<void>;
  stop: () => void;
  ensureHealth: () => Promise<void>;
  markAutoSpoken: (id: string) => void;
}

// Playback handles are not render state -- keeping them out of the store avoids
// re-rendering every subscriber when an audio element is swapped.
let audio: HTMLAudioElement | null = null;
let objectUrl: string | null = null;
let controller: AbortController | null = null;
let token = 0;
let healthProbe: Promise<void> | null = null;

/**
 * Browser speech synthesis is the offline fallback for spoken replies when no
 * backend TTS provider is configured (common for local installs). Guarded so
 * Node/jsdom test environments without the API fall back to the old behavior.
 */
function getBrowserSpeech(): {
  synth: SpeechSynthesis;
  Utterance: typeof SpeechSynthesisUtterance;
} | null {
  const g = globalThis as unknown as {
    speechSynthesis?: SpeechSynthesis;
    SpeechSynthesisUtterance?: typeof SpeechSynthesisUtterance;
  };
  if (!g.speechSynthesis || typeof g.SpeechSynthesisUtterance === 'undefined') {
    return null;
  }
  return { synth: g.speechSynthesis, Utterance: g.SpeechSynthesisUtterance };
}

export function browserSpeechAvailable(): boolean {
  return getBrowserSpeech() !== null;
}

/** Only a stream ending in the active conversation may trigger autoplay. */
export function shouldAutoplayFinishedReply(
  previousStreamingConversationId: string | null,
  activeId: string | null,
  streamIsActive: boolean,
  lastMessage: { id: string; role: string } | undefined,
  autoSpokenId: string | null,
): boolean {
  return previousStreamingConversationId !== null
    && previousStreamingConversationId === activeId
    && !streamIsActive
    && lastMessage !== undefined
    && lastMessage.role === 'assistant'
    && lastMessage.id !== autoSpokenId;
}

function teardown(): void {
  const browserSpeech = getBrowserSpeech();
  if (browserSpeech) {
    try {
      browserSpeech.synth.cancel();
    } catch {
      // Browser refused to cancel; nothing else to do.
    }
  }
  if (audio) {
    // Detach first: clearing src re-runs the media load algorithm, which fails
    // on an empty source and dispatches an `error` event. With the handler
    // still attached that surfaces as a bogus "Playback failed" after every
    // successful utterance.
    audio.onended = null;
    audio.onerror = null;
    audio.pause();
    audio.src = '';
    audio = null;
  }
  if (objectUrl) {
    URL.revokeObjectURL(objectUrl);
    objectUrl = null;
  }
  if (controller) {
    controller.abort();
    controller = null;
  }
}

function speakWithBrowser(
  text: string,
  id: string,
  mine: number,
  set: (partial: Partial<TtsStore>) => void,
): boolean {
  const browserSpeech = getBrowserSpeech();
  if (!browserSpeech) return false;
  try {
    const utterance = new browserSpeech.Utterance(text);
    utterance.lang =
      (typeof navigator !== 'undefined' && navigator.language) || 'en-US';
    utterance.onend = () => {
      if (mine !== token) return;
      teardown();
      set({ state: 'idle', speakingId: null });
    };
    utterance.onerror = (event) => {
      if (mine !== token) return;
      // Expected when stop()/teardown cancels the utterance.
      if (event.error === 'interrupted' || event.error === 'canceled') return;
      teardown();
      set({
        state: 'idle',
        speakingId: null,
        error: 'Playback failed',
        errorId: id,
      });
    };
    browserSpeech.synth.cancel();
    browserSpeech.synth.speak(utterance);
    set({ state: 'speaking', speakingId: id });
    return true;
  } catch {
    return false;
  }
}

export const useTtsStore = create<TtsStore>((set, get) => ({
  state: 'idle',
  speakingId: null,
  error: null,
  errorId: null,
  available: null,
  autoSpokenId: null,

  ensureHealth: () => {
    if (healthProbe) return healthProbe;
    healthProbe = fetchTtsHealth()
      .then((health) => {
        const available = health.available || browserSpeechAvailable();
        set({ available });
        if (!available) healthProbe = null;
      })
      .catch(() => {
        const available = browserSpeechAvailable();
        set({ available });
        if (!available) healthProbe = null;
      });
    return healthProbe;
  },

  markAutoSpoken: (id: string) => set({ autoSpokenId: id }),

  speak: async (id: string, text: string) => {
    const trimmed = toSpeakableText(text);
    if (!trimmed) return;

    // Bump before teardown so a synthesis still in flight is both aborted and
    // fenced off by the token, even if the abort loses the race.
    token += 1;
    const mine = token;
    teardown();
    set({ state: 'loading', speakingId: id, error: null, errorId: null });

    const ac = new AbortController();
    controller = ac;

    try {
      const blob = await synthesizeSpeech(trimmed, { signal: ac.signal });
      if (mine !== token) return;

      const url = URL.createObjectURL(blob);
      objectUrl = url;
      const el = new Audio(url);
      audio = el;

      el.onended = () => {
        if (mine !== token) return;
        teardown();
        set({ state: 'idle', speakingId: null });
      };
      el.onerror = () => {
        if (mine !== token) return;
        teardown();
        set({ state: 'idle', speakingId: null, error: 'Playback failed', errorId: id });
      };

      await el.play();
      if (mine === token) set({ state: 'speaking', speakingId: id });
    } catch (err) {
      if (mine !== token) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      teardown();
      if (speakWithBrowser(trimmed, id, mine, set)) return;
      set({
        state: 'idle',
        speakingId: null,
        error: err instanceof Error ? err.message : 'Speech synthesis failed',
        errorId: id,
      });
    }
  },

  stop: () => {
    token += 1;
    teardown();
    set({ state: 'idle', speakingId: null, error: null, errorId: null });
  },
}));

/** Test seam: reset module-level playback handles between cases. */
export function __resetTtsForTests(): void {
  teardown();
  token = 0;
  healthProbe = null;
  useTtsStore.setState({
    state: 'idle',
    speakingId: null,
    error: null,
    errorId: null,
    available: null,
    autoSpokenId: null,
  });
}
