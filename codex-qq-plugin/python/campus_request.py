"""Conservative routing for self-study cards. No transcript or account material is stored."""
import re
import unicodedata
from collections import OrderedDict
from datetime import date, datetime, timedelta, timezone
from langchain.tools import tool

from campus_regions import REGIONS, resolve_regions
from group_features import allows_feature

# Accept only complete, single-purpose utterances. A room number, a time range,
# a reminder, negation or unrelated suffix leaves the entire turn to the agent.
_REGION = r'(?:第三教学楼|[三3]号楼|[老旧]?主楼[北南中M]?|主[北南中M]|新主楼[A-G]{0,7}(?:座|区)?|[A-G](?:座|区))'
_AREAS = re.compile(_REGION + r'(?:(?:和|及|、|,|与|/)' + _REGION + r'){0,11}')
_DAY = {'今天':0,'今日':0,'明天':1,'后天':2}
_TIME = {'上午':'morning','早上':'morning','下午':'afternoon','晚上':'evening','晚间':'evening',
         '现在':'now','目前':'now','这会儿':'now','此刻':'now'}
_STUDY = re.compile(
    r'(?:请问|麻烦|能不能|帮忙|帮我|给我|我|咱们|咱|想问下|想问一下|我想|我要|我打算|我准备|我想要){0,2}'
    r'(?:帮我|给我)?(?:查一下|查查|查下|查询|查|看看|看下|找个|找间|推荐一下|推荐个|推荐几个|推荐|想去|想在|要去|去|到|在|上|打算去|准备去)?'
    r'(?:有没有|有木有|还有没有|还有|有|哪儿|哪里|去哪|哪个教室|哪间教室|哪个屋|哪间|哪|能不能|能|可以|能去|去哪儿|找个|找间|找个地方|找个教室|找个空教室|推荐个教室|推荐一下|推荐)?'
    r'(?:适合|可以|能|可以去|能去|去|上个|上|个|间)?(?:自习|上自习|空教室|空闲教室|教室空着|教室空闲|教室可用|空的教室|空教室自习|教室可以自习|地方自习|地方能自习|推荐|推荐教室|空教室推荐|自习推荐)'
    r'(?:一下|一会儿?|的地方|的教室|哪个教室|去哪间|去哪|去哪里|还有空教室|有空教室|哪里有空教室|推荐一下|推荐几个教室|推荐个教室|教室|能去|可用|空闲)?'
    r'(?:吗|么|嘛|没|没有|呢|呗|吧|呀|啊|啦|行吗|可以吗)?')
_FOLLOW = re.compile(r'(?:那|那么|再|帮我|给我)?(?:换到|换成|换去|换|改到|改成|改去|去|看下|看看|查下|查查)?(?:的|呢|吗|吧|怎么样|咋样|如何|可以吗|有没有|的呢)?')
_FULL = re.compile(r'(?:请|帮我|给我)?(?:查|看|发|查询|看看|查下|查一下|发一下)?(?:的)?(?:全天|全日|整天|完整)?(?:的)?(?:空教室|自习)?(?:情况|课表|总览|简报|一览|报告|全天)')


def campus_fields(name, args, packet, route):
    zone = timezone(timedelta(hours=8))
    now = datetime.fromisoformat(packet['now'].replace('Z','+00:00')).astimezone(zone) if packet.get('now') else datetime.now(zone)
    data = name == 'buaa_classroom_data'
    regions = resolve_regions(None,args.get('building','三号楼'),args.get('regions'))[0]
    return dict(route=route or ('fixed' if packet['type']=='fixed_request' else 'model'),
                regions=[] if data and not args.get('building') else regions,
                date=args.get('date') or now.date().isoformat(),
                session=args.get('session','now'),
                view='data' if data else 'compact' if name=='buaa_classroom_recommend' or args.get('view')=='compact' else 'full',
                code='OK')


def clean(text):
    text = unicodedata.normalize('NFKC', text).strip().upper()
    return re.sub(r'\s+', '', re.sub(r'^大肥鱼[\s,，:]+', '', text)).rstrip('。?!~')


def regions_in(text):
    # Convert each matched token independently, so "主楼和新主楼F" never
    # confuses the main building with a seat in the new building.
    areas = _AREAS.findall(text)
    regions = []
    for area in areas:
        for token in re.split(r'和|及|、|,|与|/', area):
            if token in ('新主楼座','新主楼区'):
                return []
            if re.fullmatch('[A-G][座区]',token):
                token = '新主楼' + token
            regions.extend(resolve_regions(None,text=token)[0])
    return list(dict.fromkeys(regions))


