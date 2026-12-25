"""Offline action, scope and timing regressions for official warning bulletins."""
import unittest
from datetime import datetime
from unittest.mock import patch

from beijing_air_alerts import parse_article as beijing
from outdoor_warnings import report_red_hazards
from regional_air_alerts import TIANJIN, parse_article as tianjin
from test_beijing_air_alerts import page as bj_page, URL as BJ_URL
from test_regional_air_alerts import page as tj_page, URL as TJ_URL
from test_weather_alerts import warning
from warning_action import interpret
from weather_alerts import TZ, areas, decorate, parse_feed, weather_alerts

NOW = datetime(2026, 12, 24, 19, 26, 8, tzinfo=TZ)
LIFT = datetime(2026, 12, 25, 8, tzinfo=TZ)
TJ = TJ_URL.replace("202611/t20261107_7652064", "202612/t20261224_7695007")


def cma(heading, body, *, color="红色", effective="2026/12/24 19:00"):
    row = warning(color=color, stamp="20261224190000", body=body)
    row.update(headline="海淀区气象台" + heading, effective=effective)
    return parse_feed(dict(code=0, data=[row]), ["110108"], now=NOW)["alerts"][0]


class BulletinActions(unittest.TestCase):
    def test_tianjin_announcement_and_response_time(self):
        # 天津市生态环境局, t20261224_7695007. Keep only the deciding clauses.
        html = tj_page("12月25日8时起天津终止重污染天气应对响应",
                       "我市重污染天气应对指挥部发布橙色预警解除信息，从12月25日8时起终止Ⅱ级响应。")
        html = html.replace("2026-11-07 19:40:00", "2026-12-24 18:09:57")
        alert = tianjin(html, TJ, TIANJIN, NOW)
        self.assertEqual((alert["cancelled"], alert["color"], alert["effective"]),
                         (True, "橙色", LIFT.isoformat()))
        with patch("weather_alerts.fetch_feed", return_value=dict(code=0, data=[])), \
             patch("regional_air_alerts.fetch_tianjin", return_value=[alert]):
            actual = weather_alerts.invoke(dict(action="poll", codes=["120000"]))
        self.assertTrue(actual["ok"])
        self.assertEqual(actual["alerts"][0]["change"], "解除")

    def test_regional_title_can_be_generic_and_old_activation_is_not_lifting(self):
        body = ("我市重污染天气于11月7日20时起启动橙色预警，"
                "现发布橙色预警解除信息，从11月9日8时起，终止Ⅱ级响应。")
        alert = tianjin(tj_page("重污染天气预警通知", body), TJ_URL, TIANJIN,
                        datetime(2026, 11, 8, 12, tzinfo=TZ))
        self.assertTrue(alert["cancelled"])
        self.assertEqual(alert["effective"], "2026-11-09T08:00:00+08:00")

    def test_beijing_response_and_quoted_old_colour(self):
        html = bj_page("空气重污染预警通告",
                       "本市空气重污染红色预警信号将于明日8时解除。",
                       date="2026-11-09 20:00")
        alert = beijing(html, BJ_URL, datetime(2026, 11, 9, 21, tzinfo=TZ))
        self.assertTrue(alert["cancelled"])
        self.assertEqual(alert["effective"], "2026-11-10T08:00:00+08:00")

    def test_cma_lifting_in_reverse_order_or_only_in_text(self):
        for title, body in [
            ("发布大风红色预警解除信息", "风力已减弱。"),
            ("大风红色预警信号解除", "风力已减弱。"),
            ("发布解除大风红色预警的通知", "风力已减弱。"),
            ("发布关于解除大风红色预警信号的通知", "风力已减弱。"),
            ("解除此前发布的大风红色预警", "风力已减弱。"),
            ("发布大风红色预警", "此前发布的大风红色预警现已解除。"),
            ("发布大风红色预警", "大风预警（红色）已解除。"),
            ("解除大风红色预警", "原预警已解除。"),
            ("发布大风红色预警", "现解除此前发布的大风红色预警信号。"),
            ("发布大风红色预警", "经研判，大风红色预警信号现已解除。"),
            ("发布大风红色预警", "大风红色预警信号于12月24日19时正式解除。"),
        ]:
            with self.subTest(title=title, body=body):
                alert = cma(title, body)
                self.assertEqual((alert["hazard"],alert["change"]), ("大风","解除"))
                self.assertEqual(alert["deliveryEvent"]["stage"], "解除红色")
                self.assertNotIn("wave",alert["deliveryEvent"])

    def test_no_all_clear_from_qualifications_or_unrelated_events(self):
        for text in (
            "大风红色预警尚未解除。", "暂不解除大风红色预警。", "目前不具备解除大风预警的条件。",
            "预警解除另行通知。", "大风红色预警解除时间另行通知。", "预计明日解除大风预警。", "待大风预警解除后恢复开放。",
            "在大风红色预警解除之前请注意安全。", "若解除大风红色预警将另行通知。",
            "我区已解除暴雨黄色预警。", "终止防汛应急响应。", "昨日已解除大风红色预警。",
            "解除大风红色预警后方可通行。", "预警解除前禁止进入。",
        ):
            with self.subTest(text=text):
                self.assertFalse(cma("发布大风红色预警",text)["cancelled"])
        self.assertFalse(interpret("重污染天气预警通知", "橙色预警解除时间另行通知。", NOW, regional=True).cancelled)

    def test_replacement_is_active_and_carries_its_new_level(self):
        for text in ("解除大风红色预警，并发布大风黄色预警。",
                     "大风红色预警解除，改发大风黄色预警。",
                     "现解除大风红色预警，转为大风黄色预警。",
                     "终止大风红色预警信号，另发大风黄色预警信号。",
                     "大风红色预警解除后重新发布大风黄色预警。"):
            with self.subTest(text=text):
                alert = cma("发布大风红色预警", text)
                self.assertFalse(alert["cancelled"])
                self.assertEqual((alert["color"], alert["severity"]),("黄色",2))

    def test_announcement_day_boundary_and_unknown_time(self):
        for date in ("12月25日8时", "明日08:00", "25日08时00分"):
            with self.subTest(date=date):
                action = interpret("重污染天气预警通知", "从"+date+"起终止Ⅱ级响应。", NOW, regional=True)
                self.assertEqual(action.at, LIFT.isoformat())
        self.assertEqual(interpret("大风预警解除时间为12月25日8时", "", NOW, hazard="大风").at,
                         LIFT.isoformat())
        unknown = cma("发布大风红色预警", "大风红色预警将解除。")
        self.assertFalse(unknown["cancelled"])
        self.assertTrue(unknown["liftTimePending"])
        bad = interpret("大风红色预警将于12月25日24时61分解除", "", NOW, hazard="大风")
        self.assertFalse(bad.cancelled)
        self.assertTrue(bad.pending_time)
        stamp = datetime(2026,12,31,19,0,tzinfo=TZ)
        self.assertEqual(interpret("1月1日24时起解除预警", "",stamp).at,"2027-01-02T00:00:00+08:00")

    def test_red_expires_at_the_stated_time_not_on_announcement(self):
        alert = cma("发布大风红色预警解除信息", "从12月25日8时起解除大风红色预警。")
        self.assertEqual(alert["effective"], LIFT.isoformat())
        area = areas()["110108"]
        self.assertEqual(report_red_hazards([alert],area,"2026-12-24",NOW),["大风"])
        self.assertEqual(report_red_hazards([alert],area,"2026-12-25",LIFT),[])
        prior = decorate([alert],["110108"])[0]
        self.assertTrue(prior["cancelled"])
