"""Extract an overlapping outlook for regional CMA warnings, not a validity claim."""
import re
import unicodedata
from datetime import datetime, timedelta

from outdoor_warnings import forecast_end


# Only use broad processes for city subscriptions. Thunderstorms, hail, flash
# floods, etc. can be separate incidents even a few kilometres apart.
REGIONAL = {'暴雪', '道路结冰', '大雾', '霾', '沙尘暴'}
DAY = {'今天': 0, '今日': 0, '明天': 1, '明日': 1, '后天': 2}
PART = {'': (0, 24), '凌晨': (0, 6), '早晨': (5, 9), '上午': (6, 12), '中午': (11, 14),
        '白天': (6, 18), '下午': (12, 18), '傍晚': (16, 20), '夜里': (18, 30),
        '夜间': (18, 30), '晚上': (18, 30)}
_DATE = '|'.join(DAY)
_PART = '|'.join(p for p in PART if p)
_PERIOD = re.compile(rf'({_DATE})({_PART})?(?:到|至|~|—|-)(?:({_DATE})({_PART})?|({_PART}))')


def outlook_window(text, issued):
    # Half-day bounds are for overlap testing only. Never use them for a
    # cancellation, user-facing expiry or outdoor safety calculation.
    text = (text.replace('今晚', '今天夜里').replace('今夜', '今天夜里')
            .replace('明晚', '明天夜里').replace('明晨', '明天早晨'))
    period = _PERIOD.search(text)
    if period:
        day, part, last, tail, part_only = period.groups()
        start = DAY[day] * 24 + PART[part or ''][0]
        end = DAY[last or day] * 24 + PART[tail or part_only or ''][1]
        midnight = issued.replace(hour=0, minute=0, second=0, microsecond=0)
        return max(issued, midnight + timedelta(hours=start)), midnight + timedelta(hours=end)
    duration = re.search(r'(?:未来|今后|接下来)(\d{1,2})(?:个)?小时', text)
    if duration:
        return issued, issued + timedelta(hours=int(duration[1]))
    # Unrecognised dates, point events and text without a forecast window
    # retain the original, stricter per-bulletin deduplication.
    return None


def city_outlook(alert, match):
    area = match['area']
    if (area['level'] != 'city' or match.get('deliveryScope') or not alert.get('deliveryEvent')
            or alert.get('sourceKey', 'cma') != 'cma' or alert['cancelled']
            or alert['color'] not in {'蓝色', '黄色'} or alert['hazard'] not in REGIONAL):
        return None
    text = re.sub(r'\s+', '', unicodedata.normalize('NFKC', alert['description']))
    text = re.split(r'防御指南|请注意防范|请有关单位和人员', text, maxsplit=1)[0]
    if match['relation'] == '省级':
        city = area['name'].split('·')[-1].removesuffix('市')
        if not (city and city in text or re.search(r'全(?:省|区|自治区|域)', text)):
            return None
    issued = datetime.fromisoformat(alert['publishedAt'])
    window = outlook_window(text, issued)
    if not window or window[0] >= window[1]:
        return None
    # Compare the main forecast, not the largest number in a local exception
    # or a different city's paragraph in a province-wide notice.
    main = text.split('其中', 1)[0]
    kind = alert['hazard']
    score = hours = None
    if kind == '暴雪':
        amount = re.search(r'(?:(\d{1,2})小时(?:降?雪量)?|降?雪量)(?:可达|达到|超过|为)?(\d{1,3}(?:\.\d+)?)毫米', main)
        if not amount:
            return None
        hours = int(amount[1]) if amount[1] else None
        score = float(amount[2])
    elif kind in {'大雾', '霾', '沙尘暴'}:
        visibility = re.search(r'能见度(?:将|可能|局地)?(?:低于|不足|小于|小于等于|降至)(\d{1,5})米', main)
        if not visibility:
            return None
        score = -int(visibility[1])
    elif '道路结冰' not in text:
        return None
    # A repeated bulletin cannot keep a match alive indefinitely. Respect a
    # shorter explicit end as well as the validity already parsed by CMA.
    until = min(window[1], issued + timedelta(hours=6), forecast_end(alert, issued) or window[1])
    if until <= issued:
        return None
    return {'kind': kind, 'rank': alert['severity'], 'start': int(window[0].timestamp()),
            'end': int(window[1].timestamp()), 'limit': int(until.timestamp()),
            'hours': hours, 'strength': score, 'margin': 1 if kind == '暴雪' else 0}
