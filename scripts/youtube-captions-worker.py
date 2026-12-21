#!/usr/bin/env python3
"""
YouTube の字幕ワーカー (sakura の cron で 1 時間おき)。

1. Akashic に「字幕がまだの YouTube 動画」を聞く (GET /api/v1/captions/youtube)
2. yt-dlp で字幕の JSON (json3) だけを取る。動画は落とさない (1 本数百 KB。終わったら消す)
   手動の日本語字幕 → youtube、無ければ日本語の自動字幕 (ja-orig、元の言語が日本語なら ja) → youtube_auto。機械翻訳は使わない
3. 字幕を送る (POST)。取れなければ理由を送る (サーバーが 14 日のあいだ 1 日おきに試し直す)
4. /status にハートビート (youtube-captions.worker)

sakura の素の IP は YouTube に bot 扱いされるので、yt-dlp は Mullvad の netns の SOCKS (YT_PROXY) を通す。
Python 3.8 の標準ライブラリだけで動く。設定は環境変数 (~/youtube-captions/env を cron が読む):
  AKASHIC_URL      例 https://akashic.sekai-nina.com
  AKASHIC_API_KEY  caption_worker だけのキー (pnpm cli:keygen <email> youtube-captions caption_worker)
  YT_PROXY         例 socks5h://10.200.200.2:1080 (空なら直接)
  BATCH            1 回に取る本数 (既定 10)

YouTube は続けて叩くと 429・bot 扱いになり、同じ IP の YouTube のアーカイブ (bot の youtube_watch) まで巻き込むので、
1 本ごとに PAUSE 秒あけ、一時的な失敗が STOP_AFTER 回続いたらその回はやめる。
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

BASE = os.environ.get("AKASHIC_URL", "").rstrip("/")
KEY = os.environ.get("AKASHIC_API_KEY", "")
PROXY = os.environ.get("YT_PROXY", "")
BATCH = int(os.environ.get("BATCH", "10"))
PAUSE = float(os.environ.get("PAUSE", "5"))
STOP_AFTER = 5
JOB = "youtube-captions.worker"
UA = "akashic-youtube-captions/1.0"


def api(method, path, body=None):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(
        BASE + path,
        data=data,
        method=method,
        headers={"Authorization": "Bearer " + KEY, "Content-Type": "application/json", "User-Agent": UA},
    )
    with urllib.request.urlopen(req, timeout=60) as res:
        return json.loads(res.read().decode("utf-8"))


def ytdlp(args, timeout):
    cmd = ["yt-dlp", "--no-warnings", "--skip-download"] + (["--proxy", PROXY] if PROXY else []) + args
    return subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True, timeout=timeout)


def pick_track(info):
    """(source, lang, auto) か None"""
    manual = [k for k in (info.get("subtitles") or {}) if k == "ja" or k.startswith("ja-")]
    auto = list((info.get("automatic_captions") or {}).keys())
    if manual:
        return ("youtube", "ja" if "ja" in manual else manual[0], False)
    if "ja-orig" in auto:
        return ("youtube_auto", "ja-orig", True)
    if "ja" in auto and info.get("language") == "ja":
        return ("youtube_auto", "ja", True)
    return None


def fetch(video_id):
    """送る中身 ({source, json3} か {error})。一時的な失敗 (通信) は None"""
    url = "https://www.youtube.com/watch?v=" + video_id
    p = ytdlp(["-J", url], 120)
    if p.returncode != 0:
        last = (p.stderr.strip().splitlines() or ["?"])[-1]
        if "Private video" in last or "unavailable" in last or "removed" in last:
            return {"error": ("動画が見られない: " + last)[:500]}
        if "not a bot" in last or "timed out" in last or "Connection" in last:
            print("一時的な失敗 (次の回に):", video_id, last[:200])
            return None
        return {"error": ("情報を取れなかった: " + last)[:500]}
    track = pick_track(json.loads(p.stdout))
    if not track:
        return {"error": "YouTube に日本語の字幕が無い"}
    source, lang, auto = track
    tmp = tempfile.mkdtemp(prefix="yt-caption-")
    try:
        p = ytdlp(
            ["--write-auto-subs" if auto else "--write-subs", "--sub-langs", lang, "--sub-format", "json3",
             "-o", os.path.join(tmp, "%(id)s.%(ext)s"), url],
            180,
        )
        files = [f for f in os.listdir(tmp) if f.endswith(".json3")]
        if not files:
            last = (p.stderr.strip().splitlines() or ["?"])[-1]
            print("字幕を落とせなかった (次の回に):", video_id, last[:200])
            return None
        with open(os.path.join(tmp, files[0]), encoding="utf-8") as f:
            return {"source": source, "json3": json.load(f)}
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def heartbeat(status, message, count, started):
    try:
        api("POST", "/api/v1/jobs/%s/runs" % JOB, {
            "status": status, "message": message[:2000], "count": count,
            "durationMs": int((time.time() - started) * 1000), "intervalSec": 3600, "name": "YouTube の字幕",
        })
    except Exception as e:  # noqa: BLE001 — 報告できないだけ
        print("ハートビートを送れなかった:", e)


def main():
    if not BASE or not KEY:
        print("AKASHIC_URL と AKASHIC_API_KEY が要ります", file=sys.stderr)
        return 1
    started = time.time()
    try:
        videos = api("GET", "/api/v1/captions/youtube?limit=%d" % BATCH)["videos"]
    except Exception as e:  # noqa: BLE001
        print("待ち行列を取れなかった:", e)
        heartbeat("error", "待ち行列を取れなかった: %s" % e, 0, started)
        return 1
    got = failed = later = streak = 0
    for i, v in enumerate(videos):
        if streak >= STOP_AFTER:
            later += len(videos) - i
            print("一時的な失敗が %d 回続いたので、この回はやめる" % streak)
            break
        if i:
            time.sleep(PAUSE)
        vid = v["youtubeId"]
        try:
            body = fetch(vid)
        except subprocess.TimeoutExpired:
            body = None
        if body is None:
            later += 1
            streak += 1
            continue
        streak = 0
        body["youtubeId"] = vid
        try:
            res = api("POST", "/api/v1/captions/youtube", body)
        except urllib.error.HTTPError as e:
            print("送れなかった:", vid, e.code, e.read()[:200])
            later += 1
            continue
        if "error" in body:
            failed += 1
            print(vid, "→", body["error"][:120])
        else:
            got += 1
            print(vid, "→", body["source"], res.get("segments"), "行", "アセット", res.get("written"))
    msg = "待ち %d 本: 字幕 %d / 取れない %d / 次の回 %d" % (len(videos), got, failed, later)
    print(time.strftime("%Y-%m-%d %H:%M:%S"), msg)
    # 全部が一時的な失敗 (プロキシが落ちた・bot 扱い) なら error にして /status で気づけるようにする
    heartbeat("error" if videos and later == len(videos) else "ok", msg, got, started)
    return 0


if __name__ == "__main__":
    sys.exit(main())
