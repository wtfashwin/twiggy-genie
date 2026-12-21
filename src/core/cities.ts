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
