"""Extract an overlapping outlook for regional CMA warnings, not a validity claim."""
import re
import unicodedata
from datetime import datetime, timedelta


# Upper bounds on comparisons, never a grace period before sending.
MINUTES = {kind: minutes for minutes, kinds in (
    (30, ('雷电', '强对流', '雷暴大风', '雷雨大风', '冰雹')),
    (60, ('暴雨', '大风')),
    (180, ('暴雪', '道路结冰', '大雾')),
    (360, ('寒潮', '高温', '霾', '沙尘暴')),
) for kind in kinds}
DAY = {'今天': 0, '今日': 0, '明天': 1, '明日': 1, '后天': 2}
PART = {'': (0, 24), '凌晨': (0, 6), '早晨': (5, 9), '上午': (6, 12), '中午': (11, 14),
        '白天': (6, 18), '下午': (12, 18), '傍晚': (16, 20), '夜里': (18, 30),
        '夜间': (18, 30), '晚上': (18, 30)}
_DATE = '|'.join(DAY)
_PART = '|'.join(p for p in PART if p)
_PERIOD = re.compile(rf'({_DATE})({_PART})?(?:到|至|~|—|-)(?:({_DATE})({_PART})?|({_PART}))')


_CLOCK = re.compile(r'(?:(\d{1,2})日|(' + _DATE + r'))?(\d{1,2})[时点](?:(\d{1,2})分)?'
                    r'(?:起)?(?:至|到|~|—|-)(?:(\d{1,2})日|(' + _DATE + r'))?(\d{1,2})[时点](?:(\d{1,2})分)?')
_DAYS = re.compile(r'(?<!\d)(?:(\d{1,2})月)?(\d{1,2})日?[至到~—-](?:(\d{1,2})月)?(\d{1,2})日(?!\d{1,2}[时点])')
_NEXT = re.compile(r'再次发布|重新发布|新一轮|又一轮|下一轮|第[二三四五六七八九十\d]+轮|'
                   r'(?:再度|再次|重新|又将)(?:将|有|发生|出现|影响|来袭|发展|增强|到来|袭来|来临|启动|转强)')
_FORCE = re.compile(r'(?:范围|区域|强度|风险|时段|时间|雨势|风力).{0,6}(?:扩大|扩展|增大|增强|加大|延长|推迟)|'
                   r'(?:升级|上调|下调|降级|延长|提前解除)(?:至|为|发布|预警|信号|到)')


def _clock_window(match, issued):
    midnight = issued.replace(hour=0, minute=0, second=0, microsecond=0)
    def point(day, relative, hour, minute, base):
        if int(hour) > 24 or int(minute or 0) > 59:
            raise ValueError
        if relative:
            base = midnight + timedelta(days=DAY[relative])
        elif day:
            if int(day) < midnight.day - 7:
                base = (midnight.replace(day=1) + timedelta(days=32)).replace(day=1)
            base = base.replace(day=int(day))
        return base + timedelta(hours=int(hour), minutes=int(minute or 0))
    try:
        start = point(*match.groups()[:4], midnight)
        end = point(*match.groups()[4:], start.replace(hour=0, minute=0))
        if end < start and not (match[5] or match[6]):
            end += timedelta(days=1)
        return max(issued, start), end, True
    except ValueError:
        return None


def _dated_window(match, issued):
    """Inclusive calendar days in the bulletin's timezone, including month rollover."""
    month, day, last_month, last_day = (int(v) if v else None for v in match.groups())
    midnight = issued.replace(hour=0, minute=0, second=0, microsecond=0)
    # Search nearby months so that e.g. 31日至2日 is also valid on the 1st.
    for offset in (-1, 0, 1):
        year, m = divmod(midnight.year * 12 + midnight.month - 1 + offset, 12)
        if month and month != m + 1:
            continue
        try:
            start = midnight.replace(year=year, month=m + 1, day=day)
            end_month = (start.replace(day=1) + timedelta(days=32)) if last_day < day else start
            if last_month and last_month != end_month.month:
                continue
            end = end_month.replace(day=last_day) + timedelta(days=1)
        except ValueError:
            continue
        if issued < end <= midnight + timedelta(days=15) and end - start <= timedelta(days=15):
            # The signed last day is explicit. An extension to the next
            # calendar day is a change even when both intervals overlap.
            return max(issued, start), end, True
    return None


