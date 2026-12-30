"""ライブの全編の録画を、1 曲ずつの動画に切る (docs/live-songs.md)。DB にも外のサービスにも書かない。

  read  <録画> <曲名.json> <作業フォルダ>
        配信の画面の下に出る曲名の札と歌詞を読み (macOS の文字認識。無料)、音の立ち上がりと合わせて
        曲ごとの頭と終わりを決める → auto.json。曲名.json は、セトリの順の曲名の配列
  look  <作業フォルダ> [--fix 直し.json]
        頭と終わりのまわりの音の絵を並べる → look-*.png。**目と耳で確かめるのは人**
  plan  <作業フォルダ> [--cuts 手で切った境目.json] [--fix 直し.json]
        切る範囲を決める → plan.json。手で切った境目 (秒の配列) があれば、早いほう・遅いほうに広げて欠けないようにする
  cut   <録画> <作業フォルダ> <出力フォルダ> --live <Live の id> --video <録画のアセットの id> --date YYYY-MM-DD
        1080p 軽め (4 Mbps) に作り直して書き出す → 出力フォルダと目録.json (pnpm cli:live-songs に渡す)

直し.json は {"曲名": {"head": 秒, "end": 秒, "cut": 秒, "check": true/false}}。秒はどれも録画の頭から。要るものだけ書く
"""
import argparse, bisect, difflib, json, os, re, shutil, subprocess, time, unicodedata, wave
from concurrent.futures import ThreadPoolExecutor
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
NEAR = 60  # 手で切った境目を、自動の境目と同じ所とみなす幅 (秒)
TAIL = 2  # 次の曲の頭の境目より後ろに残す秒
LEAD_MAX = 420  # 曲の前をこれより長くは残さない (アンコール待ち)


def load(path):
    with open(path) as fp:
        return json.load(fp)


def save(path, data):
    with open(path, "w") as fp:
        json.dump(data, fp, ensure_ascii=False, indent=1)


def norm(s):
    return re.sub(r"[\s…・.,、。!！?？&＆「」()（）]", "", unicodedata.normalize("NFKC", s)).lower()


def numbered(songs):
    """同じ曲を 2 回披露した公演は、2 回目を「曲名#2」と呼び分ける (直し.json もこの名前で書く)"""
    return [f"{s}#{n}" if (n := songs[: i + 1].count(s)) > 1 else s for i, s in enumerate(songs)]


def plain(s):
    return re.sub(r"#\d+$", "", s)


# --- 曲名の札を読む ---------------------------------------------------------


def strips(video, out):
    """キーフレーム (2 秒おき) の下の帯だけを画像にする。名前は録画の頭からのミリ秒"""
    os.makedirs(out, exist_ok=True)
    vf = "scale=1280:720,crop=1280:144:0:576,settb=1/1000"
    subprocess.run(["nice", "ffmpeg", "-v", "error", "-y", "-skip_frame", "nokey", "-i", video, "-an", "-vf", vf, "-enc_time_base", "1:1000",
                    "-fps_mode", "passthrough", "-frame_pts", "1", "-q:v", "4", out + "/%09d.jpg"], check=True)


