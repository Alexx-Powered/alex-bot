"""Read the operative clause of an official bulletin, independently of its colour.

Both the CMA feed and regional air bulletins quote prior warnings. A reference
to an older issue is not a new activation. Publication and lifting times differ.
"""
import re
import unicodedata
from dataclasses import dataclass
from datetime import datetime, timedelta

_END = re.compile(r"解除|取消|终止|撤销")
_SIGNAL = r"预警(?:信号)?(?:[(【][白蓝黄橙红]色[)】])?"
_RESPONSE = r"(?:[IVX一二三四1-4]+级)?(?:应急|应对)?响应"
_NEGATIVE = re.compile(
    r"尚未|暂未|没有|并未|仍未|暂不|不予|不能|不得|未能|不会|不再|不宜|不具备|"
    r"(?:未|不)[予以正式决定]*$|(?:预计|可能|有望|拟|建议|考虑|能否|是否|"
    r"达到|符合|待|如果|若|直至|直到|此前|曾经|原定|上次|昨日|昨天).{0,28}$"
)
_NON_ACTION = re.compile(r"(?:前|之前)(?!发布)|后|之后|以来|为止|期间|另行|待定|的?(?:时间|条件|标准|程序|流程|规定|要求|权限|机制|方案|演练|可能)")
_CHANGE = re.compile(
    r"(?:改发|另发|改为发布|转为|改为|重新发布|再次发布|继续发布|并发布|现发布|(?:调整|变更|升级|降级|上调|下调)(?:为|至))"
    r"(?P<subject>[\u3400-\u9fff]{0,18}?)(?P<color>[白蓝黄橙红]色)(?:预警(?:信号)?|信号|$)(?!解除|取消|终止|撤销)"
)
_TIME = re.compile(
    r"(?:(?:(?:(?P<year>\d{4})年)?(?P<month>\d{1,2})月)?(?P<day>\d{1,2})日|"
    r"(?P<relative>今天|今日|明天|明日|次日|明晨|明早))?"
    r"(?P<hour>\d{1,2})(?:[时点](?:(?P<minute>\d{1,2})分)?|:(?P<clock>\d{2}))"
)
_SUFFIX = re.compile(r"(?:已|现|将|定|自|从|于|起|正式|予以|提前|即刻|立即|自动|决定|[0-9年月日时分点:今明天次晨早]){0,36}$")


@dataclass(frozen=True)
class Action:
    cancelled: bool = False
    at: str = ""
    replacement: str = ""
    pending_time: bool = False


def _when(match, published):
    hour = int(match["hour"])
    minute = int(match["minute"] or match["clock"] or 0)
    if hour > 24 or minute > 59 or (hour == 24 and minute):
        return None
    year = int(match["year"] or published.year)
    month = int(match["month"] or published.month)
    day = int(match["day"] or published.day)
    if not match["year"] and published.month == 12 and month == 1:
        year += 1
    if not match["month"] and day == 1 and published.day >= 28:
        month, year = (1, year+1) if month == 12 else (month+1, year)
    try:
        base = datetime(year, month, day, tzinfo=published.tzinfo)
    except ValueError:
        return None
    tomorrow = match["relative"] in ("明天", "明日", "次日", "明晨", "明早")
    return base + timedelta(days=int(tomorrow), hours=hour, minutes=minute)


def signal_name(subject):
    """Treat 解除此前发布的 and 发布关于解除 as actions, not hazard names."""
    tail = re.split(r"发布的?|气象台|气象局|解除|取消|终止|撤销", subject)[-1]
    return re.sub(r"[白蓝黄橙红]色(?:灾害)?$", "", tail.strip())


def _matches(subject, hazard):
    """Reject an unrelated hazard explicitly named next to the lift verb."""
    if not hazard:
        return True
    subject = signal_name(subject)
    return (not subject or subject.endswith(hazard) or
            bool(re.fullmatch(r"(?:本次|此次|当前|原有|原|该|上述|全部|所有|我市|本市|全市|现有|本区)*", subject)))


def _clauses(value):
    text = unicodedata.normalize("NFKC", value)
    text = re.sub(r"[^\S\n]+", "", text)
    text = re.sub(r"([时点分]起),", r"\1", text)
    return re.split(r"[,。;!?\n]|:(?!\d)", text)


def interpret(headline, body, published, *, hazard="", regional=False, title=""):
    """Identify the warning being ended, the action, and its effective instant.

    The colour of a replacement belongs to the new warning. An announced lift
    without a usable future time must never produce a green all-clear.
    """
    if not _END.search(headline + title + body):
        return Action()
    target = re.compile(_SIGNAL + ("|" + _RESPONSE if regional else ""))
    confirmed = scheduled = False
    at = None
    for source in dict.fromkeys((headline, title, body)):
        if not source:
            continue
        for clause in _clauses(source):
            # A single message can rescind red and immediately reissue orange.
            for change in _CHANGE.finditer(clause):
                prefix = clause[:change.start()]
                if ((confirmed or _END.search(prefix)) and _matches(change["subject"], hazard)
                        and not _NEGATIVE.search(prefix) and not _END.search(clause[change.end():])):
                    return Action(replacement=change["color"])
            for verb in _END.finditer(clause):
                left, right = clause[:verb.start()], clause[verb.end():]
                timing = re.match(r"的?时间(?:为|定于|是)", right)
                stated = _TIME.match(right, timing.end()) if timing else None
                # In “此前发布的…预警现已解除”, 此前 dates the issue, not the lift.
                context = left.rsplit("发布的", 1)[-1]
                if _NEGATIVE.search(context) or (not stated and _NON_ACTION.match(right)):
                    continue
                # Both “解除暴雨红色预警” and “发布暴雨红色预警解除信息”.
                before = list(target.finditer(left))
                after = target.search(right, 0, 54)
                if before and _SUFFIX.fullmatch(left[before[-1].end():]):
                    subject = left[:before[-1].start()]
                elif after and not _NON_ACTION.match(right[after.end():]):
                    subject = right[:after.start()]
                else:
                    continue
                if not _matches(subject, hazard):
                    continue
                confirmed = True
                # Only use a time governing this action. Skip e.g. "解除昨日
                # 10时发布的..." and the issue time in a quoted earlier notice.
                times = [m for m in _TIME.finditer(left)
                         if re.fullmatch(r"(?:起|开始)?(?:本市|全市|我市|全区|本区|全县|我区|我县|我省|全省|天津|北京市)?"
                                         r"(?:决定|将|现|正式|予以|提前|立即|自动|已)*", left[m.end():])]
                if stated or times:
                    stamp = _when(stated or times[-1], published)
                    if stamp:
                        at = stamp
                    else:
                        scheduled = True
                elif re.search(r"将|拟于|明早|明天|明日|次日|定于|计划", left):
                    scheduled = True
    if at:
        return Action(cancelled=True, at=at.isoformat())
    if scheduled:
        return Action(pending_time=True)
    return Action(cancelled=confirmed)
