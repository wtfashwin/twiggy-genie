"use client";

import { useId } from "react";

import { ADDRESS_LINE_MAX, CITIES, SEARCH_QUERY_MAX, SEARCH_QUERY_MIN, type City } from "@/core/constants";

import { addressCounter, CENTRE_ASK, reachLine, searchFoundLine, type GeoFailure, type Reach } from "./location-state";
import { Button, ErrorNote, Input, Select } from "./ui";

export const copy = {
  heading: "Choose a place",
  centreStatus: (city: string) => `Delivering to the sample address in the middle of ${city}.`,
  checking: "Checking delivery here…",
  checkFailed: "We could not check delivery here. You can still save.",
  chosen: (label: string) => `Chosen: ${label}`,
  city: "City",
  gps: "Use my current location",
  gpsAsking: "Finding you…",
  gpsReason: "Your position is sent to Twiggy only. No map service sees it.",
  gpsProblem: {
    denied: "Location is blocked for this site. Search, paste coordinates, or use a sample address.",
    unavailable: "We could not find your position. Search, paste coordinates, or use a sample address.",
    timeout: "Finding you took too long. Tap the button to try again, or paste coordinates below.",
  } satisfies Record<GeoFailure, string>,
  searchLabel: "Search your area or landmark",
  searchButton: "Search",
  searching: "Searching…",
  searchShort: `Type at least ${SEARCH_QUERY_MIN} letters, then tap Search.`,
  searchDisclosure: "Search sends only the text you type to Photon (OpenStreetMap data).",
  searchNone: "No match. Try a nearby landmark or use a sample address.",
  searchDown: "Search is unavailable. Use my location, paste coordinates, or use a sample address.",
  searchFailed: "Search did not work. Check your connection, then tap Search again.",
  results: "Search results",
  coordsLabel: "Or paste coordinates",
  coordsHint: "From a maps app, like 12.9716, 77.5946.",
  coordsButton: "Use these coordinates",
  addressLabel: "Flat, house, street or landmark (optional)",
  addressHint: "Shown to your delivery partner. Genie never sees it.",
  centreButton: (city: string) => `Use a sample address in ${city}`,
  sampleButton: (city: string) => `Look around ${city} (sample address)`,
};

type ReachState = { kind: "idle" } | { kind: "loading" } | { kind: "error" } | { kind: "ok"; reach: Reach };
export type SearchResult = { label: string; lat: number; lng: number };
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
  return state.idleLine ?? `${copy.centreStatus(city)} ${CENTRE_ASK}`;
}

/** Pure view: every state of the picker is a plain value, so tests can render each one. */
export function LocationPickerView({ city, addressLine, state, on, coordsRef, centreRef, searchRef }: { city: City; addressLine: string; state: ViewState; on: Handlers } & Refs) {
  const id = useId();
  const outOfArea = state.reach.kind === "ok" && !state.reach.reach.serviceable ? state.reach.reach.nearest_city : undefined;
  const searchMsg = state.search.status === "error" ? (state.search.message ?? copy.searchFailed) : !state.search.providerOk ? copy.searchDown : state.search.status === "done" && state.search.results.length === 0 ? copy.searchNone : undefined;
  const listOpen = state.search.results.length > 0;
  const counter = addressCounter(addressLine.length);
  // Picking a place resets gps to "idle" (see choose), so any failure still set here belongs to the latest try.
  const gpsMsg = state.gps === "idle" || state.gps === "asking" ? undefined : copy.gpsProblem[state.gps];
  return (
    <section aria-labelledby={`${id}-h`} className="grid grid-cols-[minmax(0,1fr)] gap-4 rounded-2xl border border-stone-200 bg-stone-50 p-4 sm:p-5">
      <div className="grid gap-1.5">
        <h3 id={`${id}-h`} className="text-lg font-semibold tracking-tight">{copy.heading}</h3>
        <p aria-live={outOfArea ? "off" : "polite"} className="text-base text-stone-800">{outOfArea ? "" : statusText(state, city)}</p>
        {state.label && !outOfArea && <p className="text-base text-stone-700">{copy.chosen(state.label)}</p>}
      </div>
      {outOfArea && (
        <div className="grid gap-2">
          <div role="alert">
            <ErrorNote>{reachLine((state.reach as { kind: "ok"; reach: Reach }).reach)}</ErrorNote>
          </div>
          <Button ref={centreRef} type="button" size="lg" onClick={() => on.onCentre(outOfArea)}>{copy.sampleButton(outOfArea)}</Button>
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
        <p aria-live="polite" className="text-base text-stone-800">{state.search.status === "done" && listOpen ? searchFoundLine(state.search.results.length) : ""}</p>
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

