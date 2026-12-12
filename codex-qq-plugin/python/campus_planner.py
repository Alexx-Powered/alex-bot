"""Validate per-period observations and produce a Building 3 study plan. Stdlib only."""
import itertools
import json
import re
from datetime import date as date_type, datetime, timedelta, timezone
from pathlib import Path

RULES = json.loads((Path(__file__).resolve().parents[1] / 'data' / 'building3-rules.json').read_text(encoding='utf-8'))
SMALL = set(RULES['small_rooms'])
EXCLUDED = set(RULES['excluded_rooms'])
KNOWN = set(RULES['known_rooms'])
MIN_RECOMMENDATIONS = 5
NEAR = {frozenset(p) for p in RULES['near_pairs']}
for group in RULES['near_groups']:
    NEAR.update(frozenset(p) for p in itertools.combinations(group, 2))


def task_title(query_date):
    if not query_date:
        return None
    day = date_type.fromisoformat(query_date)
    weekday = '一二三四五六日'[day.weekday()]
    return f'{day.month}月{day.day}日星期{weekday}三号楼自习教室'


def normalize_room(raw):
    match = re.fullmatch(r'(?:(?:\(三\)|（三）|三号楼)\s*)?(\d{3})', str(raw).strip())
    if not match:
        raise ValueError(f'无法确认三号楼教室号：{raw!r}，不要混入主楼等其他楼宇。')
    return match[1]


def load_observations(data):
    if data.get('building') != '三号楼':
        raise ValueError('building 必须是三号楼；其他楼宇须先从截图中分离。')
    date = data.get('date')
    if date is not None:
        date_type.fromisoformat(date)
    rows = data.get('rows')
    if not isinstance(rows, list) or not rows:
        raise ValueError('rows 必须含至少一行截图数据。')
    seen = {}
    sources = {}
    dropped = set()
    for row in rows:
        room = normalize_room(row['room'])
        # User guarantees every image in this request belongs to one day.
        # The batch date is authoritative; per-row OCR metadata cannot split it.
        if row.get('building', '三号楼') != '三号楼':
            raise ValueError('混入其他楼宇的行。')
        slots = row['slots']
        if not isinstance(slots, str) or len(slots) != 14 or set(slots) - set('FB?'):
            raise ValueError(f'{room} 的 slots 必须是 14 位 F/B/? 字符串。')
        if room in EXCLUDED:
            dropped.add(room)
            continue
        seen.setdefault(room, [set() for _ in range(14)])
        sources.setdefault(room, set()).add(str(row.get('source', '未标注截图来源')))
        for i, value in enumerate(slots):
            if value != '?':
                seen[room][i].add(value)
    if not seen:
        raise ValueError('截图中没有可纳入规划的教室。')
    conflicts = []
    rooms = {}
    for room, cells in seen.items():
        values = []
        for i, cell in enumerate(cells, 1):
            if len(cell) > 1:
                conflicts.append({'room': room, 'period': i, 'sources': sorted(sources[room])})
            values.append(next(iter(cell)) if len(cell) == 1 else '?')
        rooms[room] = ''.join(values)
    missing = sorted(SMALL - set(rooms), key=int)
    return rooms, conflicts, missing, sorted(dropped, key=int)


def runs(periods):
    result = []
    for p in sorted(set(periods)):
        if result and p == result[-1][1] + 1:
            result[-1][1] = p
        else:
            result.append([p, p])
    return result


def period_text(periods):
    return '、'.join(f'第{a}节' if a == b else f'第{a}—{b}节' for a, b in runs(periods))


def window_text(a, b):
    start = RULES['periods'][a-1][0]
    end = RULES['periods'][b-1][1]
    return f'{period_text(range(a, b+1))}（{start}—{end}）'


def availability(slots, a, b):
    free = [p for p in range(a, b+1) if slots[p-1] == 'F']
    unknown = [p for p in range(a, b+1) if slots[p-1] == '?']
    if len(free) == b-a+1:
        return '全空闲'
    if not free and not unknown:
        return '无'
    if len(unknown) == b-a+1:
        return '待确认'
    text = period_text(free) if free else '无已确认空闲'
    if unknown:
        text += '；' + period_text(unknown) + '待确认'
    return text


def full_free(slots, a, b):
    return all(slots[p-1] == 'F' for p in range(a, b+1))


def distance(a, b):
    if a == b:
        return 0
    if a not in KNOWN or b not in KNOWN:
        return 4  # Unknown topology is not an inferred adjacency.
    if a[0] != b[0]:
        return 3
    return 1 if frozenset((a, b)) in NEAR else 2


