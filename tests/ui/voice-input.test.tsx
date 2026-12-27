import { useEffect } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { speak, useVoice, type VoiceLang } from "@/components/chat/use-voice";
import { flush, render } from "./support/browser";

class FakeRecognizer {
  static made: FakeRecognizer[] = [];
  static failToStart = false;
  lang = "";
  interimResults = true;
  maxAlternatives = 0;
  onresult: ((e: { results: { transcript: string }[][] }) => void) | null = null;
  onerror: ((e: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  started = false;
  stop = vi.fn();
  abort = vi.fn();
  constructor() {
    FakeRecognizer.made.push(this);
  }
  start() {
    if (FakeRecognizer.failToStart) throw new Error("busy");
    this.started = true;
  }
}

const spoken: { text: string; lang: string }[] = [];
const synth = { speak: vi.fn((u: { text: string; lang: string }) => void spoken.push({ text: u.text, lang: u.lang })), cancel: vi.fn() };
class FakeUtterance {
  lang = "";
  constructor(readonly text: string) {}
}

const probe = { voice: undefined as unknown as ReturnType<typeof useVoice> };
function Probe({ lang }: { lang: VoiceLang }) {
  const current = useVoice(lang);
  useEffect(() => {
    probe.voice = current;
  });
  return null;
}

beforeEach(() => {
  FakeRecognizer.made = [];
  FakeRecognizer.failToStart = false;
  spoken.length = 0;
  synth.speak.mockClear();
  synth.cancel.mockClear();
  vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete (globalThis as Record<string, unknown>).SpeechRecognition;
  delete (globalThis as Record<string, unknown>).webkitSpeechRecognition;
  delete (globalThis as Record<string, unknown>).speechSynthesis;
});

const withSpeech = () => {
  vi.stubGlobal("SpeechRecognition", FakeRecognizer);
  vi.stubGlobal("speechSynthesis", synth);
};
const heard = (r: FakeRecognizer, transcript: string | undefined) => flush(() => r.onresult!({ results: transcript === undefined ? [] : [[{ transcript }]] }));

describe("reading a reply aloud", () => {
  it("strips markup, cancels earlier speech and speaks, in an Indian English voice", () => {
    withSpeech();
    speak("> **Hello** `there` ~you~ _all_ #1 a|b");
    expect(synth.cancel).toHaveBeenCalledTimes(1);
    expect(spoken).toHaveLength(1);
    expect(spoken[0]!.text).toBe("Hello there you all 1 ab");
    const english = spoken[0]!.lang;
    speak("यह हिन्दी है");
    expect(spoken[1]!.lang).not.toBe(english);
  });

  it("says nothing for text that is only markup, or when the browser cannot speak", () => {
    withSpeech();
    speak("**  **");
    expect(synth.speak).not.toHaveBeenCalled();
    delete (globalThis as Record<string, unknown>).speechSynthesis;
    expect(() => speak("hello")).not.toThrow();
  });
});

describe("voice input", () => {
  it("reports what the browser supports, with the standard or the prefixed recognizer", async () => {
    await render(<Probe lang="en-IN" />);
    expect([probe.voice.canListen, probe.voice.canSpeak]).toEqual([false, false]);
    vi.stubGlobal("webkitSpeechRecognition", FakeRecognizer);
    vi.stubGlobal("speechSynthesis", synth);
    await render(<Probe lang="en-IN" />);
    expect([probe.voice.canListen, probe.voice.canSpeak]).toEqual([true, true]);
  });

  it("on the server render it offers no voice, even where the browser would, so the first paint matches", () => {
    withSpeech();
    function Flags() {
      const v = useVoice("en-IN");
      return <p>{`${v.canListen}|${v.canSpeak}`}</p>;
    }
    expect(renderToStaticMarkup(<Flags />)).toContain("false|false");
  });

  it("does nothing when asked to listen without browser support", async () => {
    await render(<Probe lang="en-IN" />);
    await flush(() => probe.voice.listen(() => undefined));
    expect(probe.voice.listening).toBe(false);
    expect(FakeRecognizer.made).toHaveLength(0);
  });

  it("starts in the chosen language, stops the reader first, and hands over the trimmed transcript", async () => {
    withSpeech();
    const onText = vi.fn();
    await render(<Probe lang="hi-IN" />);
    await flush(() => probe.voice.listen(onText));
    const r = FakeRecognizer.made[0]!;
    expect(r.started).toBe(true);
    expect(r.lang).toBe("hi-IN");
    expect(r.interimResults).toBe(false);
    expect(r.maxAlternatives).toBe(1);
    expect(synth.cancel).toHaveBeenCalled();
    expect(probe.voice.listening).toBe(true);
    await heard(r, "  order dosa  ");
    expect(onText).toHaveBeenCalledExactlyOnceWith("order dosa");
    await heard(r, "   ");
    await heard(r, undefined);
    expect(onText).toHaveBeenCalledTimes(1);
  });

  it("a second tap while listening stops the recognizer, and its end resets the state", async () => {
    withSpeech();
    await render(<Probe lang="en-IN" />);
    await flush(() => probe.voice.listen(() => undefined));
    await flush(() => probe.voice.listen(() => undefined));
    const r = FakeRecognizer.made[0]!;
    expect(FakeRecognizer.made).toHaveLength(1);
    expect(r.stop).toHaveBeenCalledTimes(1);
    await flush(() => r.onend!());
    expect(probe.voice.listening).toBe(false);
    await flush(() => probe.voice.listen(() => undefined));
    expect(FakeRecognizer.made).toHaveLength(2);
  });

  it("explains each kind of failure, and clears the message on the next start", async () => {
    withSpeech();
    await render(<Probe lang="en-IN" />);
    await flush(() => probe.voice.listen(() => undefined));
    const r = FakeRecognizer.made[0]!;
    const messages = new Map<string, string>();
    for (const code of ["not-allowed", "service-not-allowed", "no-speech", "audio-capture", "network", "weird-code"]) {
      await flush(() => r.onerror!({ error: code }));
      messages.set(code, probe.voice.error!);
    }
    expect(messages.get("not-allowed")).toBe(messages.get("service-not-allowed"));
    expect(new Set(messages.values()).size).toBe(5);
    expect(messages.get("weird-code")).toContain("weird-code");
    await flush(() => r.onend!());
    await flush(() => probe.voice.listen(() => undefined));
    expect(probe.voice.error).toBeUndefined();
  });

  it("says so when the recognizer cannot start, and stays idle", async () => {
    withSpeech();
    FakeRecognizer.failToStart = true;
    await render(<Probe lang="en-IN" />);
    await flush(() => probe.voice.listen(() => undefined));
    expect(probe.voice.error).toBeTruthy();
    expect(probe.voice.listening).toBe(false);
    FakeRecognizer.failToStart = false;
    await flush(() => probe.voice.listen(() => undefined));
    expect(probe.voice.listening).toBe(true); // nothing was left half-started
  });

  it("leaving the page aborts the microphone, drops its result handler and stops speech", async () => {
    withSpeech();
    const screen = await render(<Probe lang="en-IN" />);
    await flush(() => probe.voice.listen(() => undefined));
    const r = FakeRecognizer.made[0]!;
    synth.cancel.mockClear();
    await screen.unmount();
    expect(r.abort).toHaveBeenCalledTimes(1);
    expect(r.onresult).toBeNull();
    expect(synth.cancel).toHaveBeenCalled();
    const idle = await render(<Probe lang="en-IN" />);
    await idle.unmount(); // no recognizer active: nothing to abort
    expect(r.abort).toHaveBeenCalledTimes(1);
  });

  it("leaving the page without speech support does not fail", async () => {
    const screen = await render(<Probe lang="en-IN" />);
    await expect(screen.unmount()).resolves.toBeUndefined();
  });
});
