import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

import group_feedback as feedback


class FeedbackTests(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        db = patch.object(feedback, "DB", Path(root.name) / "inbox.sqlite3")
        db.start()
        self.addCleanup(db.stop)

    def save(self, i, person=0, at=1797263999000):
        return feedback.save_feedback(
            event=f"{i:064x}", group="a" * 64, name="群名", member=f"{person:064x}",
            author="群名片", identity="QQ 555", at=at, content=f"第 {i} 条",
        )

    def test_atomic_limit_and_dedup_on_concurrent_connections(self):
        with ThreadPoolExecutor(6) as pool:
            results = list(pool.map(self.save, range(12)))
        self.assertEqual(results.count("STORED"), 3)
        self.assertEqual(results.count("LIMIT"), 9)
        self.assertEqual(self.save(results.index("STORED")), "DUPLICATE")
        self.assertEqual(len(feedback.list_feedback()["items"]), 3)

    def test_cursor_keeps_tied_times_and_older_replays_ordered(self):
        self.assertEqual(feedback.list_feedback(), {"items": [], "next": None})
        for i in range(33):
            self.save(i, i)
        self.save(33, 33, at=1797263990000)
        first = feedback.list_feedback()
        self.assertEqual(len(first["items"]), 30)
        self.save(34, 34, at=1797264000000)
        second = feedback.list_feedback(*map(int, first["next"].split(".")))
        self.assertIsNone(second["next"])
        all_items = first["items"] + second["items"]
        self.assertEqual(len({item["id"] for item in all_items}), 34)
        self.assertEqual(all_items[-1]["content"], "第 33 条")
        self.assertEqual(set(all_items[0]), {"id", "at", "author", "identity", "groupName", "content"})
