"""顔ワーカーと同じ確定・却下手本を非公開NPZへ同期する（推論・DB書き込みなし）。

別サービスで AKASHIC_FACE_KEY を使う。切り抜きワーカーへ顔ワーカーの鍵は渡さない。
"""
import argparse
import base64
import hashlib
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
# ふだんは前回からの差分 (updatedAfter) だけを取る。差分には消えた顔・見えなくなった顔が出ないので、
# 1 日 1 回、全件の id と版の印だけの一覧 (約 0.7 MB) と突き合わせ、違う顔だけ取り直す
CHECK_INTERVAL_SEC = 24 * 3600
# 特徴量ごとの全件 (約 46 MB) は、突き合わせの取りこぼしに備えて週 1 回
FULL_INTERVAL_SEC = 7 * 24 * 3600
# 差分の始まりを前回見た最新の updatedAt より少し戻す (コミットの前後で取りこぼさないように)
DIFF_OVERLAP_SEC = 60
# 全件の取得を始めた時刻から戻す分。取得中に変わった顔は、次の差分で拾い直す
FULL_START_MARGIN_SEC = 600
MAX_REFERENCES = 50_000
# id を指定して 1 回に取る件数 (API の上限)
IDS_PER_REQUEST = 200
# 違う顔がこれより多ければ、id で少しずつ取らずに全件を取り直す
MAX_MISMATCHES = 4_000
# 突き合わせで id ごとに取る時間の上限 (サービスの上限 5 分に収める)
IDS_DEADLINE_SEC = 60


class ManifestUnavailable(Exception):
    """一覧を返さない古い API。次の回に全件を取り直して代える"""


def api_pages(base, key, params, after, items_of):
    """手本の API を 1 ページずつ (中身, next) で返す"""
    parsed = urllib.parse.urlparse(base)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ValueError("APIのURLが不正です")
    opener = urllib.request.build_opener(NoRedirect)
    seen, count = set(), 0
    deadline = time.monotonic() + 240
    for _ in range(100):
        if time.monotonic() > deadline:
            raise TimeoutError("手本の同期時間の上限です")
        query = {**params, "after": after} if after else params
        req = urllib.request.Request(base.rstrip("/") + REFERENCES_PATH + "?" + urllib.parse.urlencode(query),
                                     headers={"Authorization": "Bearer " + key})
        with opener.open(req, timeout=30) as response:
            payload = json.loads(response.read(4_000_001))
        items = items_of(payload)
        count += len(items)
        if count > MAX_REFERENCES:
            raise ValueError("手本の件数が上限を超えました")
        after = payload["next"]
        yield items, after
        if not after:
            return
        if after in seen:
            raise ValueError("手本のページが循環しています")
        seen.add(after)
    raise ValueError("手本のページ数が上限を超えました")


def reference_pages(base, key, updated_after=None, after=None):
    """手本を 1 ページずつ (items, next) で返す。`updated_after` があれば差分"""
    params = {"limit": 500, **({"updatedAfter": updated_after} if updated_after else {})}
    yield from api_pages(base, key, params, after, lambda payload: payload["items"])


def reference_manifest(base, key):
    """全件の {id: 版の印}。特徴量は来ない"""
    def entries(payload):
        if "manifest" not in payload:
            raise ManifestUnavailable()
        return payload["manifest"]
    return {i: rev for page, _ in api_pages(base, key, {"manifest": 1}, None, entries) for i, rev in page}


def references_by_ids(base, key, ids):
    deadline = time.monotonic() + IDS_DEADLINE_SEC
    for start in range(0, len(ids), IDS_PER_REQUEST):
        if time.monotonic() > deadline:
            raise TimeoutError("手本の取り直しの時間の上限です")
        params = {"ids": ",".join(ids[start:start + IDS_PER_REQUEST])}
        for items, _ in api_pages(base, key, params, None, lambda payload: payload["items"]):
            yield from items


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


def reference_profile():
    """手本を選ぶ条件 (対応する版とメンバーの名簿) の印。サーバーの版の印には出ない変化なので、別に見る"""
    from omokage.members import MEMBERS
    members = sorted(m.entity_id for m in MEMBERS if m.entity_id)
    return hashlib.sha256(json.dumps([sorted(VERSIONS), members]).encode()).hexdigest()[:16]


