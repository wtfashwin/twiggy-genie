"use client";

import { useEffect, useId, useRef, useState } from "react";

import { CITY_COORDS } from "@/core/cities";
import { ADDRESS_LINE_MAX, CITIES, RESOLVE_DEBOUNCE_MS, SEARCH_QUERY_MAX, SEARCH_QUERY_MIN, type City } from "@/core/constants";
import { parseCoords } from "@/core/coords";

import { api, ApiError } from "./api";
import { addressCounter, COORDS_HELP, coordsProblem, pickLabel, reachLine, requestPosition, searchKeyAction, type GeoFailure, type Pick, type Reach } from "./location-state";
import { Button, ErrorNote, Input, Select } from "./ui";

const copy = {
  heading: "Choose a place",
  centreStatus: (city: string) => `Delivering to ${city} city centre.`,
  checking: "Checking delivery here…",
  checkFailed: "We could not check delivery here. You can still save.",
  chosen: (label: string) => `Chosen: ${label}`,
  city: "City",
  gps: "Use my current location",
  gpsAsking: "Finding you…",
  gpsReason: "Your position is sent to Twiggy only. No map service sees it.",
  gpsProblem: {
    denied: "Location is blocked for this site. Search, paste coordinates, or use the city centre.",
    unavailable: "We could not find your position. Search, paste coordinates, or use the city centre.",
    timeout: "Finding you took too long. Tap the button to try again, or paste coordinates below.",
  } satisfies Record<GeoFailure, string>,
  searchLabel: "Search your area or landmark",
  searchButton: "Search",
  searching: "Searching…",
  searchShort: `Type at least ${SEARCH_QUERY_MIN} letters, then tap Search.`,
  searchDisclosure: "Search sends only the text you type to Photon (OpenStreetMap data).",
  searchNone: "No match. Try a nearby landmark or use the city centre.",
  searchDown: "Search is unavailable. Use my location, paste coordinates, or use the city centre.",
  searchFailed: "Search did not work. Check your connection, then tap Search again.",
  results: "Search results",
  coordsLabel: "Or paste coordinates",
  coordsHint: "From a maps app, like 12.9716, 77.5946.",
  coordsButton: "Use these coordinates",
  addressLabel: "Flat, house, street or landmark (optional)",
  addressHint: "Shown to your delivery partner. Genie never sees it.",
  centreButton: (city: string) => `Use ${city} city centre`,
};

type ReachState = { kind: "idle" } | { kind: "loading" } | { kind: "error" } | { kind: "ok"; reach: Reach };
type Settled = { key: string; state: ReachState };
type SearchResult = { label: string; lat: number; lng: number };
export type SearchState = { status: "idle" | "loading" | "done" | "error"; results: SearchResult[]; attribution?: string; providerOk: boolean; message?: string };

export interface ViewState {
  /** What the user picked; undefined until they pick. */
  label?: string;
  gps: "idle" | "asking" | GeoFailure;
  reach: ReachState;
  idleLine?: string;
  q: string;
  search: SearchState;
  active: number;
  coords: string;
  coordsError?: string;
}

export interface Handlers {
  onCity(city: City): void;
  onGps(): void;
  onQ(q: string): void;
  onSearch(): void;
  onSearchKey(key: string): boolean;
  onResult(r: SearchResult): void;
  onCoords(text: string): void;
  onCoordsApply(): void;
  onAddress(text: string): void;
  onCentre(city: City): void;
}

export interface Refs {
  coordsRef?: React.Ref<HTMLInputElement>;
  centreRef?: React.Ref<HTMLButtonElement>;
  searchRef?: React.Ref<HTMLInputElement>;
}

export const IDLE_SEARCH: SearchState = { status: "idle", results: [], providerOk: true };

function statusText(state: ViewState, city: City): string {
  if (state.reach.kind === "loading") return copy.checking;
  if (state.reach.kind === "error") return copy.checkFailed;
  if (state.reach.kind === "ok") return reachLine(state.reach.reach);
  return state.idleLine ?? copy.centreStatus(city);
}

