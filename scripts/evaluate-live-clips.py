#!/usr/bin/env python3
"""ユーザーがライブ映像から手で切ったクリップを正解に、場面の候補を評価する（オフライン）。

DB・Drive・API には触れない。元動画と参照 NPZ をローカルで受け取り、
`video-scene-worker.py` と同じ顔走査・構図・無音・`make_plan` で候補区間を出し、
クリップの区間をどれだけ覆えたかを数える。画像・動画は生成しない。

  # 1. 候補区間を出す（顔走査は 60 秒区間ごとに途中保存。中断しても続きから）
  /path/to/omokage/.venv/bin/python scripts/evaluate-live-clips.py plan \
      --source <元動画.mp4> --refs <refs-full.npz> --out reports/video-evidence/live-clips/<group> \
      [--provider coreml]

  # 2. クリップと突き合わせる
  python3 scripts/evaluate-live-clips.py score \
      --intervals reports/video-evidence/live-clips/intervals.jsonl \
      --plans reports/video-evidence/live-clips --output reports/video-evidence/live-clips/score.json

クリップが無い区間は「坂井新奈がいない」とは限らない（全部を切ったわけではない）。
したがって誤検出は数えず、取りこぼしと、候補が動画のどれだけを占めるか（確認の手間）を出す。
"""
import argparse
import importlib.util
import json
import os
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, HERE / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def use_coreml(evidence, cache_root):
    """analyze_source の FaceAnalysis を、#452 の評価で CPU と照合済みの CoreML 版に差し替える。

    本番ワーカーは CPU 1 スレッド。CoreML でも 44 本・9,204 顔で検出の不一致 0、
    類似度の最大差 0.00082 だった（docs/video-evidence-evaluation.md）。
    """
    import insightface.app

    original = insightface.app.FaceAnalysis

    class CoreMLFaceAnalysis:
        def __init__(self, *args, **kwargs):
            insightface.app.FaceAnalysis = original
            try:
                self.model = evidence.create_model("coreml", cache_root, "coreml")
            finally:
                insightface.app.FaceAnalysis = CoreMLFaceAnalysis

        def prepare(self, *args, **kwargs):
            # 作成時に準備済み。ctx_id=-1 で prepare し直すと CPU に戻るので呼ばない
            pass

        def get(self, image):
            return self.model.get(image)

    insightface.app.FaceAnalysis = CoreMLFaceAnalysis


def cmd_plan(args):
    worker = load("video_scene_worker", "video-scene-worker.py")
    trial = worker.load_trial()
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=True, mode=0o700)
    checkpoint = out / "checkpoint"
    checkpoint.mkdir(exist_ok=True, mode=0o700)
    if args.provider == "coreml":
        use_coreml(worker.load_evidence(), out / "coreml-cache")

    started = time.monotonic()
    meta = worker.cached_json(checkpoint / "faces.json", lambda: worker.analyze_source(args.source, args.refs, checkpoint))
    print(f"faces done {time.monotonic() - started:.0f}s", flush=True)
    desc, cuts, _ = trial.descriptors(args.source, meta, compact=True)
    print(f"descriptors done {time.monotonic() - started:.0f}s", flush=True)
    pauses = worker.cached_json(checkpoint / "pauses.json", lambda: trial.silence_points(args.source, meta["duration"]))
    plan = trial.make_plan(meta, desc, cuts, pauses)
    result = {
        "analysisVersion": worker.ANALYSIS_VERSION,
        "provider": args.provider,
        "source": str(args.source.name),
        "sourceSha256": worker.digest(args.source) if args.hash_source else None,
        "refsSha256": worker.digest(args.refs),
        "singleHit": {"sim": trial.SINGLE_HIT_SIM, "det": trial.SINGLE_HIT_DET},
        "duration": meta["duration"],
        "step": meta["step"],
        "short": plan["short"],
        "clips": [{"start": c["start"], "end": c["end"]} for c in plan["clips"]],
        "shots": [{"t": s["t"], "score": s["score"]} for s in plan["shots"]],
        "elapsedSec": round(time.monotonic() - started, 1),
    }
    (out / "plan.json").write_text(json.dumps(result, ensure_ascii=False))
    print(f"plan: {len(result['clips'])} 区間 / {result['elapsedSec']}s", flush=True)


def union(intervals):
    merged = []
    for s, e in sorted(intervals):
        if merged and s <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], e)
        else:
            merged.append([s, e])
    return merged


def overlap(s, e, merged):
    return sum(max(0.0, min(e, b) - max(s, a)) for a, b in merged)


