"""顔ワーカーと同じ確定・却下手本を非公開NPZへ同期する（推論・DB書き込みなし）。

別サービスで AKASHIC_FACE_KEY を使う。切り抜きワーカーへ顔ワーカーの鍵は渡さない。
"""
import argparse
import base64
from datetime import datetime, timezone
import json
import os
import re
from pathlib import Path
import sys
import tempfile
import time
import urllib.parse
import urllib.request

import numpy as np

VERSIONS = {"buffalo_l@1", "buffalo_l@2", "buffalo_l@3", "buffalo_l@3:video1"}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


REFERENCES_PATH = "/api/v1/faces/references"
# 全件の取り直しは 1 日 1 回。それ以外は前回からの差分 (updatedAfter) だけを取る
FULL_INTERVAL_SEC = 24 * 3600
# 差分の始まりを前回見た最新の updatedAt より少し戻す (コミットの前後で取りこぼさないように)
DIFF_OVERLAP_SEC = 60
# 全件の取得を始めた時刻から戻す分。取得中に変わった顔は、次の差分で拾い直す
FULL_START_MARGIN_SEC = 600
MAX_REFERENCES = 50_000


def reference_pages(base, key, updated_after=None, after=None):
    """手本の API を 1 ページずつ (items, next) で返す。`updated_after` があれば差分"""
    parsed = urllib.parse.urlparse(base)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ValueError("APIのURLが不正です")
    opener = urllib.request.build_opener(NoRedirect)
    seen, count = set(), 0
    deadline = time.monotonic() + 240
    for _ in range(100):
        if time.monotonic() > deadline:
            raise TimeoutError("手本の同期時間の上限です")
        params = {"limit": 500}
        if updated_after:
            params["updatedAfter"] = updated_after
        if after:
            params["after"] = after
        req = urllib.request.Request(base.rstrip("/") + REFERENCES_PATH + "?" + urllib.parse.urlencode(params),
                                     headers={"Authorization": "Bearer " + key})
        with opener.open(req, timeout=30) as response:
            payload = json.loads(response.read(4_000_001))
        count += len(payload["items"])
        if count > MAX_REFERENCES:
            raise ValueError("手本の件数が上限を超えました")
        after = payload["next"]
        yield payload["items"], after
        if not after:
            return
        if after in seen:
            raise ValueError("手本のページが循環しています")
        seen.add(after)
    raise ValueError("手本のページ数が上限を超えました")


def references(base, key):
    for items, _ in reference_pages(base, key):
        yield from items


def reference_entry(item):
    """API の 1 件を手本の (正か負か, メンバー, 特徴量) にする。手本に使わない顔は None"""
    from omokage.members import by_entity_id
    if item.get("modelVersion") not in VERSIONS or not item.get("embedding"):
        return None
    positive = item.get("entityId")
    negative = item.get("negativeEntityId") if not positive else None
    chosen = positive or negative
    if not chosen or not by_entity_id(chosen):
        return None
    vector = np.frombuffer(base64.b64decode(item["embedding"], validate=True), dtype="<f4").copy()
    if vector.shape != (512,):
        raise ValueError("手本の特徴量の次元が不正です")
    return bool(positive), chosen, vector


class ReferenceStore:
    """API から取った手本を顔の id ごとに持ち、差分を当てられるようにする。`<out>.items.npz` に保存する。

    - cursor: 次の差分の起点 (ISO8601)。full_at: 最後に全件を取り終えた時刻
    - full_after: 全件の取得が途中で止まったときの続きのカーソル。空でなければ items は取り直し中の途中の分
    """

    def __init__(self):
        self.items = {}
        self.cursor = ""
        self.full_at = 0.0
        self.full_after = ""
        self.full_cursor = ""

    def apply(self, item):
        entry = reference_entry(item)
        if entry is None:
            self.items.pop(item["id"], None)
        else:
            self.items[item["id"]] = entry
        if len(self.items) > MAX_REFERENCES:
            raise ValueError("手本の件数が上限を超えました")

    @classmethod
    def load(cls, path):
        store = cls()
        if not path.is_file():
            return store
        try:
            with np.load(path, allow_pickle=False) as saved:
                ids = saved["item_ids"].tolist()
                kinds = saved["positive"].tolist()
                members = saved["members"].tolist()
                vectors = saved["vectors"]
                if vectors.shape != (len(ids), 512) or not (len(ids) == len(kinds) == len(members)):
                    raise ValueError("手本の保存が壊れています")
                store.items = {i: (bool(k), m, vectors[n].copy()) for n, (i, k, m) in enumerate(zip(ids, kinds, members))}
                store.cursor = str(saved["cursor"])
                store.full_at = float(saved["full_at"])
                store.full_after = str(saved["full_after"])
                store.full_cursor = str(saved["full_cursor"])
        except Exception as error:
            print(f"手本の保存を読めないので全件を取り直す ({type(error).__name__})")
            return cls()
        return store

    def save(self, path):
        ids = sorted(self.items)
        vectors = np.asarray([self.items[i][2] for i in ids], dtype=np.float32).reshape((-1, 512))
        save(path, dict(item_ids=np.asarray(ids, dtype=str),
                        positive=np.asarray([self.items[i][0] for i in ids], dtype=bool),
                        members=np.asarray([self.items[i][1] for i in ids], dtype=str),
                        vectors=vectors, cursor=np.asarray(self.cursor), full_at=np.asarray(self.full_at),
                        full_after=np.asarray(self.full_after), full_cursor=np.asarray(self.full_cursor)))


