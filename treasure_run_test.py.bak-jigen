#!/usr/bin/env python3
"""Focused tests for treasure-run mission creation, secrecy, and medals."""
import copy
import unittest
from unittest import mock

import crumbs_core as core
import crumbs_hud as hud


class TreasureRunTests(unittest.TestCase):
    def setUp(self):
        self.mission = core.build_mission("treasure", {
            "name": "The Lost Lunchbox",
            "target": [2, 2],
            "cache": [8, 7],
            "speed_goal": 20,
        })
        self.assertEqual(self.mission["reward"], "25 gold")
        self.mission.update({
            "id": 9001, "placed": [], "danger": [],
            "best_medal": None, "best_steps": None,
        })
        self.patches = [
            mock.patch.object(hud, "_missions", [self.mission]),
            mock.patch.object(hud, "_save_missions"),
            mock.patch.object(hud, "_log_event"),
            mock.patch.object(hud, "_equipped_def", return_value=None),
            mock.patch.object(hud, "_gold", 0),
            mock.patch.object(hud, "_inv", {"wood": 0, "food": 0}),
            mock.patch.object(hud, "_tick_n", 0),
            mock.patch.object(hud, "mission_run", None),
        ]
        for patcher in self.patches:
            patcher.start()

    def tearDown(self):
        for patcher in reversed(self.patches):
            patcher.stop()

    def test_creation_requires_two_distinct_locations(self):
        with self.assertRaisesRegex(ValueError, "goal and hidden cache"):
            core.build_mission("treasure", {
                "target": [2, 2], "cache": [2, 2],
            })
        with self.assertRaisesRegex(ValueError, "bad cache"):
            core.build_mission("treasure", {"target": [2, 2]})

    def test_builder_playtest_checks_goal_and_hidden_cache(self):
        mission = {"objectives": [{
            "kind": "treasure", "x": 2, "y": 2,
            "cache_x": 8, "cache_y": 7, "speed_goal": 20,
        }]}
        world = type("World", (), {"width": 10, "height": 10})()
        issues = core.mission_playtest(
            world, mission, (0, 0), lambda x, y: True,
            lambda sx, sy, x, y: (x, y) != (8, 7))
        self.assertEqual(len(issues), 1)
        self.assertIn("hidden cache", issues[0])

    def test_player_progress_never_reveals_cache_coordinates(self):
        text, done, total = core.mission_progress_text(self.mission)
        self.assertIn("destination (2,2)", text)
        self.assertIn("optional secret cache", text)
        self.assertNotIn("(8,7)", text)
        self.assertEqual((done, total), (0, 1))
        hud.mission_run = {
            "mission_id": self.mission["id"],
            "objectives": copy.deepcopy(self.mission["objectives"]),
            "cache_hint": "The cache trail is warming.",
        }
        self.assertNotIn("(8,7)", hud._mission_run_text())

    def test_mission_api_copy_redacts_cache_coordinates(self):
        public = hud._mission_public(self.mission)
        objective = public["objectives"][0]
        self.assertNotIn("cache_x", objective)
        self.assertNotIn("cache_y", objective)
        self.assertEqual((self.mission["objectives"][0]["cache_x"],
                          self.mission["objectives"][0]["cache_y"]), (8, 7))
        summary = hud._mission_summary(self.mission)
        self.assertNotIn("cache_x", summary["objectives"][0])
        self.assertNotIn("cache_y", summary["objectives"][0])

    def test_medals_reflect_speed_and_optional_discovery(self):
        self.assertEqual(core.treasure_medal(20, 20, True), "gold")
        self.assertEqual(core.treasure_medal(20, 20, False), "silver")
        self.assertEqual(core.treasure_medal(21, 20, True), "bronze")

    def test_cache_then_goal_awards_gold_and_preserves_best(self):
        hud.mission_run = {
            "mission_id": self.mission["id"],
            "objectives": copy.deepcopy(self.mission["objectives"]),
            "tick0": 0, "inv0": {}, "steps": 0,
            "cache_found": False, "cache_hint": "No cache clues yet.",
            "won": False, "failed": False,
        }
        events = hud._check_mission(8, 7)
        self.assertTrue(hud.mission_run["cache_found"])
        self.assertTrue(any("hidden cache" in event.get("text", "")
                            for event in events))
        events = hud._check_mission(2, 2)
        self.assertTrue(hud.mission_run["won"])
        self.assertEqual(hud.mission_run["result"]["medal"], "gold")
        self.assertEqual(self.mission["best_medal"], "gold")
        self.assertEqual(self.mission["best_steps"], 2)
        self.assertEqual(hud._gold, 25)

    def test_restarting_run_clears_discovery_and_step_count(self):
        hud.mission_run = {"cache_found": True, "steps": 25}
        hud._mission_start_run(self.mission)
        self.assertFalse(hud.mission_run["cache_found"])
        self.assertEqual(hud.mission_run["steps"], 0)
        self.assertFalse(hud.mission_run["won"])

    def test_replay_resets_cache_and_cannot_downgrade_best_medal(self):
        self.mission.update({"best_medal": "gold", "best_steps": 2})
        hud.mission_run = {
            "mission_id": self.mission["id"],
            "objectives": copy.deepcopy(self.mission["objectives"]),
            "tick0": 0, "inv0": {}, "steps": 0,
            "cache_found": False, "cache_hint": "No cache clues yet.",
            "won": False, "failed": False,
        }
        for _ in range(21):
            hud._check_mission(4, 4)
        events = hud._check_mission(2, 2)
        self.assertTrue(hud.mission_run["won"])
        self.assertEqual(hud.mission_run["result"]["medal"], "bronze")
        self.assertEqual(self.mission["best_medal"], "gold")
        self.assertEqual(self.mission["best_steps"], 2)


if __name__ == "__main__":
    unittest.main()
