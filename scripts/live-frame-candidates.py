"""ライブの録画から、衣装がよく見えるコマの候補を出す (docs/live-frames.md)。DB にも外のサービスにも書かない。

  pick   <faces.json> <候補.json> [--start 秒] [--end 秒] [--bucket 秒] [--min 点]
         顔の走査の結果から、本人の体が広く映っていそうな時刻を、区切りごとに 1 つ選ぶ
  grab   <録画> <候補.json> <出力フォルダ> --refs <顔の見本.npz> [--jobs 数]
         候補の前後 0.5 秒を 1080p で見直し、一番よいコマを書き出す (出力フォルダの found.json が結果)。録画は手元のファイルか URL
  sheet  <出力フォルダ> [--cols 7 --rows 3]
         目で見るための一覧画像。**選ぶのは人の目で**: 客席・ほかのメンバー・暗いコマが混ざる
"""
import argparse, json, os
from concurrent.futures import ProcessPoolExecutor

NINA = "cmmtp8vrg0004mo381neyztvn"
W, H = 1920, 1080


def body_score(box, others, sim, width=W, height=H):
    """体が広く映り、前に人が重ならず、端で切れていないほど高い。(点, 顔の高さ)"""
    x1, y1, x2, y2 = box
    h, cx = y2 - y1, (x1 + x2) / 2
    below = max(0, (height - y2) / h)
    blocked = 0.0
    for a1, b1, a2, b2 in others:
        oh, ox = b2 - b1, (a1 + a2) / 2
        if b1 > y2 - 0.3 * h and abs(ox - cx) < 1.6 * h and oh > 0.7 * h:
            blocked = 1.0
        elif abs(ox - cx) < 1.8 * h and oh > 1.15 * h:
            blocked = max(blocked, 0.5)
    side = max(0, min(cx, width - cx)) / h
    score = (min(below / 8.5, 1) ** 0.7) * min(1, min(below, 8.5) * h / 600) * (1 - 0.8 * blocked)
    return score * min(1, side / 1.5) * (0.4 + 0.6 * min(1, max(0, (sim - 0.3) / 0.3)))