def iso(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def parse_iso(text):
    return datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp()


def sync_store(store, state_path, base, key, now=None):
    """全件 (1 日 1 回・途中で止まったらその続きから) か差分を取り、store を最新にする。成功したら "full" か "diff" """
    now = time.time() if now is None else now
    full = bool(store.full_after) or not store.cursor or now - store.full_at >= FULL_INTERVAL_SEC
    if not full:
        since = iso(parse_iso(store.cursor) - DIFF_OVERLAP_SEC)
        latest = store.cursor
        for items, _ in reference_pages(base, key, updated_after=since):
            for item in items:
                store.apply(item)
                if item.get("updatedAt") and item["updatedAt"] > latest:
                    latest = item["updatedAt"]
        # 差分は小さいので、途中で止まったらこの回の分は捨てて次にやり直す
        store.cursor = latest
        return "diff"
    if not store.full_after:
        store.items = {}
        store.full_cursor = iso(now - FULL_START_MARGIN_SEC)
    try:
        for items, after in reference_pages(base, key, after=store.full_after or None):
            for item in items:
                store.apply(item)
            store.full_after = after or ""
    except BaseException:
        if store.full_after:
            # 取れたところまで残し、次の回はその続きから取る (全件をやり直さない)
            store.save(state_path)
        raise
    store.cursor = store.full_cursor
    store.full_at = now
    store.full_after = ""
    store.full_cursor = ""
    return "full"


def arrays(root, entries):
    """公式・正解付けの手本と、API の手本 (正か負か, メンバー, 特徴量) を NPZ の形にする"""
    sys.path.insert(0, str(root / "src"))
    from omokage.members import by_entity_id, resolve
    ids, vectors, negative_ids, negatives = [], [], [], []
    for filename in ("refs.npz", "refs-labels.npz"):
        with np.load(root / "data" / filename, allow_pickle=False) as saved:
            for name, vector in zip(saved["names"], saved["embeddings"], strict=True):
                member = resolve(str(name))
                if member and member.entity_id:
                    ids.append(member.entity_id)
                    vectors.append(vector)
    for positive, chosen, vector in entries:
        if not by_entity_id(chosen):
            continue
        (ids if positive else negative_ids).append(chosen)
        (vectors if positive else negatives).append(vector)
    matrix = np.asarray(vectors, dtype=np.float32).reshape((-1, 512))
    negative_matrix = np.asarray(negatives, dtype=np.float32).reshape((-1, 512))
    for data in (matrix, negative_matrix):
        for start in range(0, len(data), 1024):
            chunk = data[start:start + 1024]
            if not np.isfinite(chunk).all() or np.any(np.linalg.norm(chunk, axis=1) <= 0):
                raise ValueError("手本の特徴量が不正です")
    if not len(ids):
        raise ValueError("本人確認の手本がありません")
    return dict(ids=np.asarray(ids, dtype=str), matrix=matrix,
                negative_ids=np.asarray(negative_ids, dtype=str), negative_matrix=negative_matrix)


def save(path, values):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    # 同じ内容ならバイト列を変えない。ZIPの保存時刻で途中保存を無効化させない。
    if path.is_file():
        with np.load(path, allow_pickle=False) as old:
            if set(old.files) == set(values) and all(np.array_equal(old[k], v) for k, v in values.items()):
                os.chmod(path, 0o600)
                return
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, suffix=".npz", delete=False) as handle:
            temporary = Path(handle.name)
            np.savez(handle, **values)
            handle.flush()
            os.fsync(handle.fileno())
        temporary.replace(path)
    finally:
        if temporary and temporary.exists():
            temporary.unlink()


def state_path(out):
    """API から取った手本 (差分を当てる元)。refs.npz とは別に持つ"""
    return out.with_name(out.name + ".items.npz")


def synced_stamp(out):
    """最後に同期に成功した時刻の印。refs.npz は内容が同じならバイト列も時刻も変えないので、別のファイルに持つ"""
    return out.with_name(out.name + ".synced")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--omokage-root", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--continuation-cache-dir", type=Path)
    parser.add_argument("--max-age-hours", type=float, default=6,
                        help="前に成功してからこの時間は同期しない (0 で毎回)。全件は約46MBあり、Vercelの転送が課金されるため (全件は1日1回で、ほかは差分)")
    args = parser.parse_args()
    stamp = synced_stamp(args.out)
    if args.max_age_hours > 0 and args.out.is_file() and stamp.is_file() and \
            0 <= time.time() - stamp.stat().st_mtime < args.max_age_hours * 3600:
        print("前回の同期から間もないので省略")
        return
    if args.out.is_file() and args.continuation_cache_dir and args.continuation_cache_dir.is_dir():
        for entry in args.continuation_cache_dir.iterdir():
            marker = entry / ".continuing"
            if (not entry.is_symlink() and re.fullmatch(r"[a-f0-9]{64}", entry.name) and
                    (entry / ".scene-cache").is_file() and (entry / "refs.npz").is_file() and
                    marker.is_file() and time.time() - marker.stat().st_mtime < 86400):
                print("継続中の固定手本を再利用（同期省略）")
                return
    key = os.environ.get("AKASHIC_FACE_KEY", "")
    if not key.startswith("ak_"):
        raise ValueError("顔ワーカーの専用鍵が必要です")
    sys.path.insert(0, str(args.omokage_root / "src"))
    state = state_path(args.out)
    store = ReferenceStore.load(state)
    mode = sync_store(store, state, os.environ.get("AKASHIC_BASE_URL", ""), key)
    entries = [store.items[i] for i in sorted(store.items)]
    values = arrays(args.omokage_root, entries)
    store.save(state)
    save(args.out, values)
    stamp.touch()
    label = "全件" if mode == "full" else "差分"
    print(f"手本を同期 ({label}): 確定・公式 {len(values['ids'])} / 却下 {len(values['negative_ids'])}")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"手本の同期に失敗 ({type(error).__name__})", file=sys.stderr)
        sys.exit(1)
