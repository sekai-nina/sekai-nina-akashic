import { NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/api-auth";
import { listPublicEntries } from "@/lib/domain/dictionary";
import { frequencyLevel } from "@/lib/dictionary/text";
import { DICTIONARY_KIND_LABELS } from "@/lib/utils";

/**
 * 坂井新奈辞典の公開する項目 (docs/nina-dictionary-design.md)。サイトの `/dictionary` がビルド時に読む。
 * 「サイトに出す」にした項目だけ。トークの文は返さない (回数と時期だけ)。使用例はブログのものだけ。
 * 件数は数百までなのでページングしない。並びは読み (五十音) 順
 */
export async function GET(request: Request) {
  const auth = await requireApiAuth(request, "read");
  if (auth instanceof NextResponse) return auth;
  const entries = await listPublicEntries(auth.clearance);
  const items = entries.map((e) => ({ ...e, kindLabel: DICTIONARY_KIND_LABELS[e.kind], frequency: e.stats.total > 0 ? frequencyLevel(e.stats.total) : 0 }));
  return NextResponse.json({ items, total: items.length });
}
