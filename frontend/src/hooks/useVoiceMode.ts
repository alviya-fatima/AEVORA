import { useState, useEffect, useRef, useCallback } from 'react';
import { parseVoiceUtterance } from '../lib/voice-wake';
import { useVoiceModeStore } from '../lib/voice-mode';

/**
 * Minimal structural types for the Web Speech API. TypeScript's DOM lib ships
 * SpeechRecognition only in some versions and browsers prefix it as
 * webkitSpeechRecognition, so we describe just the surface we use.
 */
interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  error?: string;
}

interface BrowserSpeechRecognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionConstructor = new () => BrowserSpeechRecognition;

export function getSpeechRecognitionConstructor(): SpeechRecognitionConstructor | null {
  const g = globalThis as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return g.SpeechRecognition ?? g.webkitSpeechRecognition ?? null;
}

export interface UseVoiceModeOptions {
  /** settings.voiceWakeEnabled — when true the listener arms automatically. */
  enabled: boolean;
  /** True while the AI is streaming or speaking; only "stop" is honored. */
  busy: boolean;
  onCommand: (text: string) => void;
  onStop: () => void;
}

export interface UseVoiceModeResult {
  supported: boolean;
  listening: boolean;
  active: boolean;
  error: string | null;
  /** Pill click: inactive -> arm the listener and enter voice mode; active -> stop. */
  toggle: () => void;
}