/** Pure view: every state of the picker is a plain value, so tests can render each one. */
export function LocationPickerView({ city, addressLine, state, on, coordsRef, centreRef, searchRef }: { city: City; addressLine: string; state: ViewState; on: Handlers } & Refs) {
  const id = useId();
  const outOfArea = state.reach.kind === "ok" && !state.reach.reach.serviceable ? state.reach.reach.nearest_city : undefined;
  const searchMsg = state.search.status === "error" ? (state.search.message ?? copy.searchFailed) : !state.search.providerOk ? copy.searchDown : state.search.status === "done" && state.search.results.length === 0 ? copy.searchNone : undefined;
  const listOpen = state.search.results.length > 0;
  const counter = addressCounter(addressLine.length);
  // A chosen place means the last attempt is over: an old GPS problem must not stay beside it.
  const gpsMsg = state.gps === "idle" || state.gps === "asking" || state.label ? undefined : copy.gpsProblem[state.gps];
  return (
    <section aria-labelledby={`${id}-h`} className="grid grid-cols-[minmax(0,1fr)] gap-4 rounded-2xl border border-stone-200 bg-stone-50 p-4 sm:p-5">
      <div className="grid gap-1.5">
        <h3 id={`${id}-h`} className="text-lg font-semibold tracking-tight">{copy.heading}</h3>
        <p aria-live="polite" className="text-base text-stone-800">{statusText(state, city)}</p>
        {state.label && !outOfArea && <p className="text-base text-stone-700">{copy.chosen(state.label)}</p>}
      </div>
      {outOfArea && (
        <div role="alert" className="grid gap-2">
          <ErrorNote>{reachLine((state.reach as { kind: "ok"; reach: Reach }).reach)} Use the city centre instead.</ErrorNote>
          <Button ref={centreRef} type="button" size="lg" onClick={() => on.onCentre(outOfArea)}>{copy.centreButton(outOfArea)}</Button>
        </div>
      )}
      <label className="flex flex-col gap-1.5">
        <span className="text-base font-medium text-stone-800">{copy.city}</span>
        <Select value={city} onChange={(e) => on.onCity(e.target.value as City)}>
          {CITIES.map((c) => <option key={c}>{c}</option>)}
        </Select>
      </label>
      <div className="grid gap-1.5">
        <Button type="button" size="lg" disabled={state.gps === "asking"} aria-busy={state.gps === "asking"} onClick={on.onGps}>
          {state.gps === "asking" ? copy.gpsAsking : copy.gps}
        </Button>
        <p className="text-base text-stone-700">{copy.gpsReason}</p>
        {gpsMsg && <p role="alert" className="text-base text-red-800">{gpsMsg}</p>}
      </div>
      <div className="grid gap-1.5">
        <label htmlFor={`${id}-q`} className="text-base font-medium text-stone-800">{copy.searchLabel}</label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            id={`${id}-q`}
            ref={searchRef}
            type="search"
            role="combobox"
            aria-expanded={listOpen}
            aria-controls={`${id}-list`}
            aria-autocomplete="list"
            aria-activedescendant={state.active >= 0 ? `${id}-o${state.active}` : undefined}
            aria-describedby={`${id}-sd`}
            autoComplete="off"
            autoCapitalize="words"
            spellCheck={false}
            enterKeyHint="search"
            maxLength={SEARCH_QUERY_MAX}
            className="min-w-0 sm:flex-1"
            value={state.q}
            onChange={(e) => on.onQ(e.target.value)}
            onKeyDown={(e) => {
              if (on.onSearchKey(e.key)) e.preventDefault();
            }}
          />
          <Button type="button" variant="secondary" size="lg" disabled={state.search.status === "loading"} onClick={on.onSearch}>
            {state.search.status === "loading" ? copy.searching : copy.searchButton}
          </Button>
        </div>
        <p id={`${id}-sd`} className="text-base text-stone-700">{copy.searchDisclosure}</p>
        {listOpen && (
          <ul id={`${id}-list`} role="listbox" aria-label={copy.results} className="grid overflow-hidden rounded-xl border border-stone-500 bg-white">
            {state.search.results.map((r, i) => (
              <li
                key={`${r.label}|${r.lat}|${r.lng}`}
                id={`${id}-o${i}`}
                role="option"
                aria-selected={i === state.active}
                onClick={() => on.onResult(r)}
                className={`flex min-h-11 cursor-pointer items-center px-3 py-2 text-base ${i === state.active ? "bg-orange-100 text-stone-900" : "text-stone-800 hover:bg-stone-50"} ${i > 0 ? "border-t border-stone-200" : ""}`}
              >
                {r.label}
              </li>
            ))}
          </ul>
        )}
        {searchMsg && <p role="alert" className="text-base text-stone-800">{searchMsg}</p>}
        {state.search.attribution && <p className="text-base text-stone-700">{state.search.attribution}</p>}
      </div>
      <div className="grid gap-1.5">
        <label htmlFor={`${id}-c`} className="text-base font-medium text-stone-800">{copy.coordsLabel}</label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            id={`${id}-c`}
            ref={coordsRef}
            inputMode="decimal"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            aria-invalid={state.coordsError ? true : undefined}
            aria-describedby={`${id}-ch${state.coordsError ? ` ${id}-ce` : ""}`}
            className="min-w-0 sm:flex-1"
            value={state.coords}
            onChange={(e) => on.onCoords(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                on.onCoordsApply();
              }
            }}
          />
          <Button type="button" variant="secondary" size="lg" onClick={on.onCoordsApply}>{copy.coordsButton}</Button>
        </div>
        <p id={`${id}-ch`} className="text-base text-stone-700">{copy.coordsHint}</p>
        {state.coordsError && <p id={`${id}-ce`} role="alert" className="text-base text-red-800">{state.coordsError}</p>}
      </div>
      <label className="flex flex-col gap-1.5">
        <span className="text-base font-medium text-stone-800">{copy.addressLabel}</span>
        <Input maxLength={ADDRESS_LINE_MAX} autoComplete="off" value={addressLine} onChange={(e) => on.onAddress(e.target.value)} aria-describedby={`${id}-ah`} />
        <span id={`${id}-ah`} className="text-base text-stone-700">
          {copy.addressHint}
          {counter && <span aria-live="polite"> {counter}</span>}
        </span>
      </label>
      {!outOfArea && <Button type="button" variant="ghost" size="lg" className="justify-start" onClick={() => on.onCentre(city)}>{copy.centreButton(city)}</Button>}
    </section>
  );
}