@tool(return_direct=True)
def study_card_request(text: str, today: str, previous: dict | None = None) -> dict:
    """从单一自习请求中提取学院路楼宇、日期、时段和卡片类型。歧义请求返回空对象。"""
    if not 1 <= len(text) <= 120:
        return {}
    raw = clean(text).replace('今晚','今天晚上').replace('明晚','明天晚上').replace('明早','明天早上')
    if not raw or re.search(r'新主楼[A-Z]*[H-Z]|新主楼[A-G]*[0-9]|新主楼[座区]',raw):
        return {}
    if re.fullmatch(r'我(?:现在|正在|今天)?在'+_REGION+r'(?:上)?自习',raw):
        return {}
    if previous and previous.get('first') and re.fullmatch(r'(?:再|给我|帮我)?(?:换一?间|换一?个|换个教室|再推荐一间)(?:吧|呗|呢)?',raw):
        return dict(regions=previous['regions'],date=previous['date'],session=previous['session'],
                    view='compact',route='followup',exclude_room=previous['first'])
    days = re.findall('|'.join(_DAY), raw)
    times = re.findall('|'.join(_TIME), raw)
    if len(days)>1 or len(times)>1:
        return {}
    # Only accept a bare seat letter in an established classroom conversation.
    if previous and re.fullmatch(r'(?:那|换到|换成|换|改成)?[A-G](?:呢|吧|怎么样)?',raw):
        raw = re.sub('[A-G]',r'新主楼\g<0>座',raw)
    regions = regions_in(raw)
    if any(r not in REGIONS for r in regions) or len(_AREAS.findall(raw))>1:
        return {}
    rest = _AREAS.sub('',raw)
    if regions:
        # “推荐个新主楼F的空教室” and “新主楼F空教室” share the same scope.
        rest = re.sub(r'的(?=空教室|自习教室)', '', rest)
    for word in days + times:
        rest = rest.replace(word,'')
    rest = rest.replace(',','').replace('，','')
    full = bool(_FULL.fullmatch(rest))
    study = bool(_STUDY.fullmatch(rest))
    follow = bool(previous and (regions or days or times) and _FOLLOW.fullmatch(rest))
    if not (study or full or follow) or not (regions or previous):
        return {}
    if not (follow or regions or times or days or full):
        return {}
    prior = previous if previous and (follow or not regions) else {}
    day = (date.fromisoformat(today)+timedelta(days=_DAY[days[0]])).isoformat() if days else prior.get('date',today)
    session = _TIME[times[0]] if times else prior.get('session','now')
    if not times and (full or (follow and prior.get('view')=='full')):
        view,session = 'full','now'
    else:
        view = 'compact'
    return dict(regions=regions or prior['regions'],date=day,session=session,view=view,
                route='followup' if prior else 'explicit')


class StudyTurns:
    """Keep only successful scopes, one per conversation and member, for ten minutes."""
    def __init__(self, clock):
        self.clock = clock
        self.scopes = OrderedDict()

    def select(self, packet, today):
        context = packet['context']
        key = (context['scope'], packet['sessionKey'], context.get('currentSpeaker'))
        old = self.scopes.pop(key, None)
        if context.get('access') == 'gray' or not allows_feature(context,'campus') or context.get('media'):
            return None
        revision = context.get('policyRevision')
        previous = None
        if old and allows_feature(context,'memory') and old[1:3] == (revision,today) and 0 <= self.clock()-old[0] < 600:
            previous = old[3]
        if not previous and not _AREAS.search(clean(packet['text'])):
            return None
        scope = study_card_request.invoke(dict(text=packet['text'],today=today,previous=previous))
        if not scope:
            return None
        args = {k:scope[k] for k in ('regions','date','session','view')}
        if args['view']=='compact' and (args['date']==today or 'exclude_room' in scope):
            del args['view']
            if 'exclude_room' in scope:
                args['exclude_room'] = scope['exclude_room']
            return 'buaa_classroom_recommend',args,scope['route']
        return 'buaa_classroom_query',args,scope['route']

    def remember(self, packet, today, info, first=None):
        context = packet['context']
        if not allows_feature(context,'memory') or not info.get('regions') or not set(info['regions']) <= set(REGIONS):
            return
        key = (context['scope'],packet['sessionKey'],context.get('currentSpeaker'))
        scope = {k:info[k] for k in ('regions','date','session','view')}
        if first and re.fullmatch(r'[\w（）()· .-]{1,64}',first):
            scope['first'] = first
        self.scopes[key] = (self.clock(),context.get('policyRevision'),today,scope)
        if len(self.scopes)>256:
            self.scopes.popitem(last=False)
