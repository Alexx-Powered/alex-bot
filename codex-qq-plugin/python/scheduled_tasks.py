"""Natural-language scheduling tools. Identity, persistence and transport belong to the bridge."""
from datetime import datetime, timedelta, timezone
from typing import Literal

from langchain_core.tools import tool
from pydantic import BaseModel, ConfigDict, Field

BEIJING = timezone(timedelta(hours=8))
FREQUENCIES = {"once": "单次", "daily": "每天", "weekly": "每周"}


class TaskInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["create", "list", "edit", "delete", "clarify"]
    kind: Literal["message", "reminder"] | None = None
    selector: str = Field(default="", max_length=160, description="原任务编号或正文关键词。用户明确指刚新增的一条可填 @latest；仅用代词时留空")
    body: str | None = Field(default=None, max_length=240, description="用户指定的正文；未要求改正文时留空")
    at: str | None = Field(default=None, max_length=40, description="北京时间下一次发生的 ISO 日期和时刻")
    after_minutes: int | None = Field(default=None, ge=1, le=525600, description="相对分钟数，与 at 二选一")
    shift_minutes: int | None = Field(default=None, ge=-525600, le=525600, description="编辑时相对原定时间的改变量，提前为负，推迟为正")
    audience: Literal["self", "mentioned", "group"] | None = Field(default=None, description="群内提醒的对象：提醒我选 self；本轮原生 @ 选 mentioned；明确取消点名选 group。修改其他字段时省略")
    frequency: Literal["once", "daily", "weekly"] | None = None


def display(row, preview=False):
    date = datetime.fromtimestamp(row["due"] / 1000, BEIJING).strftime("%Y-%m-%d %H:%M")
    body = row["body"]
    if preview and len(body) > 18:
        body = body[:18] + "…"
    label = "提醒" if row["kind"] == "reminder" else "消息"
    return f"{row['id']} {date} {FREQUENCIES[row['frequency']]}{label} {body}"


def plan(rows, now, action, kind=None, selector="", body=None, at=None, after_minutes=None, shift_minutes=None, frequency=None, audience=None):
    if action == "clarify":
        return {"text": "请具体说说要安排或改动哪一项，包括时间和要发的内容。可以选单次、每天或每周，消息会发在当前会话。"}
    if action == "list":
        items = sorted(rows, key=lambda item: (item["due"], item["id"]))
        lines = [display(row) for row in items]
        heading = "你在这里的全部定时任务（北京时间）\n"
        if len((heading + "\n".join(lines)).encode("utf-16-le")) > 3000:
            lines = [display(row, preview=True) for row in items]
        return {"text": heading + "\n".join(lines) if lines else "你在当前会话没有待发送的消息或提醒。"}
    old = {}
    if action in {"edit", "delete"}:
        needle = selector.strip().casefold()
        if needle == "@latest":
            matches = rows[-1:]
        elif not needle:
            matches = rows
        else:
            matches = [row for row in rows if row["id"] == needle] or [
                row for row in rows if needle in row["body"].casefold()]
        if len(matches) != 1:
            return {"text": "有多条符合，请先查看所有定时任务，再告诉我要改动的编号。" if matches else "没有找到这条任务。可以先问我这里有哪些定时任务，再用编号指定。"}
        old = matches[0]
        if action == "delete":
            return {"action": action, "id": old["id"]}
        if all(v is None for v in (body, kind, at, after_minutes, shift_minutes, frequency, audience)):
            return {"text": "请告诉我要改成什么时间、内容或重复方式。"}
    if sum(value is not None for value in (at, after_minutes, shift_minutes)) > 1 or (shift_minutes is not None and not old):
        return {"text": "请指定一个发送时间。"}
    try:
        if after_minutes is not None:
            due = now + timedelta(minutes=after_minutes)
        elif shift_minutes is not None:
            due = datetime.fromtimestamp(old["due"] / 1000, BEIJING) + timedelta(minutes=shift_minutes)
        elif at is not None:
            due = datetime.fromisoformat(at)
            if due.tzinfo is None:
                due = due.replace(tzinfo=BEIJING)
        else:
            due = datetime.fromtimestamp(old["due"] / 1000, BEIJING)
        if due <= now or due.year > 9998:
            raise ValueError()
        millis = int(due.timestamp() * 1000)
    except (KeyError, OverflowError, OSError, ValueError):
        return {"text": "请指定一个未来时间，例如明天上午九点。"}
    body = old.get("body", "") if body is None else body.strip()
    if not body or any(ord(ch) < 32 for ch in body):
        return {"text": "到点需要发送什么内容？"}
    row = {"due": millis, "body": body, "kind": kind or old.get("kind", "reminder"),
           "frequency": frequency or old.get("frequency", "once")}
    return {"action": action, "id": old.get("id"), "row": row, **({"audience": audience} if audience is not None else {})}


def scheduling_tool(packet, now, claim, selected):
    @tool(args_schema=TaskInput, return_direct=True)
    def manage_scheduled_task(**fields) -> str:
        """在当前会话为当前说话人新增定时消息/提醒、查看全部、修改或删除。跨会话代发、多项或不明确的需求选 clarify。仅操作本轮明确要求的任务。"""
        if not claim():
            return "每次只处理一项请求。"
        answer = plan(packet["scheduledTasks"], now, **fields)
        selected.update(kind="schedule", plan=answer, memory_text=answer.get("text", "已识别定时任务请求。"))
        return "已解析本轮请求。"
    count = packet.get("selectedGroupMemberCount", 0)
    if count:
        manage_scheduled_task.description += f" 本轮除机器人外选中了 {count} 个原生 @ 对象。仅选中一人时可用 mentioned。"
    return manage_scheduled_task