DISTANCE_LABEL = {0: '原教室', 1: '相邻/同一区域', 2: '同层较远', 3: '跨楼层', 4: '位置待确认'}


# Grades and their numeric tiers describe time coverage, independent of room size.
GRADE_ORDER = 'SABCD'
SIZE_POLICY = '覆盖所问时段的小教室优先'
GRADE_LABELS = {
    'S': '全天无课',
    'A': '连续空闲至末节',
    'B': '覆盖本时段剩余课节',
    'C': '10 分钟内下课，之后可用至本时段结束',
    'D': '部分时段可用',
}


def window_label(item):
    start, end = item['usable_from'], item['usable_until']
    # Match minute precision on the card, including breaks between free classes.
    minutes = (int(end[:2]) - int(start[:2])) * 60 + int(end[3:]) - int(start[3:])
    hours, rest = divmod(minutes,60)
    duration = (f'{hours} 小时' if hours else '') + (f' {rest} 分钟' if rest else '')
    return f'{start}—{end}  ·  约 {duration.strip()}'


def grade_label(item):
    grade = item.get('grade')
    if grade not in GRADE_LABELS:
        return f"优先级 {item['tier']}"
    return f"{grade} 级 · {GRADE_LABELS[grade]}"


def period_states(row):
    free, busy = row.get('free_periods'), row.get('busy_periods')
    if (not isinstance(free, list) or not isinstance(busy, list)
            or any(type(p) is not int for p in free + busy)
            or sorted(free + busy) != list(range(1, len(RULES['periods'])+1))):
        raise ValueError('CAMPUS_SCHEMA_CHANGED')
    return ''.join('F' if p in free else 'B' for p in range(1, len(RULES['periods'])+1))


def lesson_times(day):
    def at(hhmm):
        return datetime.fromisoformat(day + 'T' + hhmm).replace(tzinfo=timezone(timedelta(hours=8)))
    return [(at(start), at(end)) for start, end in RULES['periods']]


def rank_rooms(rooms, identities, label, periods, current, *, immediate=False, exclude_room=''):
    """One best continuous window per room, before applying the caller's display limit."""
    # Only consider windows touching the requested session. Their end may
    # extend through subsequent sessions, but never through an occupied period.
    first, last = RULES['sessions'][label]
    a = next((p for p in range(first, last + 1) if periods[p-1][1] > current), None)
    if a is None:
        return None, False
    # For a planned visit grade against the requested start. This does not
    # make a future session available now. An imminent release takes precedence.
    requested = periods[first-1][0]
    planned = current < requested and (not immediate or current < periods[0][0])
    candidates = []
    for room, slots in rooms.items():
        room_building, display_room, region = identities[room]
        small = room_building == '三号楼' and room in SMALL
        if display_room == exclude_room:
            continue
        choices = []
        for free_start, end in runs(p for p, state in enumerate(slots, 1) if state == 'F'):
            if end < a or free_start > last:
                continue
            start = max(a, free_start)
            # A break is usable as soon as the preceding class ends. Explicit
            # afternoon/evening requests should not advertise a morning start.
            entry = free_start if immediate else max(first, free_start)
            opening = periods[entry-2][1] if entry > 1 else periods[0][0]
            if entry > 1 and slots[entry-2] == '?':
                opening = periods[entry-1][0]
            closing = periods[end-1][1]
            usable_from = max(current, opening)
            available = opening <= current < closing
            previous = periods[free_start-2] if free_start > 1 and slots[free_start-2] == 'B' else None
            pending = bool(previous and previous[0] <= current < previous[1]
                           and previous[1] == opening and opening-current <= timedelta(minutes=10))
            released = bool(available and previous and timedelta(0) <= current-previous[1] <= timedelta(minutes=10))
            complete = start == a and end >= last
            ready = available or (planned and not pending and opening <= requested)
            if pending and end >= last:
                grade = 'C'
            elif complete and ready and end == len(periods):
                grade = 'S' if free_start == 1 else 'A'
            elif complete and ready:
                grade = 'B'
            else:
                grade = 'D'
            tier = GRADE_ORDER.index(grade) + 1
            candidate = dict(room=display_room, building=room_building, region=region, small=small,
                             grade=grade, tier=tier, start_period=start, end_period=end,
                             usable_from=usable_from.strftime('%H:%M'), usable_until=closing.strftime('%H:%M'),
                             available_now=available, complete_remaining=complete,
                             period5_busy=slots[4]=='B', full_afternoon=full_free(slots,6,10),
                             just_released=released, release_pending=pending)
            # A short window or a wait that eats into the requested time
            # cannot outrank full coverage. For future visits use the target start.
            preferred = small and complete and (available or (planned and opening <= requested))
            score = (not preferred, tier, not available, not released, not small,
                     -(closing-usable_from).total_seconds(),
                     usable_from, room_building, display_room)
            choices.append((score, candidate))
        if choices:
            candidates.append(min(choices, key=lambda pair: pair[0]))
    candidates.sort(key=lambda pair: pair[0])
    return [row for _, row in candidates], planned