class ReferenceStore:
    """API から取った手本を顔の id ごとに持ち、差分を当てられるようにする。`<out>.items.npz` に保存する。

    - revs: 受け取った顔の id → 版の印。手本に使わない顔 (別の版のモデルなど) も持つ (突き合わせのたびに取り直さないように)
    - cursor: 次の差分の起点 (ISO8601)。full_at: 最後に全件を取り終えた時刻。checked_at: 最後に一覧と突き合わせた時刻
    - profile: 手本を選ぶ条件 (reference_profile) の印。変わったら全件を取り直す
    - full_after: 全件の取得が途中で止まったときの続きのカーソル。空でなければ items は取り直し中の途中の分
    """

    def __init__(self):
        self.items = {}
        self.revs = {}
        self.cursor = ""
        self.full_at = 0.0
        self.checked_at = 0.0
        self.profile = ""
        self.full_after = ""
        self.full_cursor = ""

    def apply(self, item):
        entry = reference_entry(item)
        if entry is None:
            self.items.pop(item["id"], None)
        else:
            self.items[item["id"]] = entry
        # embedding が無い = 手本から外れた顔。一覧にも出ない
        if item.get("embedding"):
            self.revs[item["id"]] = item.get("rev") or ""
        else:
            self.revs.pop(item["id"], None)
        if len(self.items) > MAX_REFERENCES:
            raise ValueError("手本の件数が上限を超えました")

    def remove(self, item_id):
        self.items.pop(item_id, None)
        self.revs.pop(item_id, None)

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
                rev_ids, revs = saved["rev_ids"].tolist(), saved["revs"].tolist()
                if len(rev_ids) != len(revs):
                    raise ValueError("手本の保存が壊れています")
                store.revs = dict(zip(rev_ids, revs))
                store.checked_at = float(saved["checked_at"])
                store.profile = str(saved["profile"])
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
        rev_ids = sorted(self.revs)
        vectors = np.asarray([self.items[i][2] for i in ids], dtype=np.float32).reshape((-1, 512))
        save(path, dict(item_ids=np.asarray(ids, dtype=str),
                        positive=np.asarray([self.items[i][0] for i in ids], dtype=bool),
                        members=np.asarray([self.items[i][1] for i in ids], dtype=str),
                        vectors=vectors,
                        rev_ids=np.asarray(rev_ids, dtype=str), revs=np.asarray([self.revs[i] for i in rev_ids], dtype=str),
                        profile=np.asarray(self.profile), checked_at=np.asarray(self.checked_at), cursor=np.asarray(self.cursor), full_at=np.asarray(self.full_at),
                        full_after=np.asarray(self.full_after), full_cursor=np.asarray(self.full_cursor)))


def iso(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def parse_iso(text):
    return datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp()


def reconcile(store, base, key):
    """全件の一覧と突き合わせ、消えた顔を外し、版の印が違う顔だけを取り直す。違いが多すぎれば False (全件を取り直す)"""
    manifest = reference_manifest(base, key)
    wanted = sorted(i for i, rev in manifest.items() if store.revs.get(i) != rev)
    if len(wanted) > MAX_MISMATCHES:
        return False
    fetched = list(references_by_ids(base, key, wanted))
    # 取り直しても返らなかった顔は、一覧のあとに手本でなくなった・見えなくなった顔
    for i in [i for i in {*store.items, *store.revs} if i not in manifest] + wanted:
        store.remove(i)
    for item in fetched:
        store.apply(item)
    return True


def sync_store(store, state_path, base, key, now=None):
    """差分を取り、1 日 1 回は一覧とも突き合わせて、store を最新にする。全件は週 1 回 (途中で止まったらその続きから)。
    成功したら "full" / "check" / "diff" """
    now = time.time() if now is None else now
    profile = reference_profile()
    if store.profile != profile:
        store.profile, store.cursor, store.full_after = profile, "", ""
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
        if now - store.checked_at < CHECK_INTERVAL_SEC:
            return "diff"
        try:
            if reconcile(store, base, key):
                store.checked_at = now
                return "check"
            store.full_at = 0.0  # 違いが多すぎる。全件は次の回に (1 回の実行で重い取得を重ねない)
        except ManifestUnavailable:
            store.full_at = 0.0
        except Exception as error:
            # 突き合わせだけの失敗なら、取れた差分は使う。checked_at を進めないので次の回にやり直す
            print(f"手本の一覧との突き合わせに失敗。次の回にやり直す ({type(error).__name__})", file=sys.stderr)
        return "diff"
    resumed = bool(store.full_after)
    if not store.full_after:
        store.items = {}
        store.revs = {}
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
    # 続きから取った全件は前半が古い。次の回に一覧と突き合わせる
    store.checked_at = 0.0 if resumed else now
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
                        help="前に成功してからこの時間は同期しない (0 で毎回)。全件は約46MBあり、Vercelの転送が課金されるため (全件は週1回で、ほかは差分と、1日1回の一覧との突き合わせ)")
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
    store.save(state)
    values = arrays(args.omokage_root, entries)
    save(args.out, values)
    stamp.touch()
    label = {"full": "全件", "check": "差分と一覧の突き合わせ", "diff": "差分"}[mode]
    print(f"手本を同期 ({label}): 確定・公式 {len(values['ids'])} / 却下 {len(values['negative_ids'])}")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"手本の同期に失敗 ({type(error).__name__})", file=sys.stderr)
        sys.exit(1)
