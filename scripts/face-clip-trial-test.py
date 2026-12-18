"""試作の要件: 短い動画・小さい顔・弱い検出・分割後の区間を確認する。"""

import importlib.util
from pathlib import Path
import unittest

import numpy as np

spec = importlib.util.spec_from_file_location("clip_trial", Path(__file__).with_name("face-clip-trial.py"))
trial = importlib.util.module_from_spec(spec)
spec.loader.exec_module(trial)


def sample(duration=400, times=(20, 20.5), similarity=.6, size=.05):
    frames = []
    desc = []
    for t in times:
        f = {"who": trial.NINA, "sim": similarity, "det": .9, "box": [.4, .4, .4 + size, .4 + size], "sharp": 100, "yaw": .1}
        frames.append({"t": t, "faces": [f]})
        desc.append({"scene": np.zeros((18, 32)), "face": np.zeros((24, 24))})
    return {"duration": duration, "frames": frames}, desc


class PlanTests(unittest.TestCase):
    def test_group_distractor_does_not_hide_supported_target(self):
        meta, desc = self.temporal()
        target = meta["frames"][0]["faces"][0]
        meta["frames"][0]["faces"].append({**target, "trackId": "distractor", "sim": .44})
        self.assertEqual(trial.selected_face(meta, 0)["trackId"], "one")
        self.assertEqual(trial.selected_face(meta, 1)["trackId"], "one")
        plan = trial.make_plan(meta, desc, [], [])
        self.assertEqual(len(plan["clips"]), 1)
        self.assertEqual(plan["uncertainFrames"], 0)

    def temporal(self, similarity=.43, times=(20, 20.5)):
        meta, desc = sample(times=times, similarity=similarity, size=.02)
        meta["trackingVersion"] = "test"
        for fr in meta["frames"]:
            # 単発の下限（検出0.55）未満にして、隣のコマの裏付けだけで残るかを見る
            fr["faces"][0].update(trackId="one", runnerUp=.30, det=.52)
        return meta, desc

    def test_temporal_keeps_small_reaction_with_two_same_person_frames(self):
        meta, desc = self.temporal()
        self.assertEqual(len(trial.make_plan(meta, desc, [], [])["clips"]), 1)

    def test_temporal_does_not_borrow_support_from_another_person(self):
        meta, desc = self.temporal()
        meta["frames"][1]["faces"][0]["trackId"] = "other-person"
        self.assertEqual(trial.make_plan(meta, desc, [], [])["clips"], [])

    def test_temporal_does_not_bridge_cut_or_gap(self):
        meta, desc = self.temporal()
        meta["frames"][1]["sceneCut"] = True
        self.assertEqual(trial.make_plan(meta, desc, [], [])["clips"], [])
        meta, desc = self.temporal(times=(20, 21))
        self.assertEqual(trial.make_plan(meta, desc, [], [])["clips"], [])

    def test_temporal_does_not_promote_competitor_or_single_weak_hit(self):
        meta, desc = self.temporal()
        for fr in meta["frames"]:
            fr["faces"][0]["runnerUp"] = .42
        self.assertEqual(trial.make_plan(meta, desc, [], [])["clips"], [])
        meta, desc = self.temporal(similarity=.41, times=(20,))
        meta["frames"][0]["faces"][0]["det"] = .55
        self.assertEqual(trial.make_plan(meta, desc, [], [])["clips"], [])
        meta, desc = self.temporal(times=(20,))
        meta["frames"][0]["faces"][0]["det"] = .54
        self.assertEqual(trial.make_plan(meta, desc, [], [])["clips"], [])

    def test_temporal_preserves_strong_brief_appearance(self):
        meta, desc = self.temporal(similarity=.6, times=(20,))
        meta["frames"][0]["faces"][0]["det"] = .8
        self.assertEqual(len(trial.make_plan(meta, desc, [], [])["clips"]), 1)

    def test_single_hit_at_lower_bound_is_kept(self):
        # ライブの手切りクリップの評価で選んだ下限ちょうど（類似度0.42・検出0.55）
        meta, desc = self.temporal(similarity=.42, times=(20,))
        meta["frames"][0]["faces"][0]["det"] = .55
        self.assertEqual(len(trial.make_plan(meta, desc, [], [])["clips"]), 1)
        meta["frames"][0]["faces"][0]["runnerUp"] = .38
        self.assertEqual(trial.make_plan(meta, desc, [], [])["clips"], [])

    def test_compact_descriptors_preserve_selection_without_float_copies(self):
        meta, desc = sample(times=(20, 20.5, 40, 40.5))
        compact = trial.CompactDescriptors(len(desc))
        for i, d in enumerate(desc):
            compact.set(i, d["scene"], d["face"])
        expected = trial.make_plan(meta, desc, [], [])
        actual = trial.make_plan(meta, compact, [], [])
        self.assertEqual([s["t"] for s in expected["shots"]], [s["t"] for s in actual["shots"]])
        self.assertEqual(expected["clips"], actual["clips"])
        self.assertEqual(compact.scene.dtype, np.uint8)
        self.assertEqual(compact.face.dtype, np.uint8)

    def test_short_video_has_screenshots_and_no_clips(self):
        meta, desc = sample(duration=30)
        plan = trial.make_plan(meta, desc, [], [])
        self.assertTrue(plan["shots"])
        self.assertEqual(plan["clips"], [])

    def test_short_video_clips_nina_when_she_is_a_small_part(self):
        # 30 秒のうち本人は 20〜20.5 秒だけ: 区間を切り抜く (前後 1 秒・最短 3 秒)
        meta, desc = sample(duration=30)
        plan = trial.make_plan(meta, desc, [], [], short_clips=True)
        self.assertTrue(plan["shortClips"])
        self.assertLess(plan["ninaRatio"], .1)
        self.assertEqual(len(plan["clips"]), 1)
        clip = plan["clips"][0]
        self.assertLessEqual(clip["start"], 19)
        self.assertGreaterEqual(clip["end"], 21.5)
        self.assertAlmostEqual(clip["end"] - clip["start"], 3, places=2)

    def test_short_video_stays_whole_when_she_is_most_of_it(self):
        # 10 秒のうち 0.25〜9.75 秒ずっと本人: 割合 60% 以上なので丸ごと (切り抜かない)
        meta, desc = sample(duration=10, times=[i / 2 + .25 for i in range(20)])
        plan = trial.make_plan(meta, desc, [], [], short_clips=True)
        self.assertGreaterEqual(plan["ninaRatio"], .6)
        self.assertFalse(plan["shortClips"])
        self.assertEqual(plan["clips"], [])

    def test_short_video_joins_near_appearances_and_keeps_separate_ones(self):
        # 5・6.5 秒は隙間 2 秒以内でつなぎ、50 秒は別の区間
        meta, desc = sample(duration=120, times=(5, 5.5, 6.5, 7, 50, 50.5))
        plan = trial.make_plan(meta, desc, [], [], short_clips=True)
        self.assertEqual([(c["start"], c["end"]) for c in plan["clips"]], [(4, 8), (48.75, 51.75)])

    def test_short_clip_widening_stays_inside_the_video(self):
        meta, desc = sample(duration=40, times=(0.25, 0.75))
        clip = trial.make_plan(meta, desc, [], [], short_clips=True)["clips"][0]
        self.assertEqual(clip["start"], 0)
        self.assertAlmostEqual(clip["end"], 3, places=2)

    def test_long_short_clip_is_split_under_the_export_limit(self):
        # 180 秒のうち 10〜90 秒ずっと本人 (割合 60% 未満): 切り抜きは 90 秒以内に分ける
        meta, desc = sample(duration=180, times=[10 + i / 2 for i in range(161)])
        plan = trial.make_plan(meta, desc, [], [], short_clips=True)
        self.assertTrue(plan["shortClips"])
        self.assertGreater(len(plan["clips"]), 1)
        self.assertTrue(all(c["end"] - c["start"] <= 90 for c in plan["clips"]))
        self.assertLessEqual(plan["clips"][0]["start"], 9)
        self.assertGreaterEqual(plan["clips"][-1]["end"], 91)

    def test_short_clip_ignores_tiny_faces(self):
        # 縦型 (解析画像 720x1280) で高さ 0.02 = 26px の顔は本人と数えない。0.05 = 64px は数える
        for size, expected in ((.02, 0), (.05, 1)):
            meta, desc = sample(duration=60, size=size)
            meta.update(width=1080, height=1920)
            plan = trial.make_plan(meta, desc, [], [], short_clips=True)
            self.assertEqual(len(plan["clips"]), expected, size)

    def test_short_clip_ignores_weak_similarity(self):
        meta, desc = sample(duration=60, similarity=.47)
        meta.update(width=1080, height=1920)
        self.assertEqual(trial.make_plan(meta, desc, [], [], short_clips=True)["clips"], [])

    def test_tiny_face_floor_is_only_for_short_clips(self):
        # 長い動画 (ライブ) と、丸ごとにする短い動画 (トーク) の判定は変えない
        meta, desc = sample(duration=400, size=.02)
        meta.update(width=1080, height=1920)
        self.assertEqual(len(trial.make_plan(meta, desc, [], [], short_clips=True)["clips"]), 1)
        meta, desc = sample(duration=60, size=.02)
        meta.update(width=1080, height=1920)
        self.assertTrue(trial.make_plan(meta, desc, [], [])["shots"])

    def test_short_clips_off_keeps_old_behavior(self):
        meta, desc = sample(duration=30)
        plan = trial.make_plan(meta, desc, [], [])
        self.assertFalse(plan["shortClips"])
        self.assertEqual(plan["clips"], [])

    def test_small_face_is_still_a_clip_candidate(self):
        meta, desc = sample(size=.02)
        plan = trial.make_plan(meta, desc, [], [])
        self.assertEqual(len(plan["clips"]), 1)
        self.assertLessEqual(plan["clips"][0]["start"], 15)
        self.assertGreaterEqual(plan["clips"][0]["end"], 23.5)

    def test_short_video_keeps_supported_low_quality_frame(self):
        meta, desc = sample(duration=30)
        for fr in meta["frames"]:
            fr["faces"][0].update(sharp=5, det=.7)
        plan = trial.make_plan(meta, desc, [], [])
        self.assertEqual(len(plan["shots"]), 1)
        self.assertEqual(plan["clips"], [])

    def test_short_fallback_does_not_promote_weak_detection(self):
        meta, desc = sample(duration=30, times=(20,), similarity=.4)
        self.assertEqual(trial.make_plan(meta, desc, [], [])["shots"], [])

    def test_single_weak_detection_is_held_back(self):
        meta, desc = sample(times=(20,), similarity=.4)
        plan = trial.make_plan(meta, desc, [], [])
        self.assertEqual(plan["clips"], [])
        self.assertEqual(plan["uncertainFrames"], 1)

    def test_long_scene_splits_with_overlap_without_losing_hits(self):
        times = np.arange(.25, 130, .5).tolist()
        meta, desc = sample(duration=140, times=times)
        meta["duration"] = 400  # 長い動画内の、連続した 130 秒の出演。
        plan = trial.make_plan(meta, desc, [40, 80, 120], [39, 79, 119])
        clips = plan["clips"]
        self.assertGreater(len(clips), 1)
        for t in times:
            self.assertTrue(any(c["start"] <= t <= c["end"] for c in clips))
        for a, b in zip(clips, clips[1:]):
            self.assertLess(b["start"], a["end"])

    def test_silence_boundaries_extend_context(self):
        meta, desc = sample()
        plan = trial.make_plan(meta, desc, [], [14, 24])
        self.assertEqual((plan["clips"][0]["start"], plan["clips"][0]["end"]), (14, 24))

    def test_duplicate_screenshots_removed_across_time_slots(self):
        meta, desc = sample(times=(20, 20.5, 40, 40.5))
        plan = trial.make_plan(meta, desc, [], [])
        self.assertEqual(len(plan["shots"]), 1)


if __name__ == "__main__":
    unittest.main()