def compress_path(path, start):
    segments = []
    for p, room in enumerate(path, start):
        if segments and room == segments[-1]['room']:
            segments[-1]['end'] = p
        else:
            segments.append({'room': room, 'start': p, 'end': p})
    transfers = []
    for before, after in zip(segments, segments[1:]):
        p = before['end']
        transfers.append({
            'from': before['room'], 'to': after['room'],
            'after_period': p, 'before_period': p+1,
            'leave_after': RULES['periods'][p-1][1],
            'arrive_by': RULES['periods'][p][0],
            'distance': DISTANCE_LABEL[distance(before['room'], after['room'])]
        })
    return segments, transfers


def path_signature(path):
    return tuple(room for i, room in enumerate(path) if i == 0 or room != path[i-1])


def find_routes(rooms, a, b, limit=MIN_RECOMMENDATIONS):
    candidates = {p: sorted((r for r, s in rooms.items() if s[p-1] == 'F'), key=int)
                  for p in range(a, b+1)}
    gaps = [p for p, values in candidates.items() if not values]
    if gaps:
        return [], gaps
    # Additive cost: moves, uncertain-location moves, floor changes, non-near moves,
    # distance classes, periods spent in non-small rooms. Keep K distinct room
    # sequences per end room; different switch times are not extra alternatives.
    states = {r: [((0, 0, 0, 0, 0, int(r not in SMALL)), (r,))] for r in candidates[a]}
    for p in range(a+1, b+1):
        updated = {}
        for room in candidates[p]:
            options = {}
            for previous, paths in states.items():
                d = distance(previous, room)
                delta = (int(d > 0), int(d == 4), int(d == 3), int(d >= 2), d, int(room not in SMALL))
                for cost, path in paths:
                    if d > 0 and room in path:
                        last_period = a + max(i for i, value in enumerate(path) if value == room)
                        if full_free(rooms[room], last_period, p):
                            continue  # An avoidable out-and-back move is not a useful option.
                    candidate = (tuple(x+y for x, y in zip(cost, delta)), path+(room,))
                    signature = path_signature(candidate[1])
                    if signature not in options or candidate < options[signature]:
                        options[signature] = candidate
            updated[room] = sorted(options.values())[:limit]
        states = updated
    best = sorted(item for paths in states.values() for item in paths)[:limit]
    routes = []
    for cost, path in best:
        segments, transfers = compress_path(path, a)
        routes.append({'segments': segments, 'transfers': transfers, 'moves': cost[0], 'cost': list(cost)})
    return routes, []


