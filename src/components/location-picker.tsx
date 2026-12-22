"use client";

import { useEffect, useRef, useState } from "react";

import { CITY_COORDS } from "@/core/cities";
import { RESOLVE_DEBOUNCE_MS, SEARCH_QUERY_MIN, type City } from "@/core/constants";
import { parseCoords } from "@/core/coords";

import { api, ApiError } from "./api";
import { coordsHelp, coordsProblem, createLatest, ownPlace, pickLabel, requestPosition, searchKeyAction, type Pick, type Reach } from "./location-state";
import { copy, IDLE_SEARCH, LocationPickerView, type Handlers, type SearchResult, type SearchState, type ViewState } from "./location-view";

export { IDLE_SEARCH, LocationPickerView, type Handlers, type SearchState, type ViewState } from "./location-view";

type ReachState = ViewState["reach"];
type Settled = { key: string; state: ReachState };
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
  const wasOut = useRef(false);
  /** Only the newest search may show its reply. */
  const searchSeq = useRef(createLatest());
  /** Only the newest place choice may win: a late GPS fix must not overwrite a place picked meanwhile. */
  const gpsSeq = useRef(createLatest());
  const [savedCity] = useState(city);

  // The point the live line describes. The centre is never checked (see `skip`); it only keeps the hooks below steady.
  const point = pick && pick.source !== "centre" ? { lat: pick.lat, lng: pick.lng } : CITY_COORDS[city];
  // Nothing is measured from the centre: only a place the user chose is checked against the restaurants.
  const skip = !ownPlace(pick);
  const savedLine = pick === undefined && idleLine !== undefined && city === savedCity ? idleLine : undefined;
  const key = `${point.lat},${point.lng}`;
  /** What a bad paste leaves in place, so its message can say so. */
  const keptLabel = pick && ownPlace(pick) ? pickLabel(pick, city) : undefined;
  const outOfArea = isOutOfArea(settled, key, skip);
  useEffect(() => {
    // No reset on unmount, and none on first show: closing or reopening the picker must not release Save while the chosen place is out of area.
    if (outOfArea || wasOut.current) onBlocked?.(outOfArea);
    wasOut.current = outOfArea;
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

  /** A new attempt replaces an out-of-area pick: its alert, its sample-address button and the held Save go with it. */
  const dropOutOfArea = () => {
    if (outOfArea) onChange({ pick: undefined });
  };

  const choose = (next: Pick, nextCity?: City) => {
    gpsSeq.current.invalidate();
    searchSeq.current.invalidate(); // a search reply still on its way must not reopen its list
    setGps("idle");
    setCoordsError(undefined);
    setSearch(IDLE_SEARCH);
    setActive(-1);
    onChange({ pick: next, ...(nextCity ? { city: nextCity } : {}) });
  };

  const on: Handlers = {
    onCity: (c) => {
      gpsSeq.current.invalidate();
      searchSeq.current.invalidate();
      setGps("idle");
      setSearch(IDLE_SEARCH);
      setActive(-1);
      onChange({ city: c, pick: undefined });
    },
    onGps: () => {
      dropOutOfArea();
      if (!navigator.geolocation) {
        setGps("unavailable");
        coordsRef.current?.focus();
        return;
      }
      // The old pick stays until a new one succeeds: a denied or failed try must not lose it.
      setCoordsError(undefined);
      setGps("asking");
      const mine = gpsSeq.current.begin();
      requestPosition(navigator.geolocation, (r) => {
        if (!gpsSeq.current.current(mine)) return;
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
      searchSeq.current.invalidate(); // a reply still on its way is now stale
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
      dropOutOfArea();
      setSearch({ ...IDLE_SEARCH, status: "loading" });
      const mine = searchSeq.current.begin();
      try {
        const r = await api<{ results: SearchResult[]; attribution: string; provider_ok: boolean }>("/api/location/search", { method: "POST", body: { q: text, city } });
        if (!searchSeq.current.current(mine)) return;
        setSearch({ status: "done", results: r.results, attribution: r.attribution, providerOk: r.provider_ok });
        setActive(r.results.length ? 0 : -1);
      } catch (e) {
        if (!searchSeq.current.current(mine)) return;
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
      if (coordsError) setCoordsError(coordsProblem(text, keptLabel));
    },
    onCoordsApply: () => {
      dropOutOfArea();
      setGps("idle");
      const parsed = parseCoords(coords);
      // A dropped out-of-area pick is not kept, so the message must not say it is.
      setCoordsError(parsed ? undefined : coordsHelp(outOfArea ? undefined : keptLabel));
      if (parsed) choose({ source: "pasted", ...parsed });
      else {
        // The old pick stays, as on a failed GPS try: only the error shows.
        gpsSeq.current.invalidate();
        coordsRef.current?.focus();
      }
    },
    onAddress: (text) => onChange({ addressLine: text }),
    onCentre: (c) => {
      gpsSeq.current.invalidate();
      setGps("idle");
      setSearch(IDLE_SEARCH);
      onChange({ city: c, pick: { source: "centre" } });
    },
  };

  return (
    <LocationPickerView
      city={city}
      addressLine={addressLine}
      on={on}
      coordsRef={coordsRef}
      centreRef={centreRef}
      searchRef={searchRef}
      state={{ label: pick ? pickLabel(pick, city) : undefined, gps, reach, idleLine: savedLine, q, search, active, coords, coordsError }}
    />
  );
}
