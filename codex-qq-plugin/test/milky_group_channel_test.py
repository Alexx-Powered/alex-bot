"""Run in the NoneBot environment. The gateway and all group identities are synthetic."""
import asyncio
import json
from pathlib import Path
import sys
import tempfile
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import nonebot
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from nonebot.adapters.milky import Adapter, Bot
from nonebot.adapters.milky.config import ClientInfo
from nonebot.drivers import Request, Response

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python"))
from milky_group_channel import GroupAdapter, GroupChannel, group_message_text, FeedbackBuffer


class GroupSocketTest(unittest.IsolatedAsyncioTestCase):
    async def test_reconnect_replays_only_feedback_and_ack_clears_the_queue(self):
        channel = GroupChannel()
        self.addCleanup(channel.feedback.db.close)
        async def groups(no_cache):
            return [SimpleNamespace(group_id=80001, group_name="模拟群")]
        bot = SimpleNamespace(self_id="70001", get_group_list=groups)
        await channel.set_bot(bot)
        app = web.Application()
        app.router.add_get("/groups", channel.events)
        rule = dict(peer="80001", key="b"*64, revision=1, words=["大肥鱼"])
        subscription = dict(type="subscriptions", account="70001", peers=["80001"], feedback=[rule])
        async with TestClient(TestServer(app)) as client:
            async with client.ws_connect("/groups") as ws:
                self.assertEqual((await ws.receive_json(timeout=2))["type"], "roster")
                await ws.send_json(subscription)
                await ws.send_json({"type":"refresh"})
                await ws.receive_json(timeout=2)
            for _ in range(100):
                if channel.ws is None:
                    break
                await asyncio.sleep(0.01)
            self.assertIsNone(channel.ws)
            now = int(time.time())
            for i, text in enumerate(["大肥鱼 反馈 主服务断线了", "大肥鱼 发 天气 北京"]):
                data = SimpleNamespace(time=now, peer_id=80001, message_seq=i+1, sender_id=123,
                                       group_member=None, segments=[{"type":"text","data":{"text":text}}])
                await channel.incoming(bot, SimpleNamespace(self_id=70001, time=now, data=data))
            async with client.ws_connect("/groups") as ws:
                await ws.receive_json(timeout=2)
                await ws.send_json(subscription)
                frame = await ws.receive_json(timeout=2)
                self.assertEqual((frame["type"], frame["seq"]), ("feedback","1"))
                await ws.send_json(dict(type="feedback_done", account="70001", peer="80001", seq="1"))
                await ws.send_json({"type":"refresh"})
                self.assertEqual((await ws.receive_json(timeout=2))["type"], "roster")
                self.assertFalse(channel.feedback.sent)
                self.assertEqual(channel.feedback.db.execute("SELECT count(*) FROM pending").fetchone()[0], 0)

    async def test_feedback_while_controller_disconnected_uses_last_enabled_rules(self):
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            channel = GroupChannel(runtime)
            bot = SimpleNamespace(self_id="70001")
            await channel.set_bot(bot)
            channel.groups = {"80001": "群名", "80002": "停用"}
            rule = dict(peer="80001", key="a"*64, revision=1, words=["大肥鱼"])
            channel.feedback_rules = {"80001": rule}
            channel.clear_subscription()
            now = int(time.time())
            for i, text in enumerate(["大肥鱼 反馈 未收到预报", "大肥鱼 ISSUE 第二条", "大肥鱼 普通命令",
                                      "反馈 未唤醒", "大肥鱼 反馈 停用群", "小肥鱼 反馈 错词"]):
                data = SimpleNamespace(time=now, message_seq=i+1, sender_id=555,
                                       group_member=SimpleNamespace(card="名片", nickname="昵称"),
                                       peer_id=80002 if i == 4 else 80001,
                                       segments=[{"type":"text", "data":{"text":text}}])
                await channel.incoming(bot, SimpleNamespace(self_id=70001, time=now, data=data))
            channel.feedback.db.close()
            queue = FeedbackBuffer(runtime)
            frames = []
            async def send(frame):
                frames.append(frame)
            ws = SimpleNamespace(closed=False, send_json=send)
            await queue.flush(ws, bot.self_id, channel.feedback_rules)
            self.assertEqual([f["seq"] for f in frames], ["1", "2"])
            self.assertEqual(frames[0]["senderName"], "名片")
            self.assertEqual(frames[0]["type"], "feedback")
            queue.done("70001", "80001", "1")
            queue.sent.clear()
            await queue.flush(ws, bot.self_id, {"80001": dict(rule, words=[])})
            self.assertEqual(len(frames), 2)
            self.assertEqual(queue.db.execute("SELECT count(*) FROM pending").fetchone()[0], 0)
            queue.db.close()

    def test_markdown_tail_and_target_are_bound_to_native_qq_segments(self):
        prefix = "小瘦鱼 一分钟后提醒 "
        mention = {"type": "mention", "data": {"user_id": 70001, "name": "小瘦鱼"}}
        body = prefix + "[@小瘦鱼](mqqapi://markdown/mention?at_type=1&at_tinyid=70001) 交作业"
        parts = [{"type": "text", "data": {"text": prefix}}, mention, {"type": "text", "data": {"text": " "}}]
        frame = lambda card: parts + [{"type": "markdown", "data": {"content": card}}]
        self.assertEqual(group_message_text(frame(body), "70001"), (
            prefix + "〔所选群成员〕 交作业", ["70001"], True))
        self.assertEqual(group_message_text(frame(body.replace("70001", "80002")), "70001"), (
            prefix + "〔所选群成员〕", ["70001"], True))
        self.assertEqual(group_message_text([{"type": "markdown", "data": {"content": body}}], "70001"), ("", [], False))

    async def test_subscription_dispatch_and_receipts(self):
        nonebot.init(driver="~aiohttp", log_level="CRITICAL")
        driver = nonebot.get_driver()
        driver.register_adapter(GroupAdapter)
        adapter = driver._adapters["Milky"]
        setup = Request("GET", "ws://localhost/event", timeout=30)
        adapter.websocket(setup)
        self.assertIsNone(setup.timeout.read)
        bot = Bot(adapter, "70001", ClientInfo(host="127.0.0.1", port=1))
        channel = GroupChannel()
        self.addCleanup(channel.feedback.db.close)
        nonebot.on_message(block=False).handle()(channel.incoming)
        nonebot.on_message(block=False).handle()(channel.incoming_friend)
        nonebot.on("meta", block=False).handle()(channel.account_offline)
        app = web.Application()
        app.router.add_get("/groups", channel.events)
        timestamp = int(time.time())
        sequence = 9007199254740993
        calls = []
        requests = []
        started, release = asyncio.Event(), asyncio.Event()

        async def request(_adapter, req):
            api = str(req.url).split("/")[-1]
            requests.append(api)
            if api == "get_group_list":
                data = {"groups": [{"group_id": 80001, "group_name": "测试群",
                                    "member_count": 3, "max_member_count": 20}]}
            elif api == "send_private_message":
                calls.append(json.loads(req.content))
                data = {"message_seq": sequence + 3, "time": timestamp}
            elif api == "send_group_message":
                calls.append(json.loads(req.content))
                self.assertEqual(req.timeout, 210)
                if calls[-1]["message"][0]["data"].get("text") == "签名异常":
                    return Response(200, content=json.dumps({"status": "failed", "retcode": -1,
                        "message": "UrlSignException: Signing service is temporarily unavailable (private)"}).encode())
                started.set()
                await release.wait()
                data = {"message_seq": sequence + 1, "time": timestamp}
            else:
                self.fail(api)
            return Response(200, content=json.dumps({"status": "ok", "retcode": 0, "data": data}).encode())

        with patch.object(Adapter, "request", new=request):
            await channel.set_bot(bot)
            async with TestClient(TestServer(app)) as client:
                async with client.ws_connect("/groups") as ws:
                    group = {"number": "80001", "name": "测试群"}
                    self.assertEqual((await ws.receive_json(timeout=2))["groups"], [group])
                    await ws.send_json({"type": "refresh"})
                    self.assertEqual((await ws.receive_json(timeout=2))["groups"], [group])
                    await ws.send_json({"type": "subscriptions", "account": "70001", "peers": [],
                                        "verification": {"peer": "", "command": "群连接核验 test", "probe": True}})
                    armed = await ws.receive_json(timeout=2)
                    self.assertEqual((armed["type"], armed["account"]), ("probe_ready","70001"))
                    await ws.send_json({"type": "subscriptions", "account": "70001", "peers": ["80001"]})
                    payload = {"type": "deliver", "request": "fixture", "account": "70001", "peer": "80001",
                               "parts": [{"type": "text", "text": "天气"}, {"type": "image", "base64": "AQID"}]}
                    await ws.send_json(payload)
                    await asyncio.wait_for(started.wait(), 2)
                    await ws.send_json({"type": "refresh"})
                    self.assertEqual((await ws.receive_json(timeout=2))["groups"], [group])
                    release.set()
                    self.assertEqual((await ws.receive_json(timeout=2))["seq"], str(sequence + 1))
                    self.assertEqual(calls[0]["group_id"], 80001)
                    self.assertEqual(calls[0]["message"][1]["data"]["uri"], "base64://AQID")
                    await ws.send_json(dict(payload, peer="80002"))
                    self.assertEqual((await ws.receive_json(timeout=2))["outcome"], "cancelled")
                    self.assertEqual(len(calls), 1)
                    incoming = {"time": timestamp, "message_seq": sequence, "sender_id": 80002, "peer_id": 80001,
                                "message_scene": "group", "segments": [{"type": "mention", "data": {"user_id": 70001}},
                                {"type": "text", "data": {"text": "/ping"}}]}
                    sample = Adapter.json_to_event({"time": timestamp, "self_id": 70001,
                                                    "event_type": "message_receive", "data": incoming})
                    await asyncio.wait_for(bot.handle_event(sample), 3)
                    frame = await ws.receive_json(timeout=2)
                    self.assertEqual((frame["seq"], frame["text"], frame["mentioned"]), (str(sequence), "/ping", True))
                    native = dict(incoming, message_seq=sequence+2, segments=[
                        {"type": "mention", "data": {"user_id": 70001}},
                        {"type": "text", "data": {"text": "十分钟后提醒 "}},
                        {"type": "mention", "data": {"user_id": 80003}},
                        {"type": "text", "data": {"text": " 交作业"}}])
                    event = Adapter.json_to_event({"time": timestamp, "self_id": 70001,
                                                   "event_type": "message_receive", "data": native})
                    await bot.handle_event(event)
                    native_frame = await ws.receive_json(timeout=2)
                    self.assertEqual(native_frame["text"], "十分钟后提醒 〔所选群成员〕 交作业")
                    self.assertEqual(native_frame["mentionedMembers"], ["80003"])
                    self.assertTrue(native_frame["mentioned"])
                    for target in ("80003", str(incoming["sender_id"])):
                        await ws.send_json(dict(payload, parts=[{"type": "mention", "userId": target},
                                                                {"type": "text", "text": "提醒：交作业"}]))
                        self.assertEqual((await ws.receive_json(timeout=2))["outcome"], "accepted")
                        self.assertEqual(calls[-1], {"group_id": 80001, "message": [
                            {"type": "mention", "data": {"user_id": int(target)}},
                            {"type": "text", "data": {"text": "提醒：交作业"}}]})
                    await ws.send_json(dict(payload, parts=[{"type": "text", "text": "签名异常"}]))
                    rejection = await ws.receive_json(timeout=2)
                    self.assertEqual((rejection["outcome"], rejection.get("reason")), ("rejected", "signature"))
                    self.assertNotIn("private", json.dumps(rejection))
                    # Friend and group may have the exact same numeric ID.
                    owner = dict(type="subscriptions", account="70001", peers=["80001"], ownerPeer="80001")
                    await ws.send_json(owner)
                    await ws.send_json({"type": "refresh"})
                    await ws.receive_json(timeout=2)

                    async def friend(scene, number, sender, text):
                        data = {"time": timestamp, "message_seq": sequence+7, "sender_id": sender, "peer_id": number,
                                "message_scene": scene, "segments": [{"type": "text", "data": {"text": text}}]}
                        ev = Adapter.json_to_event({"time": timestamp, "self_id": 70001,
                                                    "event_type": "message_receive", "data": data})
                        await asyncio.wait_for(bot.handle_event(ev), 2)

                    await friend("friend", 80002, 80002, "stranger")
                    await friend("friend", 80001, 70001, "echo")
                    await friend("friend", 80001, 80002, "mismatch")
                    await friend("temp", 80001, 80001, "temporary")
                    await friend("friend", 80001, 80001, "主人指令")
                    private = await ws.receive_json(timeout=2)
                    self.assertEqual((private["type"], private["text"], private["sender"]),
                                     ("friend", "主人指令", "80001"))
                    await ws.send_json(dict(payload, type="deliver_friend", peer="80002"))
                    self.assertEqual((await ws.receive_json(timeout=2))["outcome"], "cancelled")
                    await ws.send_json(dict(payload, type="deliver_friend"))
                    self.assertEqual((await ws.receive_json(timeout=2))["outcome"], "accepted")
                    self.assertEqual(requests[-1], "send_private_message")
                    self.assertEqual(calls[-1]["user_id"], 80001)
                    self.assertNotIn("group_id", calls[-1])
                    self.assertEqual(calls[-1]["message"][1]["data"]["uri"], "base64://AQID")
                    await ws.send_json(dict(owner, ownerPeer=None))
                    await ws.send_json(dict(payload, type="deliver_friend"))
                    self.assertEqual((await ws.receive_json(timeout=2))["outcome"], "cancelled")
                    before = list(requests)
                    event = {"time": timestamp, "self_id": 70001, "event_type": "bot_offline",
                             "data": {"reason": "synthetic reason must stay private"}}
                    await asyncio.wait_for(bot.handle_event(Adapter.json_to_event(event.copy())), 2)
                    notice = {"type": "account_offline", "account": "70001", "at": timestamp * 1000}
                    self.assertEqual(await ws.receive_json(timeout=2), notice)
                    await bot.handle_event(Adapter.json_to_event(dict(event, time=timestamp+1)))
                    self.assertEqual(channel.last_offline, notice)
                    self.assertEqual(requests, before)
                async with client.ws_connect("/groups") as ws:
                    self.assertEqual(await ws.receive_json(timeout=2), notice)


if __name__ == "__main__":
    unittest.main()