def outlook_window(text, issued):
    text = (text.replace('今晚', '今天夜里').replace('今夜', '今天夜里')
            .replace('明晚', '明天夜里').replace('明晨', '明天早晨'))
    hours = re.search(r'(?:未来|今后|接下来)(\d{1,2})(?:[至到~—-](\d{1,2}))?个?小时', text)
    clock = _CLOCK.search(text)
    if clock:
        return _clock_window(clock, issued)
    if hours:
        return issued, issued + timedelta(hours=int(hours[2] or hours[1])), True
    dated = _DAYS.search(text)
    if dated:
        return _dated_window(dated, issued)
    # Coarse day parts are for overlap only, never a public expiry time.
    period = _PERIOD.search(text)
    midnight = issued.replace(hour=0, minute=0, second=0, microsecond=0)
    if period:
        day, part, last, tail, part_only = period.groups()
        start = DAY[day] * 24 + PART[part or ''][0]
        end = DAY[last or day] * 24 + PART[tail or part_only or ''][1]
        return max(issued, midnight + timedelta(hours=start)), midnight + timedelta(hours=end), False
    single = re.search(rf'({_DATE})({_PART})', text)
    if single:
        first, last = PART[single[2]]
        day = midnight + timedelta(days=DAY[single[1]])
        return max(issued, day + timedelta(hours=first)), day + timedelta(hours=last), False
    end = re.search(r'(?:有效期至|持续至|持续到)(今天|今日|明天|明日)?(\d{1,2})[时点](?:(\d{1,2})分)?', text)
    if end and int(end[2]) <= 24 and int(end[3] or 0) <= 59:
        until = midnight + timedelta(days=DAY.get(end[1], 0), hours=int(end[2]), minutes=int(end[3] or 0))
        if until > issued:
            return issued, until, True
    return None


def _text(alert):
    text = re.sub(r'\s+', '', unicodedata.normalize('NFKC', alert['description']))
    return re.split(r'防御指南|请注意防范|请有关单位和人员', text, maxsplit=1)[0]


