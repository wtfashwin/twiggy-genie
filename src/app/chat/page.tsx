"use client";

import { Chat as ChatState, useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import Link from "next/link";
import { sampleTimesNote } from "@/components/location-state";
import { useEffect, useMemo, useRef, useState } from "react";

import { api } from "@/components/api";
import { CartPanel } from "@/components/chat/cart-panel";
import { DietBadge, FoodPrompt } from "@/components/chat/food-prompt";
import { Message } from "@/components/chat/message";
import { autoSendsTranscript, cartRefreshKey, chatRequest, newestOnly, onWaitData, outputKey, waitLine, type ChatMessage } from "@/components/chat/live";
import { buildTypeahead, detail, insertText, replaceFragment } from "@/components/chat/typeahead";
import { textOf } from "@/components/chat/parts";
import { speak, useVoice, type VoiceLang } from "@/components/chat/use-voice";
import { inputExample, isStale, pendingPreviewIndex } from "@/components/chat/page-rules";
import { Nav } from "@/components/nav";
import { Badge, Button, Card, ErrorNote, inr, MeFailed } from "@/components/ui";
import { useMe, type Me } from "@/components/use-me";
import { MAX_CHAT_MESSAGES } from "@/core/constants";
import type { SearchIndex } from "@/core/search-index";
import { istHour, type Suggestions } from "@/core/suggest";


/** The chat route answers errors as JSON; show its message, not the raw body. */
function errorText(error: Error): string {
  try {
    return (JSON.parse(error.message) as { error?: { message?: string } }).error?.message ?? error.message;
  } catch {
    return error.message;
  }
}

type Chip = { label: string; text: string };

/** Starters for an empty chat: the user's usual, dishes for this time of day, and two open requests. */
function chips(me: Me, ideas?: Suggestions): Chip[] {
  const plain = (text: string): Chip => ({ label: text, text });
  const usual = me.profile.usuals.find((u) => u.can_order);
  const meal = ideas ? `${ideas.meal[0]!.toUpperCase()}${ideas.meal.slice(1)}` : "";
  return [
    ...(usual ? [plain(`My usual ${usual.name} from ${usual.restaurant_name}`)] : []),
    ...(ideas?.dishes ?? []).map((d) => ({
      label: `${meal} idea: ${d.name} from ${d.restaurant_name} · ${inr(d.price_inr)} · ${d.eta_minutes} min`,
      text: `Order one ${d.name} (${d.dish_id}) from ${d.restaurant_name} (${d.restaurant_id})`, // ids: names can be near-duplicates
    })),
    plain("Something spicy under ₹300 that arrives in 30 minutes"),
    plain("Kuch halka sa khana chahiye, no dairy"),
  ];
}

function Chat({ me }: { me: Me }) {
  const storageKey = `genie:v1:${me.account.id}`;
  const [transport] = useState(() => new DefaultChatTransport({ api: "/api/chat", prepareSendMessagesRequest: chatRequest }));
  const [wait, setWait] = useState<{ seconds: number; key: string }>();
  // The server streams the wait as a transient part, so it arrives here and nowhere in `messages`.
  // The chat state is read at that moment: a rendered copy would be one chunk behind.
  const [chat] = useState(() => {
    const created: ChatState<ChatMessage> = new ChatState<ChatMessage>({ transport, onData: onWaitData(() => created.messages, setWait) });
    return created;
  });
  const { messages, sendMessage, status, setMessages, stop, error, regenerate } = useChat<ChatMessage>({ chat });
  const key = outputKey(messages);
  const pending = pendingPreviewIndex(messages);
  const waiting = waitLine(wait, key, status);
  // Messages before this index showed a summary of a cart that the cart panel has since changed.
  const [cartEditedAt, setCartEditedAt] = useState(0);
  // The newest count, read when an edit finishes, so a Genie message that arrived meanwhile is marked too.
  const messageCount = useRef(0);
  useEffect(() => {
    messageCount.current = messages.length;
  }, [messages.length]);
  const [input, setInput] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const busy = status === "submitted" || status === "streaming";
  const [ideas, setIdeas] = useState<Suggestions>();
  useEffect(() => {
    // The server picks meal and weather from the India hour; reload when that hour turns over or the tab is shown again.
    const { track, cancel } = newestOnly(setIdeas);
    let hour = -1;
    const load = () => {
      hour = istHour(new Date());
      track(api<Suggestions>("/api/suggestions"));
    };
    const check = () => {
      if (document.visibilityState === "visible" && istHour(new Date()) !== hour) load();
    };
    const show = () => document.visibilityState === "visible" && load();
    load();
    const timer = setInterval(check, 60_000);
    document.addEventListener("visibilitychange", show);
    return () => {
      clearInterval(timer);
      cancel();
      document.removeEventListener("visibilitychange", show);
    };
  }, []);
  // Typeahead: the index is fetched once and searched in the browser, so typing costs no requests and no model tokens.
  const [index, setIndex] = useState<SearchIndex>();
  useEffect(() => {
    const { track, cancel } = newestOnly(setIndex);
    track(api<SearchIndex>("/api/search/index"));
    return cancel;
  }, []);
  const complete = useMemo(() => (index ? buildTypeahead(index.entries) : undefined), [index]);
  const [lang, setLang] = useState<VoiceLang>("en-IN");
  const [readAloud, setReadAloud] = useState(false);
  const voice = useVoice(lang);
  const [menuOpen, setMenuOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const match = menuOpen && !busy && !voice.listening ? complete?.(input) : undefined;
  const accept = (i: number) => {
    const entry = match?.entries[i];
    if (!match || !entry) return;
    setInput(replaceFragment(input, match.fragment, insertText(entry)));
    setMenuOpen(false);
    setActive(-1);
    inputRef.current?.focus();
  };
  const spoken = useRef<string | undefined>(undefined);
  const busyRef = useRef(busy);
  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);

  // Keep the conversation across reloads, per user, in this browser only.
  useEffect(() => {
    const saved = localStorage.getItem(storageKey);
    if (saved) setMessages(JSON.parse(saved) as ChatMessage[]);
  }, [storageKey, setMessages]);
  useEffect(() => {
    if (status === "ready" && messages.length > 0) localStorage.setItem(storageKey, JSON.stringify(messages.slice(-MAX_CHAT_MESSAGES)));
  }, [status, messages, storageKey]);
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [messages]);
  // Read each finished reply aloud once, when the user has turned that on.
  useEffect(() => {
    const last = messages.at(-1);
    if (!readAloud || status !== "ready" || last?.role !== "assistant" || spoken.current === last.id) return;
    spoken.current = last.id;
    speak(textOf(last));
  }, [messages, status, readAloud]);

  // A wait belongs to the turn that streamed it. Cleared before each new turn: a retry can start from the same
  // messages as the wait's key, and would show the old wait until the server answers.
  const send = (text: string, metadata?: { swap: { dish_id: string } }) => {
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    setWait(undefined);
    void sendMessage({ text: trimmed, ...(metadata ? { metadata } : {}) });
    setInput("");
    setMenuOpen(false);
  };
  const actions = {
    send,
    edit: (prefill: string) => {
      setInput(prefill);
      inputRef.current?.focus();
    },
  };
  const p = me.profile;

  return (
    <div className="mx-auto grid w-full max-w-6xl flex-1 gap-4 px-4 py-4 lg:grid-cols-[minmax(0,1fr)_320px]">
      <section className="flex h-[calc(100dvh-5.5rem)] flex-col overflow-hidden rounded-xl border border-stone-200/80 bg-white">
        <div className="flex-1 space-y-5 overflow-y-auto px-4 py-5 sm:px-6">
          {messages.length === 0 && (
            <div className="mx-auto max-w-md pt-10 text-center">
              <div className="mx-auto grid size-12 place-items-center rounded-2xl bg-orange-100 text-xl text-orange-700">✦</div>
              <h1 className="mt-4 text-lg font-semibold tracking-tight">What would you like to eat{me.account.name ? `, ${me.account.name}` : ""}?</h1>
              <p className="mt-1 text-base text-stone-500 text-pretty">
                Genie only offers dishes that fit your profile, shows you a preview, and orders nothing until you say yes.
              </p>
              <p aria-live="polite" className="mt-6 mb-2 min-h-4 text-base text-stone-500">
                {ideas?.reason}
              </p>
              <div className="grid gap-2">
                {chips(me, ideas).map((c) => (
                  <button key={c.text} onClick={() => send(c.text)} className="min-h-11 rounded-lg border border-stone-500 px-3 py-2 text-left text-base text-stone-700 transition-colors hover:bg-stone-50">
                    {c.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          {messages.map((m, i) => (
            <Message key={m.id} message={m} latest={i === messages.length - 1 && !busy} stale={isStale(i, cartEditedAt, pending)} actions={actions} />
          ))}
          {status === "submitted" && !waiting && <p className="pl-10 text-base text-stone-600">Genie is thinking…</p>}
          {waiting && (
            <p aria-live="polite" className="pl-10 text-base text-stone-600">
              {waiting}
            </p>
          )}
          {error && (
            <div className="grid justify-items-start gap-2">
              <ErrorNote>Genie couldn&apos;t answer: {errorText(error)}</ErrorNote>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setWait(undefined);
                  void regenerate();
                }}
              >
                Try again
              </Button>
            </div>
          )}
          <div ref={bottomRef} />
        </div>
        <FoodPrompt foodSet={me.profile.food_set} />
        <form
          className="flex flex-wrap items-end gap-2 border-t border-stone-200 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            send(input);
          }}
        >
          <div className="relative flex min-w-full flex-1 flex-col gap-1 sm:min-w-0">
            <label htmlFor="chat-input" className="text-base font-medium text-stone-800">
              Ask Genie
            </label>
            {match && (
              <ul
                id="typeahead-list"
                role="listbox"
                aria-label="Suggestions"
                className="absolute inset-x-0 bottom-full z-10 mb-1 overflow-hidden rounded-lg border border-stone-500 bg-white py-1 shadow-lg"
              >
                {match.entries.map((entry, i) => (
                  <li
                    key={`${entry.kind}:${entry.id}`}
                    id={`typeahead-option-${i}`}
                    role="option"
                    aria-selected={i === active}
                    onMouseDown={(e) => e.preventDefault()} // keep focus in the textarea
                    onClick={() => accept(i)}
                    className={`min-h-11 cursor-pointer px-3 py-2 ${i === active ? "bg-orange-50" : "hover:bg-stone-50"}`}
                  >
                    <div className="truncate text-base text-stone-900">{entry.label}</div>
                    <div className="truncate text-base text-stone-500">{detail(entry)}</div>
                  </li>
                ))}
              </ul>
            )}
            <textarea
              id="chat-input"
              ref={inputRef}
              rows={1}
              value={input}
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={!!match}
              aria-controls={match ? "typeahead-list" : undefined}
              aria-activedescendant={match && active >= 0 ? `typeahead-option-${active}` : undefined}
              onChange={(e) => {
                setInput(e.target.value);
                setMenuOpen(true);
                setActive(-1);
              }}
              onKeyDown={(e) => {
                // While an IME composition is open, Enter/arrows belong to the composition, not the listbox or send.
                if (e.nativeEvent.isComposing) return;
                if (match) {
                  const n = match.entries.length;
                  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                    e.preventDefault();
                    setActive(e.key === "ArrowDown" ? (active + 1) % n : active <= 0 ? n - 1 : active - 1);
                    return;
                  }
                  if ((e.key === "Enter" || e.key === "Tab") && active >= 0) {
                    e.preventDefault();
                    accept(active);
                    return;
                  }
                  if (e.key === "Escape") {
                    setMenuOpen(false);
                    setActive(-1);
                    return;
                  }
                }
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send(input);
                }
              }}
              placeholder={inputExample(ideas?.dishes[0]?.name)}
              className="max-h-32 min-h-11 w-full resize-none rounded-lg border border-stone-500 px-3 py-2 text-base placeholder:text-stone-600 focus:border-orange-700 focus:ring-2 focus:ring-orange-700/30 focus:outline-none"
            />
          </div>
          {voice.canListen && (
            <Button
              type="button"
              variant="secondary"
              aria-pressed={voice.listening}
              onClick={() => voice.listen((text) => (autoSendsTranscript(text, busyRef.current) ? send(text) : setInput(text)))}
            >
              {voice.listening ? "Listening…" : "Speak"}
            </Button>
          )}
          {busy ? (
            <Button type="button" variant="secondary" onClick={() => void stop()}>
              Stop
            </Button>
          ) : (
            <Button type="submit" disabled={!input.trim()}>
              Send
            </Button>
          )}
        </form>
        {(voice.canListen || voice.canSpeak) && (
          <div className="px-3 pb-2 text-base text-stone-700">
            {voice.error && <p className="text-red-700">{voice.error}</p>}
            <details>
              <summary className="flex min-h-11 cursor-pointer items-center rounded-md focus-visible:outline-2 focus-visible:outline-orange-700">Voice settings</summary>
              <div className="flex flex-wrap items-center gap-3">
            <label className="flex min-h-11 items-center gap-2">
              Voice language
              <select value={lang} onChange={(e) => setLang(e.target.value as VoiceLang)} className="min-h-11 rounded border border-stone-500 bg-white px-2 text-base">
                <option value="en-IN">English (India)</option>
                <option value="hi-IN">हिन्दी</option>
              </select>
            </label>
            {voice.canSpeak && (
              <label className="flex min-h-11 items-center gap-2">
                <input
                  type="checkbox"
                  className="size-5"
                  checked={readAloud}
                  onChange={(e) => {
                    setReadAloud(e.target.checked);
                    if (e.target.checked) spoken.current = messages.at(-1)?.id; // read new replies only
                    else speechSynthesis.cancel();
                  }}
                />
                Read replies aloud
              </label>
            )}
              </div>
            </details>
          </div>
        )}
      </section>

      <aside className="grid content-start gap-4">
        <CartPanel refreshKey={cartRefreshKey(messages, status)} onEdited={() => setCartEditedAt(messageCount.current)} />
        <Card className="px-4 py-3 text-base text-stone-600">
          <div className="flex items-center justify-between">
            <h2 className="font-medium text-stone-900">Your profile</h2>
            <Link href="/profile" className="inline-flex min-h-11 min-w-11 items-center justify-center px-2 text-base text-orange-700 underline-offset-2 hover:underline">
              Edit
            </Link>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <DietBadge foodSet={p.food_set} diet={p.diet} />
            {p.allergens.map((a) => (
              <Badge key={a} tone="red">
                no {a.replace("_", " ")}
              </Badge>
            ))}
            {p.budget_inr !== undefined && <Badge tone="blue">budget {inr(p.budget_inr)}</Badge>}
          </div>
          <p className="mt-2">Delivers to {p.deliver_to.label}</p>
          {sampleTimesNote(p.deliver_to) && <p className="mt-1">{sampleTimesNote(p.deliver_to)}</p>}
          {messages.length > 0 && (
            <button
              className="mt-3 inline-flex min-h-11 items-center rounded-lg border border-stone-500 px-3 text-base text-stone-700 hover:bg-stone-100 hover:text-stone-900"
              onClick={() => {
                setMessages([]);
                localStorage.removeItem(storageKey);
              }}
            >
              Start a new chat
            </button>
          )}
        </Card>
      </aside>
    </div>
  );
}

export default function ChatPage() {
  const { me, failed, reload } = useMe();
  return (
    <>
      <Nav name={me?.account.name} />
      {me ? <Chat me={me} /> : failed ? <div className="p-8"><MeFailed onRetry={reload} /></div> : <p className="p-8 text-base text-stone-500">Loading…</p>}
    </>
  );
}
