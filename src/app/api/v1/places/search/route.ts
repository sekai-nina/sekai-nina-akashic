import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { PlacesSearchError, searchGooglePlaces } from "@/lib/places/search-google";

export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  }

  const q = (new URL(request.url).searchParams.get("q") ?? "").trim();
  if (!q) {
    return NextResponse.json({ results: [] });
  }

  try {
    return NextResponse.json({ results: await searchGooglePlaces(q) });
  } catch (e) {
    if (!(e instanceof PlacesSearchError)) throw e;
    if (e.status === null) {
      return NextResponse.json({ error: "Places API key not configured" }, { status: 503 });
    }
    console.error("[places/search] Google API error", e.status, e.detail);
    return NextResponse.json({ error: "Places API error", status: e.status, detail: e.detail }, { status: 502 });
  }
}
