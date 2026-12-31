"""ライブの一覧と曲の行に出す絵 (docs/live-thumbs.md) を、切り出した曲の動画から選ぶ。DB にも外のサービスにも書かない。

  pick  <曲の目録.json> <出力フォルダ> --refs <顔の見本.npz> [--every 枚]
        曲ごとに、坂井新奈がいちばんはっきり写っているコマを 1 枚ずつ選び、絵の目録.json と一覧画像を作る
  sheet <絵の目録.json>
        一覧画像だけを作り直す (目録を手で直したあと)

曲の目録は `scripts/live-song-clips.py cut` が作るもの。顔認識ワーカーの環境 (insightface・opencv・Pillow) で動かす。
目録の先頭の 1 枚が、ライブの一覧に出る。違う人・目を閉じた絵が混ざることがあるので、登録する前に一覧画像を見る
"""
import argparse, importlib.util, json, os, re, subprocess

NINA = "cmmtp8vrg0004mo381neyztvn"
W, H = 1920, 1080
# 似ている度合いと 2 位との差。これより下は、ほかのメンバーと取り違える (docs/live-frames.md)
MIN_SIM, MIN_GAP = 0.5, 0.05
# これより低い点の絵は、顔がぼけている・隣の人が主役のもの。その曲は絵なしにする
MIN_SCORE = 0.05
HERE = os.path.dirname(os.path.abspath(__file__))


def crop_rect(box):
    """16:9 のまま顔のまわりに寄せた範囲 (割合)。顔が小さいほど寄せるが、元の幅の 45% より狭くはしない。配信の字幕 (下の 15%) は、顔に掛からない限り外す"""
    x1, y1, x2, y2 = box
    size = min(0.84, max(0.45, (y2 - y1) / 0.32))
    top = (y1 + y2) / 2 - size * 0.42
    if y2 + 0.05 < 0.84:
        top = min(top, 0.84 - size)
    clamp = lambda v: max(0, min(1 - size, v))
    return {"x": round(clamp((x1 + x2) / 2 - size / 2), 4), "y": round(clamp(top), 4), "w": round(size, 4), "h": round(size, 4)}


def eye_open(points):
    """まぶたの開き (縦 / 横)。両目のうち閉じているほう。閉じた目は 0.15 前後、開いた目は 0.25 以上"""
    import numpy as np

    out = []
    for a, b in ((33, 43), (87, 97)):
        eye = points[a:b] - points[a:b].mean(0)
        _, _, axes = np.linalg.svd(eye, full_matrices=False)
        long, short = np.ptp(eye @ axes[0]), np.ptp(eye @ axes[1])
        out.append(float(short / max(long, 1e-6)))
    return min(out)