class Captions:
    def __init__(self, work, songs):
        self.work, self.songs, self.dir, self.path = work, songs, work + "/cap", work + "/titles.json"
        self.read = load(self.path) if os.path.exists(self.path) else {}
        self.files = sorted(f for f in os.listdir(self.dir) if f.endswith(".jpg"))
        self.ocr_bin = work + "/ocr"
        if not os.path.exists(self.ocr_bin):
            subprocess.run(["swiftc", "-O", HERE + "/live-song-ocr.swift", "-o", self.ocr_bin], check=True)

    def ocr(self, files):
        todo = [f for f in files if f not in self.read]
        if not todo:
            return
        tmp = self.work + "/tmp"
        shutil.rmtree(tmp, ignore_errors=True)
        os.makedirs(tmp)
        for f in todo:
            os.link(f"{self.dir}/{f}", f"{tmp}/{f}")
        t = time.time()
        subprocess.run([self.ocr_bin, tmp, tmp + ".jsonl", "4"], check=True)
        with open(tmp + ".jsonl") as fp:
            for x in map(json.loads, fp):
                self.read[x["f"]] = [[round(b["b"][0], 3), round(b["b"][1], 3), b["t"]] for b in x["r"]]
        save(self.path, self.read)
        print(f"文字を読んだ {len(todo)} 枚 {time.time() - t:.0f} 秒", flush=True)

    def label(self, f):
        """その時刻の曲の番号。札は読めないが左下に歌詞がある (曲の中) なら -1、どちらも無ければ None"""
        best = (0, None)
        for x, y, t in self.read.get(f, []):
            n = norm(t)
            if len(n) < 2 or not (x > 0.6 or 0.25 < x < 0.6):
                continue
            for i, s in enumerate(self.songs):
                m = norm(plain(s))
                r = difflib.SequenceMatcher(None, n, m[: max(len(n), 3)] if len(n) >= 5 and x > 0.6 else m).ratio()
                if r > best[0]:
                    best = (r, i)
        if best[0] >= 0.75:
            return best[1]
        lyric = any(x < 0.12 and y > 0.45 and len(norm(t)) >= 3 for x, y, t in self.read.get(f, []))
        return -1 if lyric else None

    def spans(self):
        names = [plain(s) for s in self.songs]
        times = {i: [k for k, t in enumerate(names) if t == s] for i, s in enumerate(names)}
        return spans([(int(f[:9]) / 1000, self.label(f)) for f in sorted(self.read)], times)

    def run(self):
        """10 秒おきに読み、変わり目のまわりだけ 2 秒おきに読み足す"""
        self.ocr(self.files[::5])
        sec = lambda f: int(f[:9]) / 1000
        for back in (12, 24, 60):
            sp = self.spans()
            ks, want = sorted(sp), set()
            for n, k in enumerate(ks):
                a, z = sp[k]
                lo = max(a - back, sp[ks[n - 1]][1] if n else 0)
                want |= {f for f in self.files if lo <= sec(f) <= a or z <= sec(f) <= z + 12}
            self.ocr(sorted(want))
        return self.spans()


def spans(labels, times={}):
    """[(秒, 曲の番号)] → 曲ごとの札の (最初, 最後)。順番どおりの並びだけを信じる。times は、2 回披露した曲の番号の組"""
    seen, sung = {}, [t for t, l in labels if l is not None]
    for t, l in labels:
        if l is not None and l >= 0:
            seen.setdefault(l, []).append(t)
    res = {}
    for l, ts in seen.items():
        groups = [[ts[0]]]
        for t in ts[1:]:
            gap = t - groups[-1][-1]
            same = gap <= 60 or (gap <= 200 and sum(groups[-1][-1] < q < t for q in sung) >= gap / 20)
            groups[-1].append(t) if same else groups.append([t])
        same = times.get(l, [l])
        for k, g in zip(same, sorted(sorted(groups, key=len)[-len(same) :])):
            res[k] = [g[0], g[-1], len(g)]
    # 番号の順に並ばない読み違い (1〜2 枚だけ) を捨てる
    ks = sorted(res)
    res = {k: v for k, v in res.items() if all((res[q][0] < v[0]) == (q < k) for q in ks if q != k and res[q][2] > v[2])}
    ks = sorted(res)
    for n, k in enumerate(ks):  # 歌詞が続いている間は同じ曲
        lo = res[ks[n - 1]][1] if n else 0
        hi = res[ks[n + 1]][0] if n + 1 < len(ks) else 1e9
        near = [t for t in sung if lo < t < hi]
        for t in reversed([t for t in near if t < res[k][0]]):
            if res[k][0] - t <= 16:
                res[k][0] = t
        for t in [t for t in near if t > res[k][1]]:
            if t - res[k][1] <= 30:
                res[k][1] = t
    return {k: (v[0], v[1]) for k, v in res.items() if v[1] - v[0] > 30}


