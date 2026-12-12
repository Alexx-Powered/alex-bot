"""Bounded cached-classroom recommendations. No network, credentials or model."""
import re
import unicodedata
from datetime import datetime, timedelta, timezone
from typing import Annotated, Literal
from langchain.tools import tool
from pydantic import BaseModel, ConfigDict, Field
import campus_planner as plan
from campus_planner import grade_label, window_label
from campus_classrooms import CampusError
from campus_regions import resolve_regions,room_region,room_address,REGIONS

TZ = timezone(timedelta(hours=8))
SCHEMA = 'buaa-recommendations.v1'


class RecommendationArgs(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    date: Annotated[str, Field(pattern=r'^(?:\d{4}-\d{2}-\d{2})?$')] = ''
    session: Literal['now', 'morning', 'afternoon', 'evening'] = 'now'
    limit: Annotated[int, Field(ge=1, le=12)] = 8
    exclude_room: Annotated[str, Field(max_length=64,pattern=r'^[\w（）()· .-]*$')] = ''
    building: Annotated[str, Field(min_length=1,max_length=64,pattern=r'^[\w（）()· .-]+$')] = '三号楼'
    regions: Annotated[list[Annotated[str,Field(min_length=1,max_length=32,pattern=r'^[\w（）()· .-]+$')]],Field(max_length=12)] = []


def timestamp(value):
    result = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if result.tzinfo is None:
        raise ValueError('Timezone required')
    return result.astimezone(TZ)


def recommend(snapshot, args, now, request_text=None):
    args = RecommendationArgs.model_validate(args)
    current = timestamp(now)
    day = args.date or current.date().isoformat()
    selected,building=resolve_regions(snapshot,args.building,args.regions,request_text)
    result = dict(schema_version=SCHEMA, ok=False, code='CAMPUS_CACHE_EMPTY', date=day,building=building,
                  regions=selected,missing_regions=[],
                  now=current.isoformat(), fetched_at='', session='', candidates=[],
                  message='没有这一天的教室缓存，请先发送“查空教室”并指定对应日期。')

    def fail(code, message):
        result.update(code=code, message=message)
        return result

    if day < current.date().isoformat():
        return fail('CAMPUS_DATE_PASSED', '这一天已经结束，请查询今天的教室数据。')
    if not snapshot or snapshot.get('date') != day or snapshot.get('ok') is not True:
        return result
    fetched = timestamp(snapshot['fetched_at'])
    result['fetched_at'] = fetched.isoformat()
    if current - fetched > timedelta(hours=24) or fetched - current > timedelta(minutes=5):
        return fail('CAMPUS_CACHE_EXPIRED', '教室缓存已过期，请先重新发送“查空教室”。')
    unknown=[r for r in selected if r not in REGIONS]
    if unknown:return fail('CAMPUS_BUILDING_NOT_FOUND','不支持的区域：'+'、'.join(unknown)+'。请选择学院路已定义区域。')
    present={room_region(row['building'],row['room']) for row in snapshot['rooms']}
    result['missing_regions']=[r for r in selected if r not in present]
    rooms={};identities={}
    for row in snapshot['rooms']:
        region=room_region(row['building'],row['room'])
        if region not in selected:continue
        room=row['room']
        if row['building']=='三号楼':
            room=plan.normalize_room(room)
            if room in plan.EXCLUDED:continue
        key=room if row['building']=='三号楼' else row['building']+'\0'+room
        try:
            rooms[key] = plan.period_states(row)
        except ValueError:
            return fail('CAMPUS_SCHEMA_CHANGED', '课表存在冲突或缺少课节，请重新查询。')
        identities[key]=(row['building'],room,region)
    if not rooms:return fail('CAMPUS_NO_CANDIDATES','所选区域没有可推荐的教室记录：'+'、'.join(selected))

    periods = plan.lesson_times(day)
    labels = {'morning': '上午', 'afternoon': '下午', 'evening': '晚上'}
    if args.session == 'now':
        label = next((label for label, (_, b) in plan.RULES['sessions'].items()
                      if periods[b-1][1] > current), None)
        if label is None:
            return fail('CAMPUS_DAY_FINISHED', '按当前北京时间，今天第14节已经结束，没有剩余自习时段；请查询明天。')
        labels_in_order=list(plan.RULES['sessions'])
        index=labels_in_order.index(label)
        session_end=periods[plan.RULES['sessions'][label][1]-1][1]
        if index+1<len(labels_in_order) and timedelta(0)<session_end-current<=timedelta(minutes=10):
            label=labels_in_order[index+1]
    else:
        label = labels[args.session]
    result['session'] = label
    candidates, result['planned'] = plan.rank_rooms(
        rooms, identities, label, periods, current, immediate=args.session == 'now', exclude_room=args.exclude_room)
    if candidates is None:
        return fail('CAMPUS_SESSION_FINISHED', f'按当前北京时间，今天{label}已经结束，请改问后续时段。')
    result['candidates'] = candidates[:args.limit]
    if not result['candidates']:
        return fail('CAMPUS_NO_CANDIDATES', f'缓存中没有{label}剩余时段内可推荐的{building}教室；未使用排除教室或已结束时段凑数。')
    result.update(ok=True, code='OK', message='')
    result['message'] = format_report(result)
    return result


def format_report(report, explanation=''):
    if not report['ok']:
        return report['message']
    now, fetched = timestamp(report['now']), timestamp(report['fetched_at'])
    lines = [f"北京时间{now:%m-%d %H:%M}；依据{fetched:%m-%d %H:%M}采集的{report['date']}{report['session']}数据。"]
    if report.get('regions'):lines.append('查询区域：'+'、'.join(report['regions']))
    if report.get('missing_regions'):lines.append('接口暂无教室数据：'+'、'.join(report['missing_regions']))
    if any(item['small'] for item in report['candidates']):
        lines.append(plan.SIZE_POLICY + '。字母表示空闲时长和覆盖范围。')
    for item in report['candidates']:
        room_type = ('小' if item['small'] else '普通') if item.get('building','三号楼')=='三号楼' else '容量未提供'
        status = '按课表现在可用' if item['available_now'] else '稍后可用'
        if item.get('just_released'):
            status += '，刚下课'
        if item.get('release_pending'):
            status += '，须等下课'
        lines.append(f"{item.get('region',item.get('building','三号楼'))} {item['room']}（{room_type}，{grade_label(item)}）"
                     f"{window_label(item)}，{status}")
    lines.append('空闲时段仅依据课表，实际开放和座位以现场为准。')
    if explanation:
        lines.append(explanation)
    return '\n'.join(lines)


def verified_explanation(report, text):
    """Keep the deterministic list authoritative; reject invented rooms/times."""
    if not isinstance(text, str) or not text.strip():
        return ''
    text = text.strip()[:180]
    # Match the full room identifier. F203 and G203 share a number.
    rooms = set()
    for item in report['candidates']:
        address = room_address(item['room'])
        if address:
            region, number, suffix = address
            rooms.add((region or item.get('region', ''), number, suffix))
            if not region:
                rooms.add(address)
    normalized = unicodedata.normalize('NFKC', text).upper()
    tokens = re.findall(r'(?<!\d)(?:(?:新主楼)?[A-Z]\s*[座区]?|主[北南M楼]|三号楼|3号楼)?\s*[1-9]\d{2,3}[A-Z]?(?!\d)', normalized)
    if any(room_address(token) not in rooms for token in tokens):
        return ''
    times = {item[key] for item in report['candidates'] for key in ('usable_from','usable_until')}
    if set(re.findall(r'(?<!\d)\d{1,2}:\d{2}(?!\d)', normalized)) - times:
        return ''
    if re.search(r'保证|一定有座|肯定有座|已占座|已订|[SABCD]\s*级|\d+\s*[级节]|实时抓取|已重新查询', text):
        return ''
    return text


def build_recommendation_tool(snapshot, now, request_text=None):
    @tool(args_schema=RecommendationArgs, return_direct=True)
    def cached_classroom_recommendations(date: str='', session: str='now', limit: int=8, exclude_room: str='', building: str='三号楼',regions: list[str]=[]) -> dict:
        """按北京时间筛选学院路指定区域的教室，按连续空闲覆盖范围分级，优先推荐能覆盖所问时段的小教室；只读数据，不联网，不读取凭据。"""
        return recommend(snapshot, dict(date=date, session=session, limit=limit, exclude_room=exclude_room,building=building,regions=regions), now,request_text)
    return cached_classroom_recommendations