class Finder:
    def __init__(self, refs, cache=None):
        import numpy as np

        spec = importlib.util.spec_from_file_location("evidence", os.path.join(HERE, "collect-video-evidence.py"))
        ev = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(ev)
        z = np.load(refs, allow_pickle=True)
        stored = lambda names, empty: next((z[n] for n in names if n in z.files), empty)
        unit = lambda m: (m / np.linalg.norm(m, axis=1, keepdims=True)).astype(np.float32) if len(m) else m.astype(np.float32)
        self.scorer = ev.Scorer(z["ids"].astype(str), unit(z["matrix"]), stored(("negativeIds", "negative_ids"), np.array([], dtype=str)), unit(stored(("negativeMatrix", "negative_matrix"), np.zeros((0, 512), np.float32))))
        self.app = ev.create_model("coreml", cache, "coreml") if cache else ev.create_model()
        from insightface.model_zoo import get_model

        folder = os.path.expanduser("~/.insightface/models/buffalo_l")
        self.marks = [get_model(os.path.join(folder, n), providers=["CPUExecutionProvider"]) for n in ("2d106det.onnx", "1k3d68.onnx")]
        for m in self.marks:
            m.prepare(ctx_id=-1)

    def look(self, im):
        """その 1 枚での坂井新奈の写り方。いなければ None"""
        import cv2
        import numpy as np
        from insightface.app.common import Face

        height, width = im.shape[:2]
        boxes, points = self.app.det_model.detect(im, max_num=0, metric="default")
        best = None
        for i, (b, kps) in enumerate(zip(boxes, points)):
            face_h = float(b[3] - b[1]) / height
            if b[4] < 0.6 or face_h < 0.09:
                continue
            f = Face(bbox=b[:4], kps=kps, det_score=b[4])
            self.app.models["recognition"].get(im, f)
            p = self.scorer.predict(f.normed_embedding.astype(np.float32), NINA)
            if not p or p["predictedEntityId"] != NINA or p["similarity"] < MIN_SIM or p["similarity"] - (p["runnerUpSimilarity"] or 0) < MIN_GAP:
                continue
            for m in self.marks:
                m.get(im, f)
            x1, y1, x2, y2 = [int(max(0, v)) for v in b[:4]]
            gray = cv2.cvtColor(im[y1:y2, x1:x2], cv2.COLOR_BGR2GRAY)
            gray = cv2.resize(gray, (160, 200))
            pitch, yaw, _ = [abs(float(v)) for v in f.pose]
            others = max([float(o[3] - o[1]) / height for j, o in enumerate(boxes) if j != i and o[4] > 0.5] or [0])
            got = {
                "box": [round(float(v / s), 4) for v, s in zip(b[:4], (width, height) * 2)],
                "sim": round(float(p["similarity"]), 3), "eye": round(eye_open(f.landmark_2d_106), 3), "yaw": round(yaw), "pitch": round(pitch),
                "sharp": round(float(cv2.Laplacian(gray, cv2.CV_64F).var())), "light": round(float(gray.mean())), "others": round(others / face_h, 2), "n": len(boxes),
            }
            got["score"] = round(rate(got), 4)
            if best is None or got["score"] > best["score"]:
                best = got
        return best


def rate(f):
    """大きく・正面で・目が開いていて・ぶれていないほど高い (0〜1)"""
    up = lambda v, lo, hi: max(0.0, min(1.0, (v - lo) / (hi - lo)))
    x1, y1, x2, y2 = f["box"]
    size = y2 - y1
    fits = 1 if size < 0.55 else 0.5
    edge = up(min(x1, 1 - x2), -0.02, 0.05) * up(y1, -0.02, 0.03)
    return (
        (0.25 + 0.75 * up(size, 0.1, 0.3)) * fits * (0.3 + 0.7 * edge)
        * (0.5 + 0.5 * up(f["sim"], MIN_SIM, 0.68))
        * (0.1 + 0.9 * up(f["eye"], 0.17, 0.27))
        * (1 - 0.7 * up(f["yaw"], 20, 60)) * (1 - 0.6 * up(f["pitch"], 18, 40))
        * (0.25 + 0.75 * up(f["sharp"], 40, 260)) * (0.3 + 0.7 * up(f["light"], 50, 110)) * (1 - 0.4 * up(f["light"], 200, 235))
        * (1 - 0.35 * up(f["others"], 0.9, 1.5))
    )