# --- 音から頭と終わりを決める -------------------------------------------------


def smooth(v, n):
    return np.convolve(v, np.ones(n) / n, "same")


def envelope(path):
    """低音と中音の強さ (dB、0.1 秒ごと)"""
    w = wave.open(path)
    sr = w.getframerate()
    x = np.frombuffer(w.readframes(w.getnframes()), np.int16).astype(np.float32) / 32768
    n, h = 2048, sr // 10
    k, win, fr = (len(x) - n) // h, np.hanning(n).astype(np.float32), np.fft.rfftfreq(n, 1 / sr)
    low, mid, L, M = (fr > 35) & (fr < 160), (fr >= 160) & (fr < 3500), [], []
    for a in range(0, k, 2000):
        ix = np.arange(a, min(k, a + 2000))[:, None] * h + np.arange(n)
        S = np.abs(np.fft.rfft(x[ix] * win, axis=1)) ** 2
        L.append(S[:, low].sum(1))
        M.append(S[:, mid].sum(1))
    return 10 * np.log10(np.concatenate(L) + 1e-6), 10 * np.log10(np.concatenate(M) + 1e-6)


def decide(sp, low, mid):
    """曲ごとに cut (前の曲が終わった静かな所)・head (曲の頭)・end (曲の終わり) と、それぞれの自信"""
    ks = sorted(sp)
    P = 10 * np.log10(10 ** (low / 10) + 10 ** (mid / 10))
    L, S, out = smooth(P, 5), smooth(P, 10), {}
    for n, k in enumerate(ks):
        a, z = sp[k]
        body = np.median(L[int(a * 10) : int(z * 10)])
        c = np.arange(max(int((a - 12) * 10), int((sp[ks[n - 1]][1] + 1) * 10) if n else 0), int((a + 1) * 10))
        rise = np.array([P[t + 1 : t + 16].mean() - P[max(0, t - 15) : t].mean() for t in c])
        i = int(np.argmax(rise))
        clear = bool(rise[i] >= 6)
        nx = sp[ks[n + 1]][0] if n + 1 < len(ks) else z + 60
        t, lim = int(z * 10), min(len(L) - 11, int(min(nx - 1, z + 25) * 10))
        while t < lim and L[t : t + 10].max() > body - 10:
            t += 1
        out[k] = dict(head=c[i] / 10 if clear else a - 3, clear=clear, end=t / 10, endok=t < lim, card=a, last=z)
    for x, y in zip([None] + ks, ks):
        if x is None:
            out[y]["cut"] = out[y]["head"] - 1
            continue
        s, hi = out[x]["end"], out[y]["head"]
        q = np.arange(int(s * 10), max(int(s * 10) + 1, int(min(s + 15, hi) * 10)))
        out[y]["cut"] = q[int(np.argmin(S[q]))] / 10
    return out


def read(a):
    os.makedirs(a.work, exist_ok=True)
    songs = numbered(load(a.songs))
    wav = a.work + "/audio.wav"
    with ThreadPoolExecutor(2) as pool:
        jobs = []
        if not os.path.exists(wav):
            jobs.append(pool.submit(subprocess.run, ["nice", "ffmpeg", "-v", "error", "-y", "-i", a.video, "-vn", "-ac", "1", "-ar", "16000", wav], check=True))
        if not os.path.isdir(a.work + "/cap"):
            jobs.append(pool.submit(strips, a.video, a.work + "/cap"))
        for j in jobs:
            j.result()
    sp = Captions(a.work, songs).run()
    low, mid = envelope(wav)
    got = decide({k: v for k, v in sp.items() if v[1] < len(low) / 10 - 30}, low, mid)
    save(a.work + "/auto.json", {songs[k]: {n: (v if isinstance(v, bool) else float(v)) for n, v in d.items()} for k, d in got.items()})
    save(a.work + "/songs.json", songs)
    for k in sorted(got):
        d = got[k]
        print(f"{k + 1:2} 前の曲の終わり {hms(d['cut'])} 頭 {hms(d['head'])}{'' if d['clear'] else ' ?'} 終 {hms(d['end'])}{'' if d['endok'] else ' ?'} {songs[k]}")
    print("見つからない曲:", [s for i, s in enumerate(songs) if i not in got])