export interface LocationValue {
  city: City;
  pick: Pick | undefined;
  addressLine: string;
}

/** Controlled by the form: it owns city, pick and address line; the picker owns what is on screen while the user chooses. */
function isOutOfArea(settled: Settled | undefined, key: string, skip: boolean): boolean {
  return !skip && settled?.key === key && settled.state.kind === "ok" && !settled.state.reach.serviceable;
}

export function LocationPicker({ value, onChange, idleLine, onBlocked }: { value: LocationValue; onChange: (patch: Partial<LocationValue>) => void; idleLine?: string; /** True while the chosen point is outside every delivery area, so the page can hold Save back. */ onBlocked?: (blocked: boolean) => void }) {
  const { city, pick, addressLine } = value;
  const [gps, setGps] = useState<ViewState["gps"]>("idle");
  const [settled, setSettled] = useState<Settled>();
  const [q, setQ] = useState("");
  const [search, setSearch] = useState<SearchState>(IDLE_SEARCH);
  const [active, setActive] = useState(-1);
  const [coords, setCoords] = useState("");
  const [coordsError, setCoordsError] = useState<string>();
  const coordsRef = useRef<HTMLInputElement>(null);
  const centreRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const asked = useRef(false);
  /** Counts searches and edits, so only the newest search may show its reply. */
  const searchSeq = useRef(0);
  const [savedCity] = useState(city);

  // The point the live line describes: the pick, else the city centre. Skipped while the parent shows a saved line.
  const point = pick && pick.source !== "centre" ? { lat: pick.lat, lng: pick.lng } : CITY_COORDS[city];
  const skip = pick === undefined && idleLine !== undefined && city === savedCity;
  const key = `${point.lat},${point.lng}`;
  const outOfArea = isOutOfArea(settled, key, skip);
  useEffect(() => {
    onBlocked?.(outOfArea);
    return () => onBlocked?.(false);
    // onBlocked is a fresh closure each render; only the flag matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outOfArea]);
  useEffect(() => {
    if (outOfArea) centreRef.current?.focus();
  }, [outOfArea]);
  // Until the answer for the current point arrives, the line says it is checking.
  const reach: ReachState = skip ? { kind: "idle" } : settled?.key === key ? settled.state : { kind: "loading" };
  useEffect(() => {
    if (skip) return;
    const ctl = new AbortController();
    const delay = asked.current ? RESOLVE_DEBOUNCE_MS : 0;
    asked.current = true;
    const timer = setTimeout(() => {
      api<Reach>("/api/location/resolve", { method: "POST", body: point, signal: ctl.signal }).then(
        (r) => {
          setSettled({ key, state: { kind: "ok", reach: r } });
          if (r.serviceable && r.city !== city) onChange({ city: r.city });
        },
        () => {
          if (!ctl.signal.aborted) setSettled({ key, state: { kind: "error" } });
        },
      );
    }, delay);
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
    // onChange is a fresh closure each render; the point and the skip flag are what should restart the check.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [point.lat, point.lng, skip]);

  const choose = (next: Pick, nextCity?: City) => {
    setGps("idle");
    setCoordsError(undefined);
    setSearch(IDLE_SEARCH);
    setActive(-1);
    onChange({ pick: next, ...(nextCity ? { city: nextCity } : {}) });
  };

  const on: Handlers = {
    onCity: (c) => {
      setGps("idle");
      onChange({ city: c, pick: undefined });
    },
    onGps: () => {
      if (!navigator.geolocation) {
        setGps("unavailable");
        coordsRef.current?.focus();
        return;
      }
      // A new attempt drops the old pick, so an old out-of-area answer cannot sit beside the new result.
      onChange({ pick: undefined });
      setCoordsError(undefined);
      setGps("asking");
      requestPosition(navigator.geolocation, (r) => {
        if (r.ok) {
          setGps("idle");
          choose({ source: "gps", lat: r.lat, lng: r.lng });
        } else {
          setGps(r.failure);
          coordsRef.current?.focus();
        }
      });
    },
    onQ: (text) => {
      searchSeq.current++; // a reply still on its way is now stale
      setGps("idle");
      setQ(text);
      setSearch(IDLE_SEARCH);
      setActive(-1);
    },
    onSearch: async () => {
      setGps("idle");
      const text = q.trim();
      if (text.length < SEARCH_QUERY_MIN) {
        setSearch({ ...IDLE_SEARCH, status: "error", message: copy.searchShort });
        searchRef.current?.focus();
        return;
      }
      setSearch({ ...IDLE_SEARCH, status: "loading" });
      const mine = ++searchSeq.current;
      try {
        const r = await api<{ results: SearchResult[]; attribution: string; provider_ok: boolean }>("/api/location/search", { method: "POST", body: { q: text, city } });
        if (mine !== searchSeq.current) return;
        setSearch({ status: "done", results: r.results, attribution: r.attribution, providerOk: r.provider_ok });
        setActive(r.results.length ? 0 : -1);
      } catch (e) {
        if (mine !== searchSeq.current) return;
        setSearch({ ...IDLE_SEARCH, status: "error", message: e instanceof ApiError && e.status === 429 ? e.message : undefined });
      }
    },
    onSearchKey: (key) => {
      const act = searchKeyAction(key, search.results.length, active);
      if (act.kind === "move") setActive(act.active);
      else if (act.kind === "close") {
        setSearch(IDLE_SEARCH);
        setActive(-1);
      } else if (act.kind === "pick") on.onResult(search.results[act.index]!);
      else if (act.kind === "search") void on.onSearch();
      else return false;
      return true;
    },
    onResult: (r) => choose({ source: "search", lat: r.lat, lng: r.lng, label: r.label }),
    onCoords: (text) => {
      setGps("idle");
      setCoords(text);
      if (coordsError) setCoordsError(coordsProblem(text));
    },
    onCoordsApply: () => {
      setGps("idle");
      const parsed = parseCoords(coords);
      setCoordsError(parsed ? undefined : COORDS_HELP);
      if (parsed) choose({ source: "pasted", ...parsed });
      else {
        onChange({ pick: undefined });
        coordsRef.current?.focus();
      }
    },
    onAddress: (text) => onChange({ addressLine: text }),
    onCentre: (c) => {
      setGps("idle");
      setSearch(IDLE_SEARCH);
      onChange({ city: c, pick: { source: "centre" } });
    },
  };

  // A position problem is about the last tap on "Use my current location". Once focus leaves this section it no longer applies.
  return (
    <div
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setGps((g) => (g === "asking" ? g : "idle"));
      }}
    >
    <LocationPickerView
      city={city}
      addressLine={addressLine}
      on={on}
      coordsRef={coordsRef}
      centreRef={centreRef}
      searchRef={searchRef}
      state={{ label: pick ? pickLabel(pick, city) : undefined, gps, reach, idleLine: skip ? idleLine : undefined, q, search, active, coords, coordsError }}
    />
    </div>
  );
}
