import base64
import importlib.util
import io
import json
import os
from pathlib import Path
import tempfile
import time
import types
import unittest
from unittest.mock import patch, Mock

import numpy as np

spec = importlib.util.spec_from_file_location("sync_refs", Path(__file__).with_name("sync-scene-references.py"))
sync = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sync)


class SyncTests(unittest.TestCase):
    def test_continuation_skips_reference_api_only_with_recent_owned_checkpoint(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            out = root / "refs.npz"
            out.write_bytes(b"existing")
            cache = root / "cache"
            entry = cache / ("a" * 64)
            entry.mkdir(parents=True)
            (entry / ".scene-cache").touch()
            (entry / "refs.npz").touch()
            marker = entry / ".continuing"
            marker.touch()
            argv = ["sync", "--omokage-root", str(root), "--out", str(out),
                    "--continuation-cache-dir", str(cache), "--max-age-hours", "0"]
            with patch.object(sync.sys, "argv", argv), patch.dict(os.environ, {"AKASHIC_FACE_KEY": "ak_test"}), \
                    patch.object(sync, "sync_store", return_value="full") as fetch, \
                    patch.object(sync, "arrays", return_value={"ids": [], "negative_ids": []}), \
                    patch.object(sync, "save"), patch("builtins.print"):
                sync.main()
                fetch.assert_not_called()
                os.utime(marker, (0, 0))
                sync.main()
                self.assertEqual(fetch.call_count, 1)
                marker.touch()
                (entry / ".scene-cache").unlink()
                sync.main()
                self.assertEqual(fetch.call_count, 2)

    def test_recent_success_skips_reference_api_for_max_age(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            out = root / "refs.npz"
            argv = ["sync", "--omokage-root", str(root), "--out", str(out)]
            def fake_save(path, values):
                path.write_bytes(b"saved")
            with patch.object(sync.sys, "argv", argv), patch.dict(os.environ, {"AKASHIC_FACE_KEY": "ak_test"}), \
                    patch.object(sync, "sync_store", return_value="full") as fetch, \
                    patch.object(sync, "arrays", return_value={"ids": [], "negative_ids": []}), \
                    patch.object(sync, "save", side_effect=fake_save), patch("builtins.print"):
                sync.main()
                self.assertEqual(fetch.call_count, 1)
                sync.main()
                self.assertEqual(fetch.call_count, 1)
                stamp = sync.synced_stamp(out)
                os.utime(stamp, (time.time() - 7 * 3600,) * 2)
                sync.main()
                self.assertEqual(fetch.call_count, 2)
                out.unlink()
                sync.main()
                self.assertEqual(fetch.call_count, 3)
                with patch.object(sync.sys, "argv", argv + ["--max-age-hours", "0"]):
                    sync.main()
                self.assertEqual(fetch.call_count, 4)

    def test_failed_sync_does_not_mark_success(self):
        with tempfile.TemporaryDirectory() as d:
            out = Path(d) / "refs.npz"
            out.write_bytes(b"old")
            argv = ["sync", "--omokage-root", d, "--out", str(out)]
            with patch.object(sync.sys, "argv", argv), patch.dict(os.environ, {"AKASHIC_FACE_KEY": "ak_test"}), \
                    patch.object(sync, "sync_store", side_effect=TimeoutError()):
                with self.assertRaises(TimeoutError):
                    sync.main()
            self.assertFalse(sync.synced_stamp(out).exists())

    def test_save_is_private_atomic_and_stable_for_identical_content(self):
        values = dict(ids=np.array(["nina"]), matrix=np.ones((1, 512)),
                      negative_ids=np.array([], dtype=str), negative_matrix=np.empty((0, 512)))
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "private" / "refs.npz"
            sync.save(path, values)
            original = path.read_bytes()
            inode = path.stat().st_ino
            sync.save(path, values)
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            self.assertEqual(path.stat().st_ino, inode)
            self.assertEqual(path.read_bytes(), original)
            values["negative_ids"] = np.array(["nina"])
            values["negative_matrix"] = np.ones((1, 512))
            sync.save(path, values)
            with np.load(path, allow_pickle=False) as saved:
                self.assertEqual(saved["negative_ids"].tolist(), ["nina"])
            self.assertEqual(list(path.parent.glob("tmp*")), [])

    def test_reference_pages_are_bounded_and_cycles_fail(self):
        opener = Mock()
        opener.open.side_effect = [io.BytesIO(json.dumps(p).encode()) for p in (
            {"items": [{"id": "a"}], "next": "cursor"}, {"items": [{"id": "b"}], "next": None})]
        with patch.object(sync.urllib.request, "build_opener", return_value=opener):
            self.assertEqual(list(sync.references("https://example.test", "ak_test")), [{"id": "a"}, {"id": "b"}])
        self.assertIn("after=cursor", opener.open.call_args.args[0].full_url)
        opener.open.side_effect = [io.BytesIO(b'{"items":[],"next":"same"}') for _ in range(2)]
        with patch.object(sync.urllib.request, "build_opener", return_value=opener), self.assertRaises(ValueError):
            list(sync.references("https://example.test", "ak_test"))
        with self.assertRaises(ValueError):
            list(sync.references("http://example.test", "ak_test"))

    def test_reference_pages_are_consumed_lazily(self):
        opener = Mock()
        opener.open.side_effect = [io.BytesIO(json.dumps(p).encode()) for p in (
            {"items": [{"id": "a"}], "next": "cursor"}, {"items": [{"id": "b"}], "next": None})]
        with patch.object(sync.urllib.request, "build_opener", return_value=opener):
            rows = sync.references("https://example.test", "ak_test")
            self.assertEqual(next(rows), {"id": "a"})
            self.assertEqual(opener.open.call_count, 1)
            self.assertEqual(list(rows), [{"id": "b"}])

    def test_positive_negative_and_incompatible_references(self):
        embedding = base64.b64encode(np.ones(512, dtype="<f4").tobytes()).decode()
        common = {"modelVersion": "buffalo_l@3:video1", "embedding": embedding}
        with tempfile.TemporaryDirectory() as d, patch.dict("sys.modules", {"omokage.members": fake_members()}):
            root = Path(d)
            (root / "data").mkdir()
            for name in ("refs.npz", "refs-labels.npz"):
                np.savez(root / "data" / name, names=np.array(["nina"]), embeddings=np.ones((1, 512)))
            entries = [sync.reference_entry(item) for item in (
                {**common, "entityId": "nina", "negativeEntityId": "nina"},
                {**common, "negativeEntityId": "nina"},
                {**common, "modelVersion": "different", "entityId": "nina"},
                {**common, "entityId": "other"},
                {**common, "entityId": "nina", "embedding": None})]
            self.assertEqual([e[:2] if e else None for e in entries], [(True, "nina"), (False, "nina"), None, None, None])
            result = sync.arrays(root, [e for e in entries if e])
            self.assertEqual(len(result["ids"]), 3)
            self.assertEqual(len(result["negative_ids"]), 1)
            self.assertEqual(result["matrix"].shape, (3, 512))


def fake_members():
    members = types.ModuleType("omokage.members")
    members.resolve = lambda name: types.SimpleNamespace(entity_id="nina")
    members.by_entity_id = lambda eid: eid == "nina"
    members.MEMBERS = [types.SimpleNamespace(entity_id="nina"), types.SimpleNamespace(entity_id=None)]
    return members


EMB = base64.b64encode(np.ones(512, dtype="<f4").tobytes()).decode()
DAY = 24 * 3600


def ref(i, updated, entity="nina", embedding=EMB):
    return {"id": i, "entityId": entity, "negativeEntityId": None, "modelVersion": "buffalo_l@3",
            "embedding": embedding, "updatedAt": updated, "rev": f"{entity}|{updated}"}


class FakeApi:
    """reference_pages の代わり。呼ばれた引数を残し、ページを順に返す (Exception のページで止まる)"""

    def __init__(self, *responses):
        self.responses = list(responses)
        self.calls = []

    def __call__(self, base, key, updated_after=None, after=None):
        self.calls.append({"updated_after": updated_after, "after": after})
        pages = self.responses.pop(0)
        for page in pages:
            if isinstance(page, Exception):
                raise page
            yield page


class StoreTests(unittest.TestCase):
    def setUp(self):
        patcher = patch.dict("sys.modules", {"omokage.members": fake_members()})
        patcher.start()
        self.addCleanup(patcher.stop)
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.state = Path(self.dir.name) / "refs.npz.items.npz"

    def run_sync(self, store, api, now, manifest=None, by_ids=None):
        with patch.object(sync, "reference_pages", api), \
                patch.object(sync, "reference_manifest", manifest or Mock(side_effect=AssertionError("一覧は取らない"))), \
                patch.object(sync, "references_by_ids", by_ids or Mock(return_value=[])):
            return sync.sync_store(store, self.state, "https://example.test", "ak_test", now=now)

    def test_first_sync_is_full_then_diffs_and_full_again_after_a_week(self):
        now = sync.parse_iso("2026-12-16T03:00:00Z")
        store = sync.ReferenceStore()
        api = FakeApi([([ref("a", "2026-12-16T00:00:00.000Z"), ref("b", "2026-12-16T01:00:00.000Z")], "b"),
                       ([ref("c", "2026-12-16T02:00:00.000Z")], None)])
        self.assertEqual(self.run_sync(store, api, now), "full")
        self.assertEqual(sorted(store.items), ["a", "b", "c"])
        self.assertEqual(api.calls, [{"updated_after": None, "after": None}])
        # 全件の後の差分は、取り始めた時刻 (から余裕を引いたもの) から
        self.assertEqual(store.cursor, sync.iso(now - sync.FULL_START_MARGIN_SEC))
        store.save(self.state)
        store = sync.ReferenceStore.load(self.state)
        self.assertEqual(sorted(store.items), ["a", "b", "c"])

        # 差分: b を手本から外し (embedding が null)、d を足す
        latest = "2026-12-17T00:00:00.000Z"
        api = FakeApi([([ref("b", "2026-12-16T23:00:00.000Z", embedding=None), ref("d", latest)], None)])
        self.assertEqual(self.run_sync(store, api, now + 3600), "diff")
        self.assertEqual(sorted(store.items), ["a", "c", "d"])
        self.assertEqual(api.calls[0]["updated_after"],
                         sync.iso(now - sync.FULL_START_MARGIN_SEC - sync.DIFF_OVERLAP_SEC))
        self.assertEqual(store.cursor, latest)

        # 1 週間たったら全件を取り直す
        api = FakeApi([([ref("a", "2026-12-16T00:00:00.000Z")], None)])
        self.assertEqual(self.run_sync(store, api, now + 7 * DAY), "full")
        self.assertEqual(sorted(store.items), ["a"])

    def synced(self, now, *refs):
        store = sync.ReferenceStore()
        self.assertEqual(self.run_sync(store, FakeApi([(list(refs), None)]), now), "full")
        return store

    def test_daily_check_fetches_only_what_changed(self):
        now = sync.parse_iso("2026-12-16T03:00:00Z")
        old = "2026-12-01T00:00:00.000Z"
        # other はメンバーではないので手本にしないが、変わっていなければ取り直さない
        refs = [ref("a", old), ref("gone", old), ref("moved", old), ref("other", old, entity="other")]
        store = self.synced(now, *refs)
        manifest = Mock(return_value={r["id"]: r["rev"] for r in refs})
        by_ids = Mock(return_value=[])
        self.assertEqual(self.run_sync(store, FakeApi([([], None)]), now + DAY, manifest, by_ids), "check")
        self.assertEqual(by_ids.call_args.args[2], [])
        self.assertEqual(sorted(store.items), ["a", "gone", "moved"])

        # 保存して読み直しても、次の 1 日は差分だけ
        store.save(self.state)
        store = sync.ReferenceStore.load(self.state)
        self.assertEqual(self.run_sync(store, FakeApi([([], None)]), now + DAY + 3600), "diff")

        # 差分に出ない変化: 消えた・見えるようになった・updatedAt が進まずにメンバーが変わった
        changed = [refs[0], ref("moved", old, entity="other"), refs[3], ref("new", old)]
        manifest = Mock(return_value={r["id"]: r["rev"] for r in changed})
        by_ids = Mock(return_value=[changed[1], changed[3]])
        self.assertEqual(self.run_sync(store, FakeApi([([], None)]), now + 2 * DAY, manifest, by_ids), "check")
        self.assertEqual(by_ids.call_args.args[2], ["moved", "new"])
        self.assertEqual(sorted(store.items), ["a", "new"])
        self.assertEqual(store.revs, manifest.return_value)

    def test_failed_check_is_retried_and_wanted_but_missing_faces_are_dropped(self):
        now = sync.parse_iso("2026-12-16T03:00:00Z")
        store = self.synced(now, ref("a", "2026-12-01T00:00:00.000Z"))
        checked = store.checked_at
        # 突き合わせに失敗しても、取れた差分は使う
        diff = FakeApi([([ref("d", "2026-12-17T00:00:00.000Z")], None)])
        with patch.object(sync.sys, "stderr", io.StringIO()):
            self.assertEqual(self.run_sync(store, diff, now + DAY, Mock(return_value={"a": "x"}), Mock(side_effect=OSError("HTTP 500"))), "diff")
        self.assertEqual((store.checked_at, list(store.items)), (checked, ["a", "d"]))
        # 一覧を取った直後に手本でなくなった
        self.assertEqual(self.run_sync(store, FakeApi([([], None)]), now + DAY, Mock(return_value={"a": "x"})), "check")
        self.assertEqual((store.items, store.revs), ({}, {}))

    def test_changed_roster_refetches_everything(self):
        now = sync.parse_iso("2026-12-16T03:00:00Z")
        store = self.synced(now, ref("a", "2026-12-01T00:00:00.000Z"))
        with patch.object(sync, "VERSIONS", sync.VERSIONS | {"buffalo_l@4"}):
            self.assertEqual(self.run_sync(store, FakeApi([([], None)]), now + 60), "full")
            self.assertEqual(self.run_sync(store, FakeApi([([], None)]), now + 120), "diff")

    def test_check_falls_back_to_full_on_the_next_run(self):
        now = sync.parse_iso("2026-12-16T03:00:00Z")
        full = [([ref("b", "2026-12-02T00:00:00.000Z")], None)]
        for manifest in (Mock(side_effect=sync.ManifestUnavailable()),
                         Mock(return_value={str(i): "x" for i in range(sync.MAX_MISMATCHES + 1)})):
            store = self.synced(now, ref("a", "2026-12-01T00:00:00.000Z"))
            self.assertEqual(self.run_sync(store, FakeApi([([], None)]), now + DAY, manifest), "diff")
            self.assertEqual(self.run_sync(store, FakeApi(full), now + DAY + 60), "full")
            self.assertEqual(list(store.items), ["b"])

    def test_manifest_and_ids_requests(self):
        opener = Mock()
        def respond(*pages):
            opener.open.side_effect = [io.BytesIO(json.dumps(p).encode()) for p in pages]
        with patch.object(sync.urllib.request, "build_opener", return_value=opener):
            respond({"manifest": [["a", "1"]], "next": "a"}, {"manifest": [["b", "2"]], "next": None})
            self.assertEqual(sync.reference_manifest("https://example.test", "ak_test"), {"a": "1", "b": "2"})
            self.assertIn("manifest=1&after=a", opener.open.call_args.args[0].full_url)
            respond({"items": [ref("a", "x")], "next": "a"})  # 一覧を知らない古い API
            with self.assertRaises(sync.ManifestUnavailable):
                sync.reference_manifest("https://example.test", "ak_test")
            opener.open.reset_mock()
            respond({"items": [{"id": "0"}], "next": None}, {"items": [{"id": "200"}], "next": None})
            self.assertEqual(len(list(sync.references_by_ids("https://example.test", "ak_test", [str(i) for i in range(201)]))), 2)
            self.assertEqual(opener.open.call_count, 2)

    def test_state_from_the_previous_version_is_refetched(self):
        np.savez(self.state, item_ids=np.array(["a"]), positive=np.array([True]), members=np.array(["nina"]),
                 vectors=np.ones((1, 512), np.float32), cursor="2026-12-16T00:00:00.000Z", full_at=1.0, full_after="", full_cursor="")
        with patch("builtins.print"):
            self.assertEqual(sync.ReferenceStore.load(self.state).cursor, "")

    def test_interrupted_full_resumes_from_the_next_page(self):
        now = sync.parse_iso("2026-12-16T03:00:00Z")
        store = sync.ReferenceStore()
        api = FakeApi([([ref("a", "2026-12-16T00:00:00.000Z")], "a"), OSError("HTTP 500")])
        with self.assertRaises(OSError):
            self.run_sync(store, api, now)
        saved = sync.ReferenceStore.load(self.state)
        self.assertEqual((sorted(saved.items), saved.full_after), (["a"], "a"))
        self.assertEqual(saved.cursor, "")

        api = FakeApi([([ref("b", "2026-12-16T01:00:00.000Z")], None)])
        self.assertEqual(self.run_sync(saved, api, now + 720), "full")
        self.assertEqual(api.calls, [{"updated_after": None, "after": "a"}])
        self.assertEqual(sorted(saved.items), ["a", "b"])
        # 差分の起点は最初に取り始めた時刻のまま (止まっていた間に変わった顔も拾う)
        self.assertEqual(saved.cursor, sync.iso(now - sync.FULL_START_MARGIN_SEC))
        self.assertEqual(saved.full_after, "")
        self.assertEqual(saved.checked_at, 0.0)  # 前半が古いので、次の回に突き合わせる

    def test_failed_diff_keeps_cursor_and_retries_next_time(self):
        store = sync.ReferenceStore()
        store.items = {"a": (True, "nina", np.ones(512, np.float32))}
        store.cursor, store.full_at = "2026-12-16T00:00:00.000Z", sync.parse_iso("2026-12-16T00:00:00Z")
        store.checked_at, store.profile = store.full_at, sync.reference_profile()
        api = FakeApi([([ref("b", "2026-12-16T05:00:00.000Z")], "b"), OSError("HTTP 500")])
        with self.assertRaises(OSError):
            self.run_sync(store, api, store.full_at + 3600)
        self.assertEqual(store.cursor, "2026-12-16T00:00:00.000Z")
        self.assertFalse(self.state.exists())

    def test_broken_state_falls_back_to_full(self):
        self.state.write_bytes(b"broken")
        with patch("builtins.print"):
            store = sync.ReferenceStore.load(self.state)
        self.assertEqual((store.items, store.cursor), ({}, ""))


if __name__ == "__main__":
    unittest.main()