def wilson(k, n, z=1.96):
    if not n:
        return None
    p = k / n
    d = 1 + z * z / n
    c = p + z * z / (2 * n)
    r = z * ((p * (1 - p) / n + z * z / (4 * n * n)) ** .5)
    return [round((c - r) / d, 4), round((c + r) / d, 4)]


def cmd_score(args):
    rows = [json.loads(line) for line in args.intervals.read_text().splitlines() if line.strip()]
    groups = {}
    for r in rows:
        groups.setdefault(r["group"], []).append(r)
    report = {"groups": {}, "note": "クリップの無い区間は非登場と限らないので、誤検出は数えない"}
    total = {"clips": 0, "any": 0, "half": 0, "full": 0, "clipSec": 0.0, "coveredSec": 0.0}
    for group, clips in sorted(groups.items()):
        plan_path = args.plans / group / "plan.json"
        if not plan_path.is_file():
            report["groups"][group] = {"status": "plan なし"}
            continue
        plan = json.loads(plan_path.read_text())
        merged = union([(c["start"], c["end"]) for c in plan["clips"]])
        duration = plan["duration"]
        candidate_sec = sum(b - a for a, b in merged)
        stats = {"clips": 0, "any": 0, "half": 0, "full": 0, "clipSec": 0.0, "coveredSec": 0.0}
        missed = []
        for c in clips:
            s, e = c["startSec"], min(c["endSec"], duration)
            length = max(e - s, 1e-6)
            got = overlap(s, e, merged)
            ratio = got / length
            stats["clips"] += 1
            stats["clipSec"] += length
            stats["coveredSec"] += got
            stats["any"] += ratio > 0
            stats["half"] += ratio >= .5
            stats["full"] += ratio >= .999
            if ratio < .5:
                missed.append({"clip": c["clipName"], "start": s, "end": e, "covered": round(ratio, 3)})
        for k in total:
            total[k] += stats[k]
        coverage = candidate_sec / duration
        report["groups"][group] = {
            "duration": round(duration, 1),
            "candidateScenes": len(plan["clips"]),
            "candidateSec": round(candidate_sec, 1),
            # 候補が動画に占める割合。ランダムに同じ量を置いた場合の期待被覆率でもある
            "candidateShareOfVideo": round(coverage, 4),
            "clips": stats["clips"],
            "recallAnyOverlap": round(stats["any"] / stats["clips"], 4),
            "recallHalfCovered": round(stats["half"] / stats["clips"], 4),
            "recallHalfCoveredWilson95": wilson(stats["half"], stats["clips"]),
            "recallFullyCovered": round(stats["full"] / stats["clips"], 4),
            "clipSecondsCovered": round(stats["coveredSec"] / stats["clipSec"], 4),
            "liftOverRandom": round((stats["coveredSec"] / stats["clipSec"]) / coverage, 2) if coverage else None,
            "elapsedSec": plan.get("elapsedSec"),
            "provider": plan.get("provider"),
            "missedHalf": missed,
        }
    if total["clips"]:
        report["total"] = {
            "clips": total["clips"],
            "recallAnyOverlap": round(total["any"] / total["clips"], 4),
            "recallHalfCovered": round(total["half"] / total["clips"], 4),
            "recallFullyCovered": round(total["full"] / total["clips"], 4),
            "clipSecondsCovered": round(total["coveredSec"] / total["clipSec"], 4),
        }
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2))
    for group, g in report["groups"].items():
        if "clips" not in g:
            print(group, g)
            continue
        print(f"{group}: クリップ {g['clips']} / 半分以上覆った {g['recallHalfCovered']:.1%} / 少しでも重なる {g['recallAnyOverlap']:.1%} "
              f"/ クリップ秒の被覆 {g['clipSecondsCovered']:.1%} / 候補 {g['candidateScenes']} 件で動画の {g['candidateShareOfVideo']:.1%} "
              f"(ランダム比 {g['liftOverRandom']}x)")
    if "total" in report:
        print("total", report["total"])


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("plan")
    p.add_argument("--source", type=Path, required=True)
    p.add_argument("--refs", type=Path, required=True)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--provider", choices=("cpu", "coreml"), default="coreml")
    p.add_argument("--hash-source", action="store_true", help="元動画の SHA-256 を記録する（数 GB を読み直す）")
    s = sub.add_parser("score")
    s.add_argument("--intervals", type=Path, required=True)
    s.add_argument("--plans", type=Path, required=True)
    s.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    os.umask(0o077)
    cmd_plan(args) if args.command == "plan" else cmd_score(args)


if __name__ == "__main__":
    sys.exit(main())
