/**
 * 店名・施設名から場所を探す (Google Places API の Text Search)。
 * 聖地の登録画面 (`GET /api/v1/places/search`) と、ふぃたんの道具が同じものを使う。
 *
 * 料金は Text Search Pro。月 5,000 回まで無料で、超えた分は 1,000 回 $32 (2026-12-27 に公式の料金表で確認)
 * https://developers.google.com/maps/billing-and-pricing/pricing
 */
export interface GooglePlaceHit {
  placeId: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  googleMapsUrl: string;
}

export class PlacesSearchError extends Error {
  constructor(
    /** null = キーが無い */
    readonly status: number | null,
    readonly detail = "",
  ) {
    super("Places API error");
  }
}

interface GooglePlacesResponse {
  places?: {
    id?: string;
    displayName?: { text?: string };
    formattedAddress?: string;
    location?: { latitude?: number; longitude?: number };
    googleMapsUri?: string;
  }[];
}

const TIMEOUT_MS = 8_000;

export async function searchGooglePlaces(
  q: string,
  options: { limit?: number; /** このあたりを優先する */ near?: { lat: number; lng: number } } = {},
): Promise<GooglePlaceHit[]> {
  const apiKey = process.env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) throw new PlacesSearchError(null);

  const res = await fetch("https://places.googleapis.com/v1/places:searchText", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": apiKey,
      "X-Goog-FieldMask": "places.id,places.displayName,places.formattedAddress,places.location,places.googleMapsUri",
    },
    body: JSON.stringify({
      textQuery: q,
      languageCode: "ja",
      regionCode: "JP",
      ...(options.limit ? { pageSize: options.limit } : {}),
      ...(options.near
        ? { locationBias: { circle: { center: { latitude: options.near.lat, longitude: options.near.lng }, radius: 500 } } }
        : {}),
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new PlacesSearchError(res.status, (await res.text()).slice(0, 500));

  const data = (await res.json()) as GooglePlacesResponse;
  return (data.places ?? []).flatMap((p) =>
    p.location?.latitude != null && p.location.longitude != null
      ? [
          {
            placeId: p.id ?? "",
            name: p.displayName?.text ?? "",
            address: p.formattedAddress ?? "",
            lat: p.location.latitude,
            lng: p.location.longitude,
            googleMapsUrl: p.googleMapsUri ?? "",
          },
        ]
      : [],
  );
}
