"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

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
  abort(): void;
}
type RecognizerClass = new () => Recognizer;

export type VoiceLang = "en-IN" | "hi-IN";

const recognizerClass = (): RecognizerClass | undefined => {
  const w = window as unknown as { SpeechRecognition?: RecognizerClass; webkitSpeechRecognition?: RecognizerClass };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};
const noSubscribe = () => () => {};
const hush = () => {
  if ("speechSynthesis" in window) speechSynthesis.cancel();
};

/** Reads a reply aloud, in a Hindi voice when it is written in Devanagari. */
export function speak(text: string) {
  const words = text.replace(/[*_`#~|]/g, "").replace(/^>\s?/gm, "").trim();
  if (!("speechSynthesis" in window) || !words) return;
  hush();
  const u = new SpeechSynthesisUtterance(words);
  u.lang = /[\u0900-\u097F]/.test(words) ? "hi-IN" : "en-IN";
  speechSynthesis.speak(u);
}

const ERRORS: Record<string, string> = {
  "not-allowed": "Microphone access is blocked for this site.",
  "service-not-allowed": "Microphone access is blocked for this site.",
  "no-speech": "Didn't catch that. Tap Speak and try again.",
  "audio-capture": "No microphone found.",
  network: "Speech recognition needs a network connection.",
};

/**
 * Speech input through the browser's Web Speech API (Chrome and Edge; the browser sends the audio to its
 * own speech service). Nothing is recorded or stored by Twiggy. Leaving the page stops the mic and speech.
 */
export function useVoice(lang: VoiceLang) {
  const canListen = useSyncExternalStore(noSubscribe, () => recognizerClass() !== undefined, () => false);
  const canSpeak = useSyncExternalStore(noSubscribe, () => "speechSynthesis" in window, () => false);
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string>();
  const active = useRef<Recognizer | null>(null);
  useEffect(
    () => () => {
      const r = active.current;
      if (r) {
        r.onresult = null;
        r.abort();
      }
      hush();
    },
    [],
  );

  /** Starts listening, or stops if already listening. Calls onText once with the final transcript. */
  const listen = useCallback(
    (onText: (text: string) => void) => {
      if (active.current) return active.current.stop();
      const Ctor = recognizerClass();
      if (!Ctor) return;
      hush(); // the mic must not hear Genie talking
      const r = new Ctor();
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
      try {
        r.start();
        active.current = r;
        setError(undefined);
        setListening(true);
      } catch {
        setError("Voice input could not start. Try again.");
      }
    },
    [lang],
  );

  return { canListen, canSpeak, listening, error, listen };
}