def warning_wave(alert, issued):
    """Bound even exact-copy matching. The original signed text can mark a restart."""
    kind = alert['hazard']
    if alert['cancelled'] or kind not in MINUTES:
        return None
    text = _text(alert)
    window = outlook_window(text, issued)
    span = MINUTES[kind] * 60
    wave = {'kind': kind, 'span': span, 'fresh': bool(_NEXT.search(alert['headline'] + text))}
    if _FORCE.search(alert['headline'] + text):
        wave['important'] = True
    if window and window[0] < window[1]:
        start, end, precise = window
        wave.update(start=int(start.timestamp()), end=int(end.timestamp()), precise=precise)
        # Allow small differences in relative 'next N hours' bulletins.
        # Never swallow a significant extension of a short forecast.
        wave['tolerance'] = max(60, min(span // 2, int((end-start).total_seconds() / 4)))
    return wave


def _maxima(text, pattern):
    values = [float(v) for pair in re.findall(pattern, text) for v in pair if v]
    return max(values, default=None)


def _strength(kind, text):
    wind = _maxima(text, r'(?<!\d)(\d{1,2})(?:[至到~—-](\d{1,2}))?级(?!预警)')
    mm = _maxima(text, r'(?<![\d.])(\d{1,4}(?:\.\d+)?)(?:[至到~—-](\d{1,4}(?:\.\d+)?))?(?:毫米|mm)')
    hours = score = None
    if kind == '暴雪':
        # Do not confuse a localized exception with the main forecast.
        amount = re.search(r'(?:(\d{1,2})小时(?:内)?(?:累计)?(?:降?雪量)?|降?雪量)(?:将)?(?:可达|达到|超过|为|达)?'
                           r'(\d{1,3}(?:\.\d+)?)(?:[至到~—-](\d{1,3}(?:\.\d+)?))?毫米', text.split('其中', 1)[0])
        if not amount:
            return None
        hours = int(amount[1]) if amount[1] else None
        score = float(amount[3] or amount[2])
    elif kind in {'大雾', '霾', '沙尘暴'}:
        visibility = re.search(r'能见度(?:将|可能|局地)?(?:低于|不足|小于|小于等于|降至)(\d{1,5})米', text)
        if not visibility:
            return None
        score = -int(visibility[1])
    elif kind == '暴雨':
        if mm is None or not re.search(r'降水|降雨|雨量|暴雨|强降水', text):
            return None
        duration = re.search(r'(\d{1,2})小时(?:内)?(?:累计)?(?:降?[雨水]量)?(?:将|可达|达到|超过|为)?\d+(?:\.\d+)?毫米', text)
        hours = int(duration[1]) if duration else None
        score = mm
    elif kind in {'大风', '雷暴大风', '雷雨大风'}:
        if wind is None or '风' not in text:
            return None
        score = wind
    elif kind in {'寒潮', '高温'}:
        temperature = re.search(r'(?:最高气温|降温幅度|下降|降温).{0,10}?(\d{1,2})(?:(?:°C|℃|度)?[至到~—-](\d{1,2}))?(?:°C|℃|度)', text)
        if not temperature:
            return None
        score = int(temperature[2] or temperature[1])
        duration = re.search(r'(\d{1,2})小时(?:内)?(?:日)?最低气温', text)
        hours = int(duration[1]) if duration else None
    elif kind == '强对流':
        if not re.search(r'雷电|冰雹|雷暴|短时强降水|强对流|龙卷', text):
            return None
    elif kind not in text:
        return None
    result = dict(strength=score, hours=hours, margin=1 if kind == '暴雪' else 0)
    if kind == '寒潮' and wind is not None:
        result['wind'] = wind
    if MINUTES[kind] <= 60:
        result.update(wind=wind, rain=mm, risks=[r for r in ('冰雹', '龙卷', '短时强降水', '雷电', '雷暴大风') if r in text])
        peaks = re.findall(r'(?<!\d)(?:小时雨量|1小时(?:雨量|降雨量)?)(?:可达|达到|超过|为)?(\d+(?:\.\d+)?)毫米', text)
        if peaks:
            result['hourly'] = max(map(float, peaks))
    return result


def city_outlook(alert, match):
    area = match['area']
    event = alert.get('deliveryEvent') or {}
    wave = event.get('wave')
    if (area['level'] != 'city' or match.get('deliveryScope') or not wave
            or alert.get('sourceKey', 'cma') != 'cma' or alert['cancelled']
            or alert['color'] not in {'蓝色', '黄色', '橙色', '红色'}):
        return None
    text = _text(alert)
    if match['relation'] == '省级':
        city = area['name'].split('·')[-1].removesuffix('市')
        if not (city and city in text or re.search(r'全(?:省|区|自治区|域)', text)):
            return None
    kind = alert['hazard']
    body = re.sub(r'^.{0,120}?预警(?:信号)?[,:。;]', '', text, count=1)
    strength = _strength(kind, body)
    until = min(event['stamp'] + wave['span'], event['until'])
    if 'end' in wave:
        until = min(until, wave['end'])
    if until <= event['stamp']:
        return None
    # Long-lived local bulletins sometimes omit a duration or a measurable
    # threshold. Only group peers, never infer provincial scope or a public expiry.
    if not strength or 'end' not in wave:
        if (match['relation'] not in {'本地', '辖区'} or MINUTES[kind] < 180 or alert['severity'] > 2
                or (not strength and 'end' not in wave)):
            return None
        return dict(kind=kind, rank=alert['severity'], limit=until, partial=True,
                    start=wave.get('start'), end=wave.get('end'), **(strength or {}))
    if match['relation'] == '本地' and re.search(r'全市|我市(?:所有|全部|大部分|各区)', body):
        strength['citywide'] = True
    return dict(kind=kind, rank=alert['severity'], start=wave['start'], end=wave['end'],
                limit=until, **strength)