def hms(s):
    return f"{int(s // 3600)}:{int(s // 60 % 60):02d}:{s % 60:04.1f}"


# --- 目で確かめる -----------------------------------------------------------


def marks(work, fix):
    auto, fixes = load(work + "/auto.json"), load(fix) if fix else {}
    unknown = set(fixes) - set(load(work + "/songs.json"))
    if unknown:
        raise SystemExit(f"直しの曲名がセトリにありません: {unknown}")
    return {s: {**auto.get(s, {}), **fixes.get(s, {})} for s in load(work + "/songs.json")}


def look(a):
    from PIL import Image, ImageDraw, ImageFont

    w = wave.open(a.work + "/audio.wav")
    sr, font = w.getframerate(), ImageFont.truetype("/System/Library/Fonts/ヒラギノ角ゴシック W3.ttc", 14)

    def spectrogram(t0, t1, width, height):
        w.setpos(int(max(0, t0) * sr))
        x = np.frombuffer(w.readframes(int((t1 - t0) * sr)), np.int16) / 32768
        ix = np.linspace(0, len(x) - 1024, width).astype(int)[:, None] + np.arange(1024)
        S = 20 * np.log10(np.abs(np.fft.rfft(x[ix] * np.hanning(1024), axis=1)) + 1e-4)[:, 2:300]
        return Image.fromarray((np.clip((S + 45) / 80, 0, 1).T[::-1] * 255).astype(np.uint8)).resize((width, height)).convert("RGB")

    rows = [(s, m) for s, m in marks(a.work, a.fix).items() if "head" in m]
    for page in range(0, len(rows), 7):
        pic = Image.new("RGB", (1640, 7 * 170), "white")
        d = ImageDraw.Draw(pic)
        for i, (s, m) in enumerate(rows[page : page + 7]):
            y = i * 170
            for x0, at, width, before, name in ((0, m["head"], 1000, 25, "頭"), (1020, m["end"], 620, 16, "終わり")):
                scale = 20
                pic.paste(spectrogram(at - before, at - before + width / scale, width, 130), (x0, y + 20))
                d.text((x0 + 2, y + 1), f"{s} {name} {hms(at)}", fill="black", font=font)
                d.line([x0 + before * scale, y + 20, x0 + before * scale, y + 150], fill="red", width=2)
                for t in range(0, width // scale, 5):
                    d.text((x0 + t * scale, y + 151), f"{t - before:+d}", fill="black")
        pic.save(f"{a.work}/look-{page // 7 + 1}.png")
    print(f"{a.work}/look-1.png から見る。赤い線が、頭と終わり")


# --- 切る -------------------------------------------------------------------


def plan(a):
    m = marks(a.work, a.fix)
    lost = [s for s, v in m.items() if not {"cut", "head", "end"} <= set(v)]
    if lost:
        raise SystemExit(f"決まっていない曲があります。直し.json に cut・head・end を書いてください: {lost}")
    hand, songs, out = sorted(load(a.cuts)) if a.cuts else [], list(m), []
    fixes = load(a.fix) if a.fix else {}

    def edges(s):
        """曲の前の境目の (早いほう, 遅いほう)"""
        cut = m[s]["cut"]
        if "cut" in fixes.get(s, {}) or not hand:
            return cut, cut
        i = bisect.bisect(hand, cut)
        near = min(hand[max(0, i - 1) : i + 1], key=lambda h: abs(h - cut))
        return (min(cut, near), max(cut, near)) if abs(near - cut) <= NEAR and near < m[s]["head"] else (cut, cut)

    for i, s in enumerate(songs):
        v = m[s]
        start = max(0, min(edges(s)[0], v["head"] - 2), v["head"] - LEAD_MAX)
        nxt = edges(songs[i + 1])[1] if i + 1 < len(songs) else None
        # 次の曲の前が長く空く (アンコール待ち) なら、次の境目まで残さない
        stop = nxt + TAIL if nxt is not None and nxt - v["end"] <= NEAR else v["end"] + 10
        out.append(dict(position=i, title=plain(s), startSec=round(start, 2), headSec=round(v["head"], 2), endSec=round(v["end"], 2), stopSec=round(max(stop, v["end"] + TAIL), 2),
                        unsure=v.get("check", not (v.get("clear", True) and v.get("endok", True)))))
    save(a.work + "/plan.json", out)
    for c in out:
        print(f"{c['position'] + 1:2} {hms(c['startSec'])} 頭 +{c['headSec'] - c['startSec']:5.1f} 曲 {c['endSec'] - c['headSec']:5.1f} 秒 後ろ {c['stopSec'] - c['endSec']:4.1f}{' 要確認' if c['unsure'] else ''} {c['title']}")
    total = sum(c["stopSec"] - c["startSec"] for c in out)
    print(f"{len(out)} 曲 {total / 60:.1f} 分 およそ {total * 4.18e6 / 8 / 1e9:.2f} GB")


def cut(a):
    os.makedirs(a.out, exist_ok=True)
    clips, t0 = [], time.time()
    for c in load(a.work + "/plan.json"):
        # 範囲を名前に入れる: 直してから切り直したときに、前の範囲のファイルを使い回さない
        name = f"{a.date}{a.label and '-' + a.label}-{c['position'] + 1:02d}-{c['startSec']:.2f}-{c['stopSec']:.2f}.mp4"
        path = f"{a.out}/{name}"
        if not os.path.exists(path):
            t = time.time()
            # -a53cc 0: 録画に入っている字幕データを、Mac のエンコーダが壊して書き、先頭のコマが読めなくなるのを防ぐ
            subprocess.run(["nice", "-n", "10", "ffmpeg", "-hwaccel", "videotoolbox", "-v", "error", "-y", "-ss", str(c["startSec"]), "-t", str(round(c["stopSec"] - c["startSec"], 2)),
                            "-i", a.video, "-map", "0:v:0", "-map", "0:a:0", "-map_metadata", "-1", "-c:v", "h264_videotoolbox", "-a53cc", "0", "-b:v", "4000k", "-maxrate", "6000k",
                            "-bufsize", "9000k", "-g", "60", "-profile:v", "high", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", path + ".part.mp4"], check=True)
            os.rename(path + ".part.mp4", path)
            print(f"{name} {os.path.getsize(path) / 1e6:.0f} MB {time.time() - t:.0f} 秒 {c['title']}", flush=True)
        clips.append(dict(date=a.date, label=a.label, position=c["position"], title=c["title"], video=a.asset, file=name, startSec=c["startSec"], headSec=c["headSec"], endSec=c["endSec"], unsure=c["unsure"]))
    save(f"{a.out}/目録.json", dict(live=a.live, clips=clips))
    print(f"終わり {time.time() - t0:.0f} 秒 {a.out}/目録.json")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("read")
    s.add_argument("video"), s.add_argument("songs"), s.add_argument("work")
    s = sub.add_parser("look")
    s.add_argument("work"), s.add_argument("--fix")
    s = sub.add_parser("plan")
    s.add_argument("work"), s.add_argument("--cuts"), s.add_argument("--fix")
    s = sub.add_parser("cut")
    s.add_argument("video"), s.add_argument("work"), s.add_argument("out"), s.add_argument("--live", required=True), s.add_argument("--video", dest="asset", required=True)
    s.add_argument("--date", required=True), s.add_argument("--label", default="")
    a = p.parse_args()
    {"read": read, "look": look, "plan": plan, "cut": cut}[a.cmd](a)


if __name__ == "__main__":
    main()
