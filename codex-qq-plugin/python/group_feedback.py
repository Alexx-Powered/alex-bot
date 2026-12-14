"""One-shot, fixed-command tools. Not registered with the conversational agent."""

import json
import os
import sqlite3
import sys
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path

DB = Path(".private/group-feedback.sqlite3")
CST = timezone(timedelta(hours=8))
PAGE = 30
LIMIT = 3


def save_feedback(
    event: str, group: str, name: str, member: str, author: str, identity: str,
    at: int, content: str,
) -> str:
    """Save a single verified group feedback event. The bridge supplies all identities."""
    if not (0 < len(content.strip()) <= 1500 and len(name) <= 160
            and len(author) <= 80 and 0 < len(identity) <= 48
            and all(len(key) == 64 for key in (event, group, member))):
        raise ValueError("INVALID_FEEDBACK")
    day = datetime.fromtimestamp(at / 1000, CST).date().isoformat()
    DB.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with closing(sqlite3.connect(DB, timeout=4, isolation_level=None)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("""CREATE TABLE IF NOT EXISTS feedback (
            id INTEGER PRIMARY KEY, event TEXT NOT NULL UNIQUE,
            group_key TEXT NOT NULL, group_name TEXT NOT NULL, member TEXT NOT NULL,
            author TEXT NOT NULL, identity TEXT NOT NULL, at INTEGER NOT NULL,
            day TEXT NOT NULL, content TEXT NOT NULL)""")
        db.execute("CREATE INDEX IF NOT EXISTS quota ON feedback(group_key,member,day)")
        db.execute("CREATE INDEX IF NOT EXISTS received ON feedback(at,id)")
        if db.execute("SELECT 1 FROM feedback WHERE event=?", (event,)).fetchone():
            return "DUPLICATE"
        count = db.execute(
            "SELECT COUNT(*) FROM feedback WHERE group_key=? AND member=? AND day=?",
            (group, member, day),
        ).fetchone()[0]
        if count >= LIMIT:
            return "LIMIT"
        db.execute(
            """INSERT INTO feedback(event,group_key,group_name,member,author,identity,at,day,content)
               VALUES(?,?,?,?,?,?,?,?,?)""",
            (event, group, name, member, author, identity, at, day, content),
        )
    return "STORED"


def list_feedback(before: int = 0, row: int = 0) -> dict:
    """Return one page of the administrator's inbox without private routing keys."""
    if not DB.exists():
        return {"items": [], "next": None}
    with closing(sqlite3.connect(DB.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        db.row_factory = sqlite3.Row
        query = "SELECT id,at,group_name AS groupName,author,identity,content FROM feedback"
        args = ()
        if before:
            query += " WHERE (at,id)<(?,?)"
            args = (before, row)
        entries = db.execute(query + " ORDER BY at DESC,id DESC LIMIT ?", (*args, PAGE + 1))
        items = [dict(item) for item in entries]
    cursor = None
    if len(items) > PAGE:
        items.pop()
        cursor = f"{items[-1]['at']}.{items[-1]['id']}"
    return {"items": items, "next": cursor}


if __name__ == "__main__":
    os.umask(0o077)
    payload = json.loads(sys.stdin.buffer.read(32769))
    if sys.argv[1:] == ["save"]:
        # Only the host invokes this isolated tool. No model, callbacks or agent state.
        from langchain_core.tools import tool

        response = {"code": tool(save_feedback).invoke(payload)}
    elif sys.argv[1:] == ["list"]:
        response = list_feedback(**payload)
    else:
        raise ValueError("INVALID_COMMAND")
    print(json.dumps(response, ensure_ascii=False))
