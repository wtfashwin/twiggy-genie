import type { City } from "./constants";

export interface Locality {
  id: string;
  label: string;
  lat: number;
  lng: number;
}

/**
 * Delivery address presets, so sign-up needs no geocoding API. Real neighbourhood coordinates,
 * each checked to reach at least 18 of the city's 20 Twiggy restaurants within the 15 km radius.
 * "City centre" (the centroid of the city's restaurants) is added at runtime.
 */
export const LOCALITIES: Record<City, Locality[]> = {
  Bengaluru: [
    { id: "blr-mg-road", label: "MG Road", lat: 12.9756, lng: 77.605 },
    { id: "blr-indiranagar", label: "Indiranagar", lat: 12.9719, lng: 77.6412 },
    { id: "blr-jayanagar", label: "Jayanagar", lat: 12.925, lng: 77.5938 },
    { id: "blr-koramangala", label: "Koramangala", lat: 12.9352, lng: 77.6245 },
  ],
  Mumbai: [
    { id: "bom-bandra-west", label: "Bandra West", lat: 19.0596, lng: 72.8295 },
    { id: "bom-powai", label: "Powai", lat: 19.1176, lng: 72.906 },
    { id: "bom-dadar", label: "Dadar", lat: 19.0178, lng: 72.8478 },
  ],
  Delhi: [
    { id: "del-connaught-place", label: "Connaught Place", lat: 28.6315, lng: 77.2167 },
    { id: "del-karol-bagh", label: "Karol Bagh", lat: 28.6519, lng: 77.1909 },
    { id: "del-lajpat-nagar", label: "Lajpat Nagar", lat: 28.5677, lng: 77.2433 },
    { id: "del-hauz-khas", label: "Hauz Khas", lat: 28.5494, lng: 77.2001 },
  ],
  Hyderabad: [
    { id: "hyd-secunderabad", label: "Secunderabad", lat: 17.4399, lng: 78.4983 },
    { id: "hyd-banjara-hills", label: "Banjara Hills", lat: 17.4156, lng: 78.4347 },
    { id: "hyd-ameerpet", label: "Ameerpet", lat: 17.4375, lng: 78.4482 },
  ],
  Chennai: [
    { id: "maa-mylapore", label: "Mylapore", lat: 13.0368, lng: 80.2676 },
    { id: "maa-nungambakkam", label: "Nungambakkam", lat: 13.0569, lng: 80.2425 },
    { id: "maa-t-nagar", label: "T. Nagar", lat: 13.0418, lng: 80.2341 },
    { id: "maa-anna-nagar", label: "Anna Nagar", lat: 13.085, lng: 80.2101 },
  ],
  Pune: [
    { id: "pnq-koregaon-park", label: "Koregaon Park", lat: 18.5362, lng: 73.894 },
    { id: "pnq-shivajinagar", label: "Shivajinagar", lat: 18.5308, lng: 73.8475 },
    { id: "pnq-kothrud", label: "Kothrud", lat: 18.5074, lng: 73.8077 },
    { id: "pnq-viman-nagar", label: "Viman Nagar", lat: 18.5679, lng: 73.9143 },
  ],
};

export const CITY_CENTRE_ID = "centre";
