import { CITIES, type City } from "./constants";
import { normalize } from "./text";

const ALIASES: Readonly<Record<string, City>> = {
  bengaluru: "Bengaluru",
  bangalore: "Bengaluru",
  bengalore: "Bengaluru",
  blr: "Bengaluru",
  mumbai: "Mumbai",
  bombay: "Mumbai",
  delhi: "Delhi",
  "new delhi": "Delhi",
  "delhi ncr": "Delhi",
  ncr: "Delhi",
  hyderabad: "Hyderabad",
  hyd: "Hyderabad",
  secunderabad: "Hyderabad",
  chennai: "Chennai",
  madras: "Chennai",
  pune: "Pune",
  poona: "Pune",
};

export function parseCity(input: string): City | undefined {
  const key = normalize(input);
  return ALIASES[key] ?? CITIES.find((c) => normalize(c) === key);
}

/** City centres for the weather lookup. */
export const CITY_COORDS: Readonly<Record<City, { lat: number; lng: number }>> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};
