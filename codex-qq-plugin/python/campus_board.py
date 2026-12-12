"""Prepare the classroom card from the planner result and the same day's timetable."""
from datetime import date

import campus_planner as plan
from campus_regions import room_address, room_region


def period_states(room):
    free = set(room['free_periods'])
    return ''.join('F' if period in free else 'B' for period in range(1, 15))


def reference_rooms(snapshot):
    states = {201: '?' * 14, 219: '?' * 14}
    for row in snapshot['rooms']:
        if room_region(row['building'], row['room']) != '主楼':
            continue
        address = room_address(row['room'])
        if address and not address[2] and address[1] in states:
            states[address[1]] = period_states(row)
    return [{'name': f'主{number}', 'slots': slots} for number, slots in states.items()]


def plan_row(item):
    if item['kind'] == 'route':
        return dict(kind='route', moves=item['moves'], reason=item['reason'],
                    segments=[f"{s['room']}（{plan.RULES['periods'][s['start']-1][0]}—"
                              f"{plan.RULES['periods'][s['end']-1][1]}）" for s in item['segments']])
    return dict(kind=item['kind'], room=item['room'], small=item['small'], grade=item['grade'],
                usable_from=item['usable_from'], usable_until=item['usable_until'],
                window=plan.window_label(item), reason=item['reason'])


def study_overview(result):
    day = result['day_plan']
    picks = []
    for name, session in result['sessions'].items():
        plans = session['recommendations']
        if not plans:
            picks.append({'session': name, 'kind': '', 'room': '暂无方案', 'time': ''})
            continue
        item = plans[0]
        if item['kind'] == 'route':
            room, kind = item['segments'][0]['room'] + ' 起', '换座'
            start, end = plan.RULES['periods'][item['start']-1][0], plan.RULES['periods'][item['end']-1][1]
        else:
            room, kind = item['room'], item['grade'] + ' 级'
            start, end = item['usable_from'], item['usable_until']
        picks.append({'session': name, 'kind': kind, 'room': room, 'time': start + '–' + end})
    return {'headline': day['headline'], 'picks': picks, 'notice': day['detail']}


def board_data(result, snapshot, demo=False):
    rooms = result['rooms']
    table = [{'name': room, 'slots': rooms[room]} for room in sorted(rooms, key=int)]
    day_plan = result['day_plan']
    all_day = day_plan.get('rooms', [])
    best = next((r for r in result['sessions']['上午']['full'] if r['grade']=='S'), None)
    day = result['date']
    return {
        'date': day, 'weekday': '星期' + '一二三四五六日'[date.fromisoformat(day).weekday()],
        'fetched': snapshot['fetched_at'][:19].replace('T', ' '), 'demo': demo,
        'small': [row for row in table if row['name'] in plan.SMALL],
        'other': [row for row in table if row['name'] not in plan.SMALL],
        'reference': reference_rooms(snapshot), 'excluded': sorted(plan.EXCLUDED, key=int),
        'best': plan_row(best) if best else None, 'allDayCount': len(all_day),
        'unknown': sum(row['slots'].count('?') for row in table),
        'overview': study_overview(result),
        'sessions': [{'name': name, 'plans': [plan_row(item)
                      for item in session['recommendations'][:5]]}
                     for name, session in result['sessions'].items()],
        'periods': plan.RULES['periods'],
    }