def pick(a):
    best = {}
    with open(a.faces) as fp:
        frames = json.load(fp)["frames"]
    for f in frames:
        if not a.start <= f["t"] <= a.end:
            continue
        px = [[n["box"][0] * W, n["box"][1] * H, n["box"][2] * W, n["box"][3] * H] for n in f["faces"]]
        for i, n in enumerate(f["faces"]):
            if n["who"] != NINA or n["sim"] < 0.4 or n["det"] < 0.5 or n["sim"] - (n["runnerUp"] or 0) < 0.05:
                continue
            s = body_score(px[i], px[:i] + px[i + 1:], n["sim"]) * (1 - 0.35 * min(1, n["yaw"] or 0)) * (1 if n["sharp"] > 150 else 0.7)
            k = int(f["t"] // a.bucket)
            if s >= a.min and (k not in best or s > best[k]["s"]):
                best[k] = {"t": f["t"], "s": round(s, 4), "sim": n["sim"], "box": n["box"]}
    with open(a.out, "w") as fp:
        json.dump([best[k] for k in sorted(best)], fp)
    print(f"候補 {len(best)} 件")


def grab_part(job):
    video, cands, out, refs = job
    import importlib.util
    import cv2, numpy as np
    from insightface.app import FaceAnalysis

    spec = importlib.util.spec_from_file_location("evidence", os.path.join(os.path.dirname(os.path.abspath(__file__)), "collect-video-evidence.py"))
    ev = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(ev)
    z = np.load(refs, allow_pickle=True)
    # 却下した顔の見本は、書き出し元によって名前が違う。無ければ使わない
    stored = lambda names, empty: next((z[n] for n in names if n in z.files), empty)
    scorer = ev.Scorer(z["ids"].astype(str), z["matrix"], stored(("negativeIds", "negative_ids"), np.array([], dtype=str)), stored(("negativeMatrix", "negative_matrix"), np.zeros((0, 512), np.float32)))
    cv2.setNumThreads(1)
    app = FaceAnalysis("buffalo_l", allowed_modules=["detection", "recognition"])
    app.prepare(ctx_id=0, det_size=(1280, 1280))
    v = cv2.VideoCapture(video, cv2.CAP_FFMPEG, [cv2.CAP_PROP_OPEN_TIMEOUT_MSEC, 300000, cv2.CAP_PROP_READ_TIMEOUT_MSEC, 90000])
    if not v.isOpened():
        raise SystemExit("録画を開けません")
    found = []
    for c in cands:
        v.set(cv2.CAP_PROP_POS_MSEC, max(0, c["t"] - 0.4) * 1000)
        best = None
        for k in range(25):
            ok, im = v.read()
            if not ok:
                break
            if k % 5:
                continue
            t = v.get(cv2.CAP_PROP_POS_MSEC) / 1000
            height, width = im.shape[:2]
            faces = [(list(map(float, f.bbox)), scorer.predict(f.normed_embedding, NINA)) for f in app.get(im)]
            for i, (b, p) in enumerate(faces):
                if not p or p["predictedEntityId"] != NINA or p["similarity"] < 0.35:
                    continue
                h, cx = b[3] - b[1], (b[0] + b[2]) / 2
                area = im[int(b[3]):int(min(height, b[3] + 6 * h)), int(max(0, cx - 1.3 * h)):int(min(width, cx + 1.3 * h))]
                if min(area.shape[:2], default=0) < 8:
                    continue
                gray = cv2.cvtColor(area, cv2.COLOR_BGR2GRAY)
                sharp = cv2.Laplacian(cv2.resize(gray, (200, 400)), cv2.CV_64F).var()
                s = body_score(b, [o for j, (o, _) in enumerate(faces) if j != i], p["similarity"], width, height)
                s *= (0.6 + 0.4 * min(1, sharp / 250)) * (0.6 + 0.4 * min(1, gray.mean() / 70))
                if best is None or s > best[0]["s"]:
                    box = [b[0] / width, b[1] / height, b[2] / width, b[3] / height]
                    best = ({"atSec": round(t, 2), "s": round(float(s), 4), "sim": round(p["similarity"], 3), "box": box, "file": f"{t:09.2f}.jpg"}, im.copy())
        if best:
            cv2.imwrite(os.path.join(out, best[0]["file"]), best[1], [cv2.IMWRITE_JPEG_QUALITY, 94])
            found.append(best[0])
    return found


def grab(a):
    os.makedirs(a.out, exist_ok=True)
    with open(a.candidates) as fp:
        c = json.load(fp)
    n = max(1, a.jobs)
    parts = [(a.video, c[len(c) * i // n:len(c) * (i + 1) // n], a.out, a.refs) for i in range(n)]
    with ProcessPoolExecutor(n) as pool:
        found = [f for part in pool.map(grab_part, parts) for f in part]
    with open(os.path.join(a.out, "found.json"), "w") as fp:
        json.dump(found, fp, indent=1)
    print(f"{len(found)} 枚 (見失い {len(c) - len(found)})")


def sheet(a):
    from PIL import Image, ImageDraw

    with open(os.path.join(a.dir, "found.json")) as fp:
        found = json.load(fp)
    w, h, n = 230, 330, a.cols * a.rows
    for k in range(0, len(found), n):
        page = Image.new("RGB", (a.cols * w, a.rows * (h + 16)), "white")
        for i, f in enumerate(found[k:k + n]):
            im = Image.open(os.path.join(a.dir, f["file"]))
            x1, y1, x2, y2 = [v * s for v, s in zip(f["box"], (im.width, im.height) * 2)]
            face = y2 - y1
            top, bottom = max(0, y1 - face), min(im.height, y2 + 8.7 * face)
            cw = (bottom - top) * w / h
            left = max(0, min(im.width - cw, (x1 + x2) / 2 - cw / 2))
            im = im.crop((int(left), int(top), int(left + cw), int(bottom)))
            im.thumbnail((w, h))
            x, y = i % a.cols * w, i // a.cols * (h + 16)
            page.paste(im, (x, y + 16))
            ImageDraw.Draw(page).text((x + 3, y + 2), f"{k + i}  {f['atSec']}  sim {f['sim']}", fill="black")
        page.save(os.path.join(a.dir, f"sheet-{k // n:02d}.jpg"), quality=85)
    print(f"{len(found)} 枚")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(required=True)
    q = sub.add_parser("pick")
    q.add_argument("faces"); q.add_argument("out")
    q.add_argument("--start", type=float, default=0); q.add_argument("--end", type=float, default=1e9)
    q.add_argument("--bucket", type=float, default=15); q.add_argument("--min", type=float, default=0.12)
    q.set_defaults(run=pick)
    q = sub.add_parser("grab")
    q.add_argument("video"); q.add_argument("candidates"); q.add_argument("out")
    q.add_argument("--refs", required=True); q.add_argument("--jobs", type=int, default=2)
    q.set_defaults(run=grab)
    q = sub.add_parser("sheet")
    q.add_argument("dir"); q.add_argument("--cols", type=int, default=7); q.add_argument("--rows", type=int, default=3)
    q.set_defaults(run=sheet)
    a = p.parse_args()
    a.run(a)
