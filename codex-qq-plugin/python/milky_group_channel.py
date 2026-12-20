"""Route subscribed groups and the operator-bound owner friend over the local socket."""
import asyncio
from contextlib import suppress
import json
import os
import re
import sqlite3
from pathlib import Path
import time
import unicodedata

import nonebot
from aiohttp import WSMsgType, web
from nonebot.adapters.milky import Adapter, Bot, MessageSegment
from nonebot.adapters.milky.event import BotOfflineEvent, FriendMessageEvent, GroupMessageEvent
from nonebot.adapters.milky.exception import ActionFailed
from nonebot.drivers import Timeout


NATIVE_AT_LINK = re.compile(
    r"\[@[^\]\r\n]{1,128}\]\(mqqapi://markdown/mention\?at_type=1&at_tinyid=([1-9][0-9]{0,18})\)"
)


def group_message_text(segments, self_id):
    """QQ may deliver the text after the final mention only inside a Markdown segment."""
    native = [str(part["data"]["user_id"]) for part in segments if part["type"] == "mention"]
    cards = [part["data"].get("content", "") for part in segments if part["type"] == "markdown"]
    if (native and len(cards) == 1 and isinstance(cards[0], str) and len(cards[0]) <= 8000
            and all(part["type"] in ("text", "mention", "markdown") for part in segments)):
        pieces = NATIVE_AT_LINK.split(cards[0])
        # Bind only IDs corroborated by the actual native segments, in order.
        if pieces[1::2] == native:
            segments = [{"type": "mention", "data": {"user_id": value}} if index % 2 else
                        {"type": "text", "data": {"text": value}} for index, value in enumerate(pieces)]
    members, words = [], []
    has_prefix = False
    for part in segments:
        kind, data = part["type"], part["data"]
        if kind == "text":
            word = data.get("text", "")
            words.append(word)
            has_prefix = has_prefix or bool(word.strip())
        elif kind in ("mention", "mention_all"):
            member = str(data.get("user_id")) if kind == "mention" else None
            if member != self_id or has_prefix:
                members.append(member)
                words.append("〔所选群成员〕")
    return "".join(words).strip(), members, self_id in native


class GroupAdapter(Adapter):
    def websocket(self, setup):
        # Group events can be silent for hours. A quiet socket is still valid.
        setup.timeout = Timeout(read=None, close=10)
        return super().websocket(setup)

    async def request(self, setup):
        if setup.url.path.endswith("/send_group_message"):
            setup.timeout = 210
        return await super().request(setup)


def is_feedback(text, mentioned, words):
    # Local prefilter for an outage. The business service rechecks addressing and command.
    raw = unicodedata.normalize("NFC", text.strip())
    parts = raw.split(maxsplit=1)
    if len(parts) == 2 and parts[0].lower() in {w.lower() for w in words}:
        raw = parts[1]
    elif not mentioned:
        return False
    return bool(re.match(r"^(?:反馈/issue|/?(?:反馈|issue))(?:\s|$)", raw, re.I))


class FeedbackBuffer:
    """Only hold explicit feedback until the main service confirms consumption."""

    def __init__(self, runtime):
        file = runtime / "feedback-queue.sqlite3" if runtime else ":memory:"
        if runtime:
            file.touch(mode=0o600, exist_ok=True)
        self.db = sqlite3.connect(file)
        self.db.execute("""CREATE TABLE IF NOT EXISTS pending(
            account TEXT, peer TEXT, seq TEXT, at INTEGER, frame TEXT,
            PRIMARY KEY(account,peer,seq))""")
        self.sent = set()

    def enqueue(self, frame):
        with self.db:
            self.db.execute("DELETE FROM pending WHERE at<=?", (int(time.time()*1000)-7*86400000,))
            if self.db.execute("SELECT COUNT(*) FROM pending").fetchone()[0] >= 1024:
                return False
            self.db.execute("INSERT OR IGNORE INTO pending VALUES(?,?,?,?,?)",
                            (frame["account"], frame["peer"], frame["seq"], frame["at"],
                             json.dumps(frame, ensure_ascii=False)))
        return True

    def done(self, account, peer, seq):
        key = account, peer, seq
        self.sent.discard(key)
        with self.db:
            self.db.execute("DELETE FROM pending WHERE account=? AND peer=? AND seq=?", key)

    async def flush(self, ws, account, rules):
        # A controller restart or changed subscription must not turn stored text into chat.
        for row in self.db.execute("SELECT account,peer,seq,at,frame FROM pending ORDER BY rowid"):
            if ws.closed or len(self.sent) >= 8:
                break
            key = row[:3]
            if key in self.sent:
                continue
            frame = json.loads(row[4])
            rule = rules.get(frame["peer"])
            if (row[0] != account or row[3] <= time.time()*1000-7*86400000 or not rule
                    or any(frame[k] != rule[k] for k in ("key", "revision"))
                    or not is_feedback(frame["text"], frame["mentioned"], rule["words"])):
                self.done(*key)
                continue
            self.sent.add(key)
            await ws.send_json(frame)


