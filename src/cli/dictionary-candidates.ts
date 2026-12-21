/**
 * 坂井新奈辞典の候補を出す。docs/nina-dictionary-design.md の 2 節
 *
 * 本人 (ブログ + トーク) と他のメンバー (ブログ + トーク) の文字の連なりを数え、本人が他のメンバーより
 * よく使う語を対数尤度比で並べて WordCandidate に置く。外した・採った・あとでの語は状態を保つ。
 * 形態素解析の辞書は使わない (sekai のディスクに大きなファイルを置かないため。Intl.Segmenter だけ)。
 *
 * Usage:
 *   pnpm cli:dictionary-candidates              # 下見: 上位 40 語を出すだけ。DB に書かない
 *   pnpm cli:dictionary-candidates --apply      # WordCandidate を作り直す
 *     --limit N        置く候補の数 (既定 200)
 *     --heartbeat      終わったら /status にハートビート (worker.dictionary_candidates) を送る。sekai の週 1 回の timer が付ける
 *
 * 要るもの: DIRECT_URL (本文を読む・候補を書く)、--heartbeat では DATABASE_URL (Job は非保護テーブル)
 */
import { prisma, prismaInternal } from "@/lib/db";
import { findCandidates } from "@/lib/dictionary/candidates";
import { DICTIONARY_SOURCE_LABELS } from "@/lib/dictionary/text";
import { loadNinaCorpus, loadOtherCorpus, saveCandidates } from "@/lib/domain/dictionary-corpus";
import { recordJobRun } from "@/lib/status/jobs";
import { DICTIONARY_CANDIDATES_JOB_KEY, DICTIONARY_CANDIDATES_JOB_NAME } from "@/lib/status/types";

const argv = process.argv.slice(2);
const APPLY = argv.includes("--apply");
const HEARTBEAT = argv.includes("--heartbeat");
const limitArg = argv.indexOf("--limit");
const LIMIT = limitArg >= 0 ? Number(argv[limitArg + 1]) : 200;

/** 週 1 回。3 週 (×3) 成功が無ければ /status が途絶として error にする */
const HEARTBEAT_INTERVAL_SEC = 7 * 86_400;

async function main(): Promise<{ message: string; count: number }> {
  if (HEARTBEAT && (!APPLY || !process.env.DATABASE_URL?.trim())) {
    console.error("--heartbeat は --apply と DATABASE_URL が要る");
    process.exit(1);
  }
  if (!process.env.DIRECT_URL?.trim()) {
    throw new Error("DIRECT_URL が未設定です (prismaInternal が DATABASE_URL に無言でフォールバックする)");
  }
  if (!Number.isFinite(LIMIT) || LIMIT <= 0) throw new Error("--limit は正の数");

  const t0 = Date.now();
  const [nina, others] = await Promise.all([loadNinaCorpus(), loadOtherCorpus()]);
  const ninaChars = nina.reduce((n, d) => n + d.text.length, 0);
  const otherChars = others.reduce((n, d) => n + d.text.length, 0);
  console.log(`本人 ${nina.length} 件 (${ninaChars.toLocaleString()} 字) / 他のメンバー ${others.length} 件 (${otherChars.toLocaleString()} 字) を読んだ (${((Date.now() - t0) / 1000).toFixed(1)} 秒)`);
  if (nina.length === 0) throw new Error("本人の文が 0 件 (DIRECT_URL の接続先かロールを確かめる)");

  const t1 = Date.now();
  const cands = findCandidates(nina, others, { limit: LIMIT });
  console.log(`候補 ${cands.length} 語 (${((Date.now() - t1) / 1000).toFixed(1)} 秒)`);
  for (const c of cands.slice(0, 40)) {
    const src = Object.entries(c.bySource).map(([k, v]) => `${DICTIONARY_SOURCE_LABELS[k as keyof typeof DICTIONARY_SOURCE_LABELS]} ${v}`).join("・");
    console.log(`  ${c.term}\t${c.count} 回 (${src})\t他 ${c.otherCount} (${c.otherMembers} 人)\tはじめて ${c.firstAt?.slice(0, 10) ?? "-"}\t${c.score}`);
  }
  if (!APPLY) {
    console.log("下見のみ。DB には書いていない。--apply で WordCandidate を作り直す");
    return { message: `下見 ${cands.length} 語`, count: 0 };
  }
  const r = await saveCandidates(cands);
  const message = `候補 ${cands.length} 語 (新しく ${r.created} / 数え直し ${r.updated} / 消した ${r.removed})`;
  console.log(message);
  return { message, count: r.created };
}

async function reportHeartbeat(status: "ok" | "error", message: string, count: number, startedAt: number) {
  if (!HEARTBEAT) return;
  try {
    await recordJobRun(DICTIONARY_CANDIDATES_JOB_KEY, {
      status,
      message: message.slice(0, 2000),
      count,
      durationMs: Date.now() - startedAt,
      intervalSec: HEARTBEAT_INTERVAL_SEC,
      name: DICTIONARY_CANDIDATES_JOB_NAME,
    });
  } catch (err) {
    console.error("ハートビートを送れませんでした:", (err as Error).message);
  }
}

const startedAt = Date.now();
main()
  .then((r) => reportHeartbeat("ok", r.message, r.count, startedAt))
  .catch(async (error) => {
    console.error(error);
    await reportHeartbeat("error", String((error as Error)?.message ?? error), 0, startedAt);
    process.exitCode = 1;
  })
  .finally(() => Promise.all([prismaInternal.$disconnect(), prisma.$disconnect()]));