def session_plans(rooms, singles, label):
    first, last = RULES['sessions'][label]
    full, partial = [], []
    for row in singles:
        start, end = row['start_period'], row['end_period']
        if row['complete_remaining']:
            kind = 'full'
            reason = '本时段不用换座，可连续自习到' + row['usable_until'] + '。'
        elif label == '晚上' and [start, end] == RULES['usual_evening']:
            kind = 'evening'
            reason = '覆盖常用的第12—14节，第11节不可用。'
        else:
            kind = 'partial'
            reason = '仅覆盖本时段的一部分，请留意起止时间。'
        item = dict(row, kind=kind, start=start, end=end, reason=reason)
        (full if kind == 'full' else partial).append(item)

    gaps = [p for p in range(first, last+1) if not any(s[p-1] == 'F' for s in rooms.values())]
    routes = []
    # A route is a separate fallback, never a grade for a single room.
    if not full and not gaps:
        routes, _ = find_routes(rooms, first, last, limit=1)
    usual_routes = []
    usual_start, usual_end = RULES['usual_evening']
    if (label == '晚上' and not full and not routes
            and not any(row['kind']=='evening' for row in partial)
            and not any(p >= usual_start for p in gaps)):
        usual_routes, _ = find_routes(rooms, usual_start, usual_end, limit=1)
    recommendations = full[:MIN_RECOMMENDATIONS]
    if routes:
        recommendations.append(dict(routes[0], kind='route', start=first, end=last,
                                    reason='可覆盖整个时段，已按换座次数和教室距离择优。'))
    elif usual_routes:
        recommendations.append(dict(usual_routes[0], kind='route', start=usual_start, end=usual_end,
                                    reason='仅覆盖常用的第12—14节，第11节没有已确认的空闲教室。'))
    recommendations.extend(partial[:MIN_RECOMMENDATIONS-len(recommendations)])
    result = dict(full=full, routes=routes, uncovered_periods=gaps,
                  evening_alternatives=[row for row in partial if row['kind']=='evening'],
                  partial_options=[row for row in recommendations if row['kind']=='partial'],
                  recommendations=recommendations, complete_count=min(len(full), MIN_RECOMMENDATIONS)+len(routes),
                  shortfall=MIN_RECOMMENDATIONS-len(recommendations))
    if label == '晚上':
        result['usual_uncovered_periods'] = [p for p in gaps if p >= usual_start]
        result['usual_routes'] = usual_routes
    return result


def day_plan(rooms, sessions):
    all_day = [r for r in sessions['上午']['full'] if r['grade'] == 'S']
    gaps = [p for session in sessions.values() for p in session['uncovered_periods']]
    if all_day:
        return dict(kind='single', rooms=[r['room'] for r in all_day], moves=0,
                    headline=f"全天免换座 · 首选 {all_day[0]['room']}",
                    detail=f"{window_label(all_day[0])}，共 {len(all_day)} 间 S 级。")
    if gaps:
        return dict(kind='gap', uncovered_periods=gaps, headline='全天有空档，请分时段选择',
                    detail=period_text(gaps) + '未查到空闲教室。')
    # Optimize the whole day jointly. Three independent picks can add avoidable transfers.
    routes, _ = find_routes(rooms, 1, len(RULES['periods']), limit=1)
    route = routes[0]
    detail = ' → '.join(f"{s['room']}（{RULES['periods'][s['start']-1][0]}—{RULES['periods'][s['end']-1][1]}）"
                        for s in route['segments'])
    return dict(route, kind='route', headline=f"全天最少换座 {route['moves']} 次", detail=detail)


def daily_trace(result):
    day = result['day_plan']
    summary = {'kind': day['kind'], 'allDayRooms': len(day.get('rooms', [])),
               'gapPeriods': len(day.get('uncovered_periods', []))}
    if 'moves' in day:
        summary['moves'] = day['moves']
    for key, label in [('morning','上午'), ('afternoon','下午'), ('evening','晚上')]:
        items = result['sessions'][label]['recommendations']
        if items:
            first = items[0]
            if first['kind'] == 'route':
                summary[key] = {'moves': first['moves']}
            else:
                summary[key] = {'topGrade': first['grade'], 'topUntil': first['usable_until']}
    return summary


def analyze(data):
    rooms, conflicts, missing, dropped = load_observations(data)
    identities = {room: ('三号楼', room, '三号楼') for room in rooms}
    # A daily report always starts with lesson one, independent of when it was generated.
    periods = lesson_times(data.get('date') or '2000-01-01')
    sessions = {}
    for label in RULES['sessions']:
        singles, _ = rank_rooms(rooms, identities, label, periods, periods[0][0])
        sessions[label] = session_plans(rooms, singles, label)
    day = day_plan(rooms, sessions)
    return {'date': data.get('date'), 'suggested_title': task_title(data.get('date')),
            'date_note': data.get('date_note', ''), 'building': '三号楼',
            'rooms': rooms, 'sessions': sessions, 'day_plan': day, 'conflicts': conflicts, 'missing_small_rooms': missing,
            'excluded_seen': dropped, 'unmapped_rooms': sorted(set(rooms)-KNOWN, key=int),
            'notes': data.get('notes', []), 'sources': sorted({str(r.get('source','未标注截图来源')) for r in data['rows']})}


def render_route(route):
    path = ' → '.join(f"{s['room']}：{window_text(s['start'], s['end'])}" for s in route['segments'])
    transfers = '；'.join(f"{t['leave_after']}—{t['arrive_by']} 换到{t['to']}（{t['distance']}）" for t in route['transfers'])
    return f'{path}。换{route["moves"]}次；{transfers}。'