export function useVoiceMode({
  enabled,
  busy,
  onCommand,
  onStop,
}: UseVoiceModeOptions): UseVoiceModeResult {
  const active = useVoiceModeStore((s) => s.active);
  const [supported, setSupported] = useState(
    () => getSpeechRecognitionConstructor() !== null,
  );
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const listeningRef = useRef(false);
  const wantedRef = useRef(false);
  const restartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startedAtRef = useRef(0);
  const quickRestartsRef = useRef(0);

  const busyRef = useRef(busy);
  const onCommandRef = useRef(onCommand);
  const onStopRef = useRef(onStop);
  busyRef.current = busy;
  onCommandRef.current = onCommand;
  onStopRef.current = onStop;

  const clearRestartTimer = useCallback(() => {
    if (restartTimerRef.current !== null) {
      clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
  }, []);

  const ensureRecognition = useCallback((): BrowserSpeechRecognition | null => {
    if (recognitionRef.current) return recognitionRef.current;
    const Ctor = getSpeechRecognitionConstructor();
    if (!Ctor) return null;
    const recognition = new Ctor();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang =
      (typeof navigator !== 'undefined' && navigator.language) || 'en-US';

    recognition.onstart = () => {
      if (recognitionRef.current !== recognition) return;
      listeningRef.current = true;
      setListening(true);
      startedAtRef.current = Date.now();
      setError(null);
    };

    recognition.onresult = (event) => {
      if (recognitionRef.current !== recognition) return;
      let finalText = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        if (result?.isFinal) {
          finalText += result[0]?.transcript ?? '';
        }
      }
      const transcript = finalText.trim();
      if (!transcript) return;

      const isActive = useVoiceModeStore.getState().active;
      const parsed = parseVoiceUtterance(transcript, isActive);

      if (parsed.type === 'stop') {
        useVoiceModeStore.getState().setActive(false);
        onStopRef.current();
        return;
      }
      if (parsed.type === 'ignore') return;

      // Never inject a new request while the AI is streaming or its own voice
      // is playing: the microphone would otherwise pick up the spoken reply
      // and send it back as a command. Standalone "stop" above still works.
      if (busyRef.current) return;

      if (parsed.type === 'wake') {
        useVoiceModeStore.getState().setActive(true);
        return;
      }

      if (!isActive) {
        useVoiceModeStore.getState().setActive(true);
      }
      onCommandRef.current(parsed.text);
    };

    recognition.onerror = (event) => {
      if (recognitionRef.current !== recognition) return;
      const code = event.error ?? 'unknown';
      if (code === 'no-speech' || code === 'aborted') return;
      if (code === 'not-allowed' || code === 'service-not-allowed') {
        wantedRef.current = false;
        clearRestartTimer();
        useVoiceModeStore.getState().setActive(false);
        setError(
          'Microphone access is blocked. Allow microphone access, then click Voice to retry.',
        );
        return;
      }
      if (code === 'audio-capture') {
        wantedRef.current = false;
        clearRestartTimer();
        useVoiceModeStore.getState().setActive(false);
        setError('No microphone was found.');
        return;
      }
      if (code === 'network') {
        setError('Voice recognition needs an internet connection.');
        return;
      }
      setError(`Voice recognition error: ${code}`);
    };

    recognition.onend = () => {
      if (recognitionRef.current !== recognition) return;
      listeningRef.current = false;
      setListening(false);
      if (!wantedRef.current) return;

      // Continuous recognition still ends after silence or after a browser
      // timeout. Restart automatically, but back off if it keeps ending
      // immediately (e.g. a browser where continuous mode is unsupported).
      const ranFor = Date.now() - startedAtRef.current;
      if (ranFor < 1200) {
        quickRestartsRef.current += 1;
      } else {
        quickRestartsRef.current = 0;
      }
      if (quickRestartsRef.current > 4) {
        wantedRef.current = false;
        useVoiceModeStore.getState().setActive(false);
        setError('Voice recognition keeps stopping. Click Voice to retry.');
        return;
      }
      const delay =
        quickRestartsRef.current === 0
          ? 150
          : Math.min(300 * 2 ** (quickRestartsRef.current - 1), 4000);
      clearRestartTimer();
      restartTimerRef.current = setTimeout(() => {
        restartTimerRef.current = null;
        if (!wantedRef.current || recognitionRef.current !== recognition) return;
        try {
          recognition.start();
        } catch {
          // InvalidStateError during a restart race: onend will fire again.
        }
      }, delay);
    };

    recognitionRef.current = recognition;
    return recognition;
  }, [clearRestartTimer]);

  const startListening = useCallback(() => {
    const recognition = ensureRecognition();
    if (!recognition) {
      setSupported(false);
      return;
    }
    wantedRef.current = true;
    if (listeningRef.current) return;
    clearRestartTimer();
    quickRestartsRef.current = 0;
    setError(null);
    try {
      recognition.start();
    } catch (err: unknown) {
      if ((err as { name?: string })?.name !== 'InvalidStateError') {
        setError('Could not start voice recognition. Click Voice to retry.');
      }
    }
  }, [ensureRecognition, clearRestartTimer]);

  const stopListening = useCallback(() => {
    wantedRef.current = false;
    clearRestartTimer();
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    listeningRef.current = false;
    setListening(false);
    if (recognition) {
      recognition.onstart = null;
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      try {
        recognition.abort();
      } catch {
        // Already stopped.
      }
    }
  }, [clearRestartTimer]);

  useEffect(() => {
    const Ctor = getSpeechRecognitionConstructor();
    setSupported(Ctor !== null);
    if (!Ctor) {
      useVoiceModeStore.getState().setActive(false);
      return;
    }
    if (enabled) {
      startListening();
    } else {
      stopListening();
      useVoiceModeStore.getState().setActive(false);
    }
  }, [enabled, startListening, stopListening]);

  useEffect(() => {
    return () => {
      stopListening();
      useVoiceModeStore.getState().setActive(false);
    };
  }, [stopListening]);

  const toggle = useCallback(() => {
    const store = useVoiceModeStore.getState();
    if (store.active) {
      store.setActive(false);
      onStopRef.current();
      return;
    }
    if (!enabled || getSpeechRecognitionConstructor() === null) return;
    startListening();
    store.setActive(true);
  }, [enabled, startListening]);

  return { supported, listening, active, error, toggle };
}
