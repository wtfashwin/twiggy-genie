"use client";

import { useCallback, useRef, useState, useSyncExternalStore } from "react";

/** The part of the Web Speech API recognizer this app uses; TypeScript's DOM types do not include it. */
interface Recognizer {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}
type RecognizerClass = new () => Recognizer;

export type VoiceLang = "en-IN" | "hi-IN";

const recognizerClass = (): RecognizerClass | undefined => {
  const w = window as unknown as { SpeechRecognition?: RecognizerClass; webkitSpeechRecognition?: RecognizerClass };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};
const noSubscribe = () => () => {};

const ERRORS: Record<string, string> = {
  "not-allowed": "Microphone access is blocked for this site.",
  "service-not-allowed": "Microphone access is blocked for this site.",
  "no-speech": "Didn't catch that. Tap Speak and try again.",
  "audio-capture": "No microphone found.",
  network: "Speech recognition needs a network connection.",
};

/**
 * Speech in and out through the browser's Web Speech API. Speech in works in Chrome and Edge; there the
 * browser sends the audio to its own speech service. Nothing is recorded or stored by Twiggy.
 */
export function useVoice(lang: VoiceLang) {
  const canListen = useSyncExternalStore(noSubscribe, () => recognizerClass() !== undefined, () => false);
  const canSpeak = useSyncExternalStore(noSubscribe, () => "speechSynthesis" in window, () => false);
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string>();
  const active = useRef<Recognizer | null>(null);

  /** Starts listening, or stops if already listening. Calls onText once with the final transcript. */
  const listen = useCallback(
    (onText: (text: string) => void) => {
      if (active.current) return active.current.stop();
      const Recognizer = recognizerClass();
      if (!Recognizer) return;
      speechSynthesis.cancel(); // the mic must not hear Genie talking
      const r = new Recognizer();
      r.lang = lang;
      r.interimResults = false;
      r.maxAlternatives = 1;
      r.onresult = (e) => {
        const text = e.results[0]?.[0]?.transcript.trim();
        if (text) onText(text);
      };
      r.onerror = (e) => setError(ERRORS[e.error] ?? `Voice input failed (${e.error}).`);
      r.onend = () => {
        active.current = null;
        setListening(false);
      };
      active.current = r;
      setError(undefined);
      setListening(true);
      r.start();
    },
    [lang],
  );

  const speak = useCallback(
    (text: string) => {
      if (!("speechSynthesis" in window) || !text.trim()) return;
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text.replace(/[*_`#>|~]/g, ""));
      u.lang = lang;
      speechSynthesis.speak(u);
    },
    [lang],
  );

  return { canListen, canSpeak, listening, error, listen, speak };
}