def key_frames(path, start, end, every):
    """[(ファイルの頭からの秒, 画像)]。キーフレームだけを読むので、1 曲 数秒で済む"""
    import numpy as np

    probe = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-skip_frame", "nokey", "-show_entries", "frame=pts_time", "-of", "csv=p=0", path], capture_output=True, text=True, check=True)
    times = [float(t.strip(",")) for t in probe.stdout.split() if t.strip(",")]
    p = subprocess.Popen(["ffmpeg", "-v", "error", "-skip_frame", "nokey", "-i", path, "-an", "-vf", f"scale={W}:{H}", "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "bgr24", "-"], stdout=subprocess.PIPE)
    for i, t in enumerate(times):
        raw = p.stdout.read(W * H * 3)
        if len(raw) < W * H * 3:
            break
        if start <= t <= end and i % every == 0:
            yield t, np.frombuffer(raw, np.uint8).reshape(H, W, 3)
    p.stdout.close()
    p.wait()


def pick(a):
    import cv2

    with open(a.songs) as fp:
        m = json.load(fp)
    os.makedirs(a.out, exist_ok=True)
    finder, thumbs = Finder(a.refs), []
    for c in m["clips"]:
        best, image = None, None
        path = os.path.join(os.path.dirname(os.path.abspath(a.songs)), c["file"])
        for t, im in key_frames(path, c["headSec"] - c["startSec"], c["endSec"] - c["startSec"], a.every):
            f = finder.look(im)
            if f and (best is None or f["score"] > best["score"]):
                best, image = {**f, "t": t}, im.copy()
        if not best or best["score"] < MIN_SCORE:
            print(f"なし  {c['date']} {c['title']}")
            continue
        name = "-".join(filter(None, (c["date"], c.get("label"), f"{c['position'] + 1:02d}"))).replace("/", "_") + ".jpg"
        cv2.imwrite(os.path.join(a.out, name), image, [cv2.IMWRITE_JPEG_QUALITY, 92])
        thumbs.append({"date": c["date"], "label": c.get("label", ""), "title": c["title"], "position": c["position"], "video": c["video"], "atSec": round(c["startSec"] + best["t"], 2), "file": name, "rect": crop_rect(best["box"]), "score": best["score"]})
        print(f"{best['score']:.2f}  {c['date']} {c['title']}", flush=True)
    thumbs.sort(key=lambda x: -x["score"])
    out = os.path.join(a.out, "絵の目録.json")
    with open(out, "w") as fp:
        json.dump({"live": m["live"], "thumbs": thumbs}, fp, ensure_ascii=False, indent=1)
    make_sheet(out)


def make_sheet(path, cols=5, rows=6):
    from PIL import Image, ImageDraw, ImageFont

    folder = os.path.dirname(os.path.abspath(path))
    with open(path) as fp:
        thumbs = [t for t in json.load(fp)["thumbs"] if "file" in t]  # 写真の行は並べない
    for old in os.listdir(folder):
        if re.fullmatch(r"一覧-\d+\.jpg", old):
            os.remove(os.path.join(folder, old))
    try:
        font = ImageFont.truetype("/System/Library/Fonts/ヒラギノ角ゴシック W3.ttc", 13)
    except OSError:
        font = ImageFont.load_default()
    w, h, n = 384, 216, cols * rows
    for k in range(0, len(thumbs), n):
        page = Image.new("RGB", (cols * w, rows * (h + 20)), "white")
        for i, t in enumerate(thumbs[k:k + n]):
            im = Image.open(os.path.join(folder, t["file"]))
            r = t["rect"]
            im = im.crop((int(r["x"] * im.width), int(r["y"] * im.height), int((r["x"] + r["w"]) * im.width), int((r["y"] + r["h"]) * im.height))).resize((w - 4, h))
            x, y = i % cols * w, i // cols * (h + 20)
            page.paste(im, (x, y + 20))
            ImageDraw.Draw(page).text((x + 3, y + 2), f"{k + i + 1}  {t['score']:.2f}  {t['date'][5:]} {t['title']}", fill="black", font=font)
        page.save(os.path.join(folder, f"一覧-{k // n + 1}.jpg"), quality=85)
    print(f"{len(thumbs)} 枚 → {path}")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(required=True)
    q = sub.add_parser("pick")
    q.add_argument("songs"); q.add_argument("out")
    q.add_argument("--refs", required=True); q.add_argument("--every", type=int, default=1)
    q.set_defaults(run=pick)
    q = sub.add_parser("sheet")
    q.add_argument("manifest")
    q.set_defaults(run=lambda a: make_sheet(a.manifest))
    a = p.parse_args()
    a.run(a)
