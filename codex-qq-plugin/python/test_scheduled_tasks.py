import unittest
from datetime import datetime

from pydantic import ValidationError
from scheduled_tasks import TaskInput, plan, BEIJING


class SchedulingTests(unittest.TestCase):
    now = datetime(2030, 12, 31, 23, 55, tzinfo=BEIJING)
    row = {"id": "abc123abcd", "kind": "message", "body": "取快递", "frequency": "weekly",
           "due": int(datetime(2031, 1, 1, 10, tzinfo=BEIJING).timestamp()*1000)}

    def test_relative_time_crosses_year(self):
        row = plan([], self.now, "create", after_minutes=10, body="取快递")["row"]
        self.assertEqual(datetime.fromtimestamp(row["due"]/1000, BEIJING).isoformat(), "2031-01-01T00:05:00+08:00")

    def test_edit_preserves_other_fields(self):
        row = plan([self.row], self.now, "edit", selector="快递", body="取材料")["row"]
        self.assertEqual(row, {**{k:v for k,v in self.row.items() if k!="id"}, "body":"取材料"})

    def test_postpone_relative_to_original_due_and_resolve_reference(self):
        row=plan([self.row], self.now, "edit", selector="@latest", shift_minutes=30)["row"]
        self.assertEqual(row["due"], self.row["due"] + 30*60000)
        self.assertEqual(plan([self.row],self.now,"delete")["id"],self.row["id"])
        self.assertNotIn("action",plan([self.row,{**self.row,"id":"b"*10}],self.now,"delete"))

    def test_list_all_in_time_order(self):
        rows=[{**self.row,"id":f"{i:010x}","body":"🍵"*120,"due":self.row["due"]+1000*i} for i in range(16)]
        text=plan(list(reversed(rows)),self.now,"list")["text"]
        self.assertEqual(len(text.splitlines()),17)
        self.assertLessEqual(len(text.encode("utf-16-le"))//2,1500)
        self.assertLess(text.index(rows[0]["id"]),text.index(rows[-1]["id"]))

    def test_ambiguous_edit_or_delete_requires_clarification(self):
        rows=[self.row,{**self.row,"id":"a123b123c1"}]
        for action in ("edit","delete"):
            self.assertNotIn("action",plan(rows,self.now,action,selector="快递"))
            self.assertNotIn("action",plan(rows,self.now,action,selector="无人匹配"))
        self.assertEqual(plan(rows,self.now,"delete",selector=self.row["id"])["id"],self.row["id"])

    def test_missing_past_conflicting_or_invalid_time_does_not_create(self):
        for fields in ({},{"body":"喝水"},{"after_minutes":5},{"at":"昨天","body":"喝水"},
                       {"at":"2030-01-01T09:00","body":"喝水"},{"at":"2031-01-01T09:00","after_minutes":2,"body":"喝水"}):
            self.assertNotIn("action",plan([],self.now,"create",**fields))

    def test_change_only_the_audience(self):
        update = plan([self.row], self.now, "edit", selector="快递", audience="mentioned")
        self.assertEqual(update["audience"], "mentioned")
        self.assertEqual(update["row"]["body"], "取快递")
        with self.assertRaises(ValidationError):
            TaskInput(action="create", audience="MEMBER_OPENID")

    def test_model_cannot_set_recipient_and_unsupported_cadence(self):
        for fields in ({"recipient":"其他群"},{"groupId":"A"},{"frequency":"hourly"},{"after_minutes":-1}):
            with self.assertRaises(ValidationError):
                TaskInput(action="create",**fields)
