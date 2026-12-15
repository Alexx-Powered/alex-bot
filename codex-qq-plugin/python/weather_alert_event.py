"""Extract comparable forecast content from a CMA bulletin for proactive delivery."""
import hashlib
import re
import unicodedata
from datetime import datetime, timedelta

from outdoor_warnings import forecast_end
from weather_alert_episode import warning_wave


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()[:24]


def delivery_scope(alert, area, relation):
    """Keep an explicitly restricted upstream territory separate when uncertain."""
    if relation not in {'省级', '市级'}:
        return ''
    match = re.search(r'预警区域[：:]\s*([^。；;]+)', alert['description'])
    if not match:
        return ''
    scope = match[1].strip()
    if re.fullmatch(r'全[省市区](?:范围|各地)?|全域', scope):
        return ''
    names = area['name'].split('·')[1:] or [area['name']]
    for name in names:
        if name and re.search(r'(?:^|[、，,及和])' + re.escape(name) + r'[市区县]?(?:$|[、，,及和])', scope):
            return ''
    return digest(alert['code'] + scope)


def delivery_event(alert):
    series = re.fullmatch(r'([A-Z0-9]{13,14}):(p\d{4})', alert['series'])
    if not series or alert['color'] == '未分色':
        return None
    published = datetime.fromisoformat(alert['publishedAt'])
    body = unicodedata.normalize('NFKC', alert['description'])
    # Preserve forecast quantities and local scope. Drop the issuer's signing
    # line, issue timestamp and standard instructions after the forecast.
    body = re.sub(r'^.{0,120}?(?:预警信号|预警)(?=[,:。;\s]|$)[,:。;\s]*', '', body, count=1)
    body = re.split(r'防[御禦]指南|请有关单位和人员|请注意防范|(?:区|市|县)应急管理局.{0,24}联合提醒', body, maxsplit=1)[0]
    body = re.sub(r'\s+', '', body).strip('、,;。:')
    for word, days in [('后天', 2), ('明天', 1), ('明日', 1), ('明晨', 1), ('今日', 0), ('今天', 0), ('今晚', 0)]:
        body = body.replace(word, (published.date() + timedelta(days=days)).isoformat() + word[-1])
    detail = digest(body or alert['headline'])
    relay = re.sub(r'预警区域:[^。;]+[。;]', '', body)
    relay = re.sub(r'(?:预计|预警区域|未来|今后|可能出现|可能有|将出现)', '', relay)
    relay = re.sub(r'(\d+)小时内', r'\1小时', relay)
    relay = re.sub(r'[~～—至到](?=-?\d)', '~', relay)
    relay = re.sub(r'(?<=\d)[日°](?=~)', '', relay)
    relay = re.sub(r'(?<=\d)°?C(?=~)', '', relay)
    relay = re.sub(r'(?<=\d)-(?=\d)', '~', relay)
    # A city subscription can receive equivalent dated forecasts for different
    # districts. Retain the dates and cooling amplitude; retain the local
    # minimum separately to compare small spatial differences across issuers.
    relay = re.sub(r'我[区市县][\u3400-\u9fff、]{1,180}(?=\d+小时日最低气温)', '', relay)
    minima = re.search(r'最低气温(-?\d+)~(-?\d+)°C', relay)
    low = None
    if minima:
        low = [int(minima[1]), int(minima[2])]
        relay = relay[:minima.start()] + '最低气温区间' + relay[minima.end():]
    relay = re.sub(r'[,:;。]', '', relay)
    until = forecast_end(alert, published)
    # A dated outlook often contains several ranges, e.g. 7–9日降温、9–10日低温.
    # Interpret undated month boundaries relative to issue time.
    date_ranges = re.findall(r'(?<!\d)\d{1,2}~(\d{1,2})日', relay)
    for day in date_ranges:
        month = published.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        if int(day) < published.day - 7:
            month = (month + timedelta(days=32)).replace(day=1)
        try:
            end = month.replace(day=int(day)) + timedelta(days=1)
        except ValueError:
            continue
        if published < end <= published + timedelta(days=14):
            until = max(until or end, end)
    hours = re.search(r'(\d{1,3})小时内', body)
    if not until and hours:
        until = published + timedelta(hours=int(hours[1]))
    # An unspecified duration is deliberately short and anchored at first issue.
    until = until or published + timedelta(hours=6)
    if alert['cancelled']:
        # Different explicitly scheduled lift times are separate notices.
        lift = str(alert.get('effective', '')).replace('/', '-')
        try:
            effective = datetime.fromisoformat(lift)
            effective = effective if effective.tzinfo else effective.replace(tzinfo=published.tzinfo)
        except ValueError:
            effective = published
        relay = '解除' + (effective.isoformat() if effective > published + timedelta(minutes=15) else '')
        detail = digest(relay)
    event = {'family': series[2], 'station': series[1], 'stage': ('解除' if alert['cancelled'] else '') + alert['color'],
            'stamp': int(published.timestamp()), 'until': int(until.timestamp()), 'detail': detail,
            'relay': digest(relay) if relay else detail, 'low': low,
            'regional': bool(date_ranges and alert['hazard'] in {'寒潮', '低温', '高温', '霾', '沙尘暴'})}
    wave = warning_wave(alert, published)
    if wave:
        event['wave'] = wave
    return event