class GroupChannel:
    def __init__(self, runtime=None):
        try:
            self.feedback = FeedbackBuffer(runtime)
        except (OSError, sqlite3.Error):
            # A damaged scratch queue must not take the QQ gateway down.
            self.feedback = FeedbackBuffer(None)
        self.feedback_rules = {}
        self.subscribed = False
        self.bot = self.ws = None
        self.last_bot = self.offline_session = None
        self.last_offline = None
        self.groups = {}
        self.peers = set()
        self.owner_peer = None
        self.verification = None
        self.changed = asyncio.Event()
        self.resource_slots = asyncio.Semaphore(2)

    def clear_subscription(self):
        self.peers.clear()
        self.owner_peer = None
        self.subscribed = False
        self.feedback.sent.clear()
        self.verification = None

    async def set_bot(self, bot):
        self.bot = bot
        self.feedback_rules.clear()
        if bot is not None:
            self.last_bot = bot
        self.groups = {}
        self.clear_subscription()
        if self.ws is not None and not self.ws.closed:
            await self.ws.send_json({"type": "offline"})
        self.changed.set()

    async def account_offline(self, bot: Bot, event: BotOfflineEvent):
        if bot is not self.last_bot or str(event.self_id) != bot.self_id or self.offline_session is bot:
            return
        if not time.time() - 900 <= event.time <= time.time() + 5:
            return
        self.offline_session = bot
        self.last_offline = {"type": "account_offline", "account": bot.self_id, "at": event.time * 1000}
        await self.replay_offline()

    async def replay_offline(self):
        frame, ws = self.last_offline, self.ws
        if frame and frame["at"] >= (time.time() - 900) * 1000 and ws and ws.prepared and not ws.closed:
            with suppress(ConnectionError, RuntimeError):
                await ws.send_json(frame)

    async def roster(self, ws):
        while not ws.closed:
            self.changed.clear()
            bot = self.bot
            if bot is not None:
                try:
                    rows = await asyncio.wait_for(bot.get_group_list(no_cache=True), 8)
                    if self.bot is bot:
                        self.groups = {str(row.group_id): row.group_name[:80] for row in rows}
                        await ws.send_json({"type": "roster", "account": bot.self_id,
                                            "groups": [{"number": k, "name": v} for k, v in self.groups.items()]})
                except Exception:
                    if ws.closed:
                        return
                    if self.bot is bot:
                        self.groups.clear()
                        await ws.send_json({"type": "roster_error"})
            with suppress(asyncio.TimeoutError):
                await asyncio.wait_for(self.changed.wait(), 30)

    async def events(self, request):
        if self.ws is not None and not self.ws.closed:
            raise web.HTTPConflict()
        ws = web.WebSocketResponse(max_msg_size=8*1024*1024, heartbeat=15, compress=False)
        self.ws = ws
        poll = None
        deliveries = set()

        async def reply(data):
            delivery_at = time.time_ns()//1_000_000
            receipt = await self.deliver(data)
            receipt.update(deliveryAt=delivery_at, returnedAt=time.time_ns()//1_000_000)
            if not ws.closed:
                with suppress(ConnectionError, RuntimeError):
                    await ws.send_json(receipt)

        try:
            await ws.prepare(request)
            await self.replay_offline()
            poll = asyncio.create_task(self.roster(ws))
            async for packet in ws:
                if packet.type != WSMsgType.TEXT:
                    break
                data = packet.json()
                if data.get("type") == "subscriptions":
                    if self.bot and data.get("account") == self.bot.self_id:
                        self.peers = set(data["peers"]).intersection(self.groups)
                        peer = data.get("ownerPeer")
                        self.owner_peer = peer if (isinstance(peer, str) and re.fullmatch(r"[1-9][0-9]{0,18}", peer)
                                                   and int(peer) < 2**63 and peer != self.bot.self_id) else None
                        self.feedback_rules = {r["peer"]: r for r in data.get("feedback", [])
                                               if r["peer"] in self.peers}
                        self.subscribed = True
                        await self.feedback.flush(ws, self.bot.self_id, self.feedback_rules)
                        self.verification = data.get("verification")
                        if self.verification and self.verification.get("probe"):
                            await ws.send_json({"type": "probe_ready", "account": self.bot.self_id,
                                                "command": self.verification["command"]})
                elif data.get("type") == "feedback_done":
                    if self.bot and self.subscribed and data.get("account") == self.bot.self_id:
                        self.feedback.done(data["account"], data["peer"], data["seq"])
                        await self.feedback.flush(ws, self.bot.self_id, self.feedback_rules)
                elif data.get("type") == "refresh":
                    self.changed.set()
                elif data.get("type") in ("deliver", "deliver_friend"):
                    if len(deliveries) >= 4:
                        await ws.send_json({"type": "receipt", "request": data.get("request"), "outcome": "cancelled"})
                        continue
                    task = asyncio.create_task(reply(data))
                    deliveries.add(task)
                    task.add_done_callback(deliveries.discard)
                else:
                    break
        finally:
            self.clear_subscription()
            self.ws = None
            for task in deliveries:
                task.cancel()
            await asyncio.gather(*deliveries, return_exceptions=True)
            if poll is not None:
                poll.cancel()
                with suppress(asyncio.CancelledError, ConnectionError):
                    await poll
            await ws.close()
        return ws

    async def deliver(self, data):
        bot, peer = self.bot, data.get("peer")
        ack = {"type": "receipt", "request": data.get("request"), "outcome": "cancelled"}
        private = data.get("type") == "deliver_friend"
        if not bot or bot.self_id != data.get("account"):
            return ack
        if private:
            if not self.subscribed or not self.owner_peer or peer != self.owner_peer:
                return ack
        elif peer not in self.peers or peer not in self.groups:
            return ack
        if data.get("deadline") is not None and time.time()*1000 >= data["deadline"]:
            return ack
        segments = []
        for item in data["parts"]:
            if item["type"] == "text":
                segments.append(MessageSegment.text(item["text"]))
            elif item["type"] == "mention" and not private:
                user = item.get("userId")
                if not isinstance(user, str) or not user.isascii() or not user.isdecimal() or not 1 <= len(user) <= 19 or not 0 < int(user) < 2**63:
                    return ack
                segments.append(MessageSegment.mention(int(user)))
            elif item["type"] == "image":
                segments.append(MessageSegment.image(base64=item["base64"]))
            elif item["type"] == "video":
                segments.append(MessageSegment.video(base64=item["base64"]))
            else:
                return ack
        try:
            call = (bot.send_private_message(user_id=int(peer), message=segments) if private else
                    bot.send_group_message(group_id=int(peer), message=segments))
            result = await asyncio.wait_for(call, 215)
            return dict(ack, outcome="accepted", seq=str(result.message_seq))
        except ActionFailed as failure:
            code = failure.info.get("retcode")
            result = dict(ack, outcome="rejected", retcode=code if type(code) is int else None)
            message = failure.info.get("message")
            if isinstance(message, str) and ("UrlSignException" in message or
                                              "Signing service is temporarily unavailable" in message):
                result["reason"] = "signature"
            return result
        except Exception:
            return dict(ack, outcome="unknown")

    async def incoming(self, bot: Bot, event: GroupMessageEvent):
        received_at = time.time_ns()//1_000_000
        peer = str(event.data.peer_id)
        ws = self.ws
        if self.bot is not bot or str(event.self_id) != bot.self_id or event.data.sender_id == event.self_id:
            return
        if self.offline_session is bot and event.time * 1000 > self.last_offline["at"]:
            self.offline_session = None
        if peer not in self.groups:
            return
        segments = event.data.segments
        text, members, mentioned = group_message_text(segments, bot.self_id)
        member = event.data.group_member
        name = (member.card.strip() or member.nickname)[:80] if member else ""
        rule = self.feedback_rules.get(peer)
        if rule and is_feedback(text, mentioned, rule["words"]):
            at = event.data.time * 1000
            if not received_at - 300000 < at <= received_at + 60000 or len(text) > 1500:
                return
            frame = dict(type="feedback", account=bot.self_id, peer=peer, seq=str(event.data.message_seq),
                         at=at, receivedAt=received_at, sender=str(event.data.sender_id), senderName=name,
                         text=text, mentioned=mentioned, key=rule["key"], revision=rule["revision"])
            try:
                buffered = self.feedback.enqueue(frame)
            except sqlite3.Error:
                buffered = False
            if buffered:
                if ws and not ws.closed and self.subscribed:
                    await self.feedback.flush(ws, bot.self_id, self.feedback_rules)
                return
        if ws is None or ws.closed:
            return
        verification = self.verification
        verifying = verification and verification["peer"] in ("", peer) and verification["command"] == text
        if not verifying and peer not in self.peers:
            return
        media = [] if verifying else await self.incoming_media(bot, segments)
        if not text and media:
            text = "[语音]" if any(m["kind"] == "audio" for m in media) else "[图片]"
        if not text or len(text)>4000 or self.ws is not ws or ws.closed or self.bot is not bot:
            return
        if not verifying and peer not in self.peers:
            return
        await ws.send_json({"type": "message", "account": bot.self_id, "peer": peer,
                            "sender": str(event.data.sender_id), "seq": str(event.data.message_seq),
                            "at": event.data.time*1000, "receivedAt": received_at, "text": text, "mentioned": mentioned, "mentionedMembers": members[:100], "media": media})

    async def incoming_friend(self, bot: Bot, event: FriendMessageEvent):
        ws, peer = self.ws, self.owner_peer
        data = event.data
        received_at = time.time_ns() // 1_000_000
        at = data.time * 1000
        if (not peer or not self.subscribed or not ws or ws.closed or bot is not self.bot
                or str(event.self_id) != bot.self_id or data.message_scene != "friend"
                or str(data.peer_id) != peer or str(data.sender_id) != peer or peer == bot.self_id
                or not received_at - 300000 < at <= received_at + 60000):
            return
        text = "".join(seg["data"]["text"] for seg in data.segments if seg["type"] == "text").strip()
        if len(text) > 4000:
            return
        media = await self.incoming_media(bot, data.segments)
        if not text and media:
            text = "[语音]" if any(m["kind"] == "audio" for m in media) else "[图片]"
        if (not text or self.ws is not ws or ws.closed or self.bot is not bot
                or self.owner_peer != peer or not self.subscribed):
            return
        await ws.send_json({"type": "friend", "account": bot.self_id, "peer": peer, "sender": peer,
                            "seq": str(data.message_seq), "at": at, "receivedAt": received_at,
                            "text": text, "media": media})

    async def incoming_media(self, bot, segments):
        media = []
        for seg in segments:
            kind = {"record": "audio", "image": "image"}.get(seg["type"])
            if not kind or len(media) >= 4:
                continue
            resource = seg["data"].get("resource_id")
            if resource:
                try:
                    url = await asyncio.wait_for(self.resource_url(bot, resource), 3)
                    media.append({"kind": kind, "url": url, "animated": seg["data"].get("sub_type") == "sticker"})
                except Exception:
                    pass
        return media

    async def resource_url(self, bot, resource):
        async with self.resource_slots:
            return await bot.get_resource_temp_url(resource_id=resource)


def main():
    runtime = Path(os.environ["RUNTIME_DIRECTORY"])
    token = (Path(os.environ["CREDENTIALS_DIRECTORY"]) / "milky.token").read_text().strip()
    nonebot.init(driver="~aiohttp", log_level="CRITICAL", milky_clients=[
        {"host": "127.0.0.1", "port": 19437, "access_token": token}
    ])
    driver = nonebot.get_driver()
    driver.register_adapter(GroupAdapter)
    channel = GroupChannel(runtime)
    matcher = nonebot.on_message(block=False)
    matcher.handle()(channel.incoming)
    nonebot.on_message(block=False).handle()(channel.incoming_friend)
    # Milky 1.3.0 calls this event type "meta".
    nonebot.on("meta", block=False).handle()(channel.account_offline)
    app = web.Application()
    app.router.add_get("/groups", channel.events)
    runner = web.AppRunner(app, access_log=None)

    def state(value):
        path = runtime / "status.tmp"
        path.write_text(value + "\n")
        path.replace(runtime / "status")

    @driver.on_startup
    async def startup():
        await runner.setup()
        path = runtime / "groups.sock"
        await web.UnixSite(runner, str(path)).start()
        path.chmod(0o660)

    @driver.on_shutdown
    async def shutdown():
        if channel.ws is not None:
            await channel.ws.close()
        await runner.cleanup()
        channel.feedback.db.close()

    @driver.on_bot_connect
    async def connected(bot: Bot):
        await channel.set_bot(bot)
        state("connected")

    @driver.on_bot_disconnect
    async def disconnected(bot: Bot):
        if channel.bot is bot:
            await channel.set_bot(None)
            state("awaiting_gateway")

    state("awaiting_gateway")
    nonebot.run()


if __name__ == "__main__":
    main()
