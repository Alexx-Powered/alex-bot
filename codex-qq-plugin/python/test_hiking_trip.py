import copy,json,tempfile,unittest
from datetime import datetime,timedelta
from pathlib import Path
from unittest.mock import patch
from hiking_trip import *
from hiking_catalog import validate_profile,HikingStore,extract_profiles,ingest_profile,ingest_candidates
from research_queue import ResearchQueue
from rag_store import RagStore

class HikingTests(unittest.TestCase):
    def tempdir(self):
        root=Path(__file__).resolve().parents[1]/'test-output/hiking-tests';root.mkdir(parents=True,exist_ok=True)
        return tempfile.TemporaryDirectory(dir=root)
    def profile(self):
        return validate_profile({'topic':'测试山','variant':'两日穿越','sources':[{'url':'https://www.2bulu.com/a','title':'测试行程','date':'2026-11-07'}],
          'days':[{'route':['山村','湖畔'],'sleep':{'name':'湖畔','kind':'tent'}},{'route':['湖畔','山村'],'sleep':None}]})
    def weather(self):
        start=datetime(2026,11,7)
        return {name:{(start+timedelta(hours=i)).isoformat(timespec='minutes'):{'temperature_2m':temp,'cloud_cover':40,'precipitation':1 if i%24 else 3,'rain':.5,'showers':.2,'snowfall':.1,'wind_gusts_10m':2} for i in range(72)} for name,temp in [('山村',10),('湖畔',-2)]}
    def test_route_movement_precip_interval_and_complete_night(self):
        value=plan_weather(self.profile(),date(2026,11,7),self.weather())
        self.assertEqual(value['days'][0]['series'][0][0],10)
        self.assertEqual(value['days'][0]['series'][16][0],-2)
        self.assertEqual(value['days'][0]['stats']['precip'],26)
        self.assertEqual(value['days'][0]['stats']['rain'],16.8)
        self.assertEqual(value['nights'][0]['low'],-2)
        self.assertEqual(value['nights'][0]['comfort'],-2)
    def test_sleeping_bag_comfort_matches_actual_night_low_without_margin_or_floor(self):
        for temperature in [-2.3,3.6]:
            weather=self.weather()
            for row in weather['湖畔'].values():row['temperature_2m']=temperature
            night=plan_weather(self.profile(),date(2026,11,7),weather)['nights'][0]
            self.assertEqual(night['low'],temperature)
            self.assertEqual(night['comfort'],temperature)
    def test_missing_camp_never_uses_village(self):
        weather=self.weather();del weather['湖畔']['2026-11-08T08:00']
        self.assertIsNone(plan_weather(self.profile(),date(2026,11,7),weather)['nights'][0]['comfort'])
        del weather['湖畔']
        card=plan_weather(self.profile(),date(2026,11,7),weather)
        self.assertEqual(card['days'][0]['stats']['min'],10)
        self.assertEqual(card['days'][0]['coverage']['min'],24)
        self.assertEqual(card['days'][0]['weather_reference'],'山村')
        self.assertEqual(card['days'][0]['series'][16][0],10)
        self.assertIsNone(card['nights'][0]['low'])
    def test_partial_day_reports_known_hours_instead_of_erasing_every_stat(self):
        series=[[hour-5,hour*2,1,.5,.1,hour,0] for hour in range(24)]
        for hour in [8,12,16]:series[hour]=[None]*6+[1]
        stats,coverage=day_statistics(series)
        self.assertEqual(stats,{'min':-5,'max':18,'cloud':22.86,'precip':21,'rain':10.5,'snow':2.1,'gust':23})
        self.assertEqual(set(coverage.values()),{21})
        self.assertEqual(series[12],[None]*6+[1])
    def test_daily_missing_fields_are_independent_and_no_data_is_not_zero(self):
        series=[[10,None,0,0,0,2,0] for _ in range(24)];series[0][0]=None
        stats,coverage=day_statistics(series)
        self.assertEqual(stats['min'],10);self.assertEqual(coverage['min'],23)
        self.assertIsNone(stats['cloud']);self.assertEqual(coverage['cloud'],0)
        self.assertEqual(stats['precip'],0);self.assertEqual(coverage['precip'],24)
        empty,counts=day_statistics([[None]*6+[0] for _ in range(24)])
        self.assertTrue(all(v is None for v in empty.values()));self.assertEqual(set(counts.values()),{0})
    def test_partial_hours_keep_partial_status_even_with_every_place_located(self):
        weather=self.weather();weather['山村']['2026-11-07T01:00']['temperature_2m']=None
        points={name:{'lat':30,'lon':100,'source':'https://www.openstreetmap.org/node/1'} for name in weather}
        with patch('hiking_trip.catalog',return_value=[self.profile()]),patch('hiking_trip.resolve_points',return_value=points),patch('hiking_trip.forecasts',return_value=(weather,'2026-11-07T08:00:00+08:00',None)):
            card=make_trip('测试山',source='发 徒步 测试山',now=datetime(2026,11,7,tzinfo=TZ))
        self.assertEqual(card['status'],'partial');self.assertEqual(card['missing'],[])
        self.assertEqual(card['days'][0]['stats']['min'],-2)
        self.assertEqual(card['days'][0]['coverage']['min'],23)
        self.assertEqual(card['days'][0]['coverage']['cloud'],24)
        self.assertIsNone(card['days'][0]['series'][1][0])
    def test_ambiguous_geocoder_is_rejected(self):
        def fake(*args,**kwargs):return {'features':[{'properties':{'name':'龙山村','osm_type':'N','osm_id':i,'osm_key':'place','osm_value':'village'},'geometry':{'coordinates':coord}} for i,coord in [(1,[114,27]),(2,[115,27])]]}
        self.assertIsNone(locate('龙山村',fetcher=fake))
        self.assertEqual(locate('龙山村',{'lat':27,'lon':113},fetcher=fake)['lon'],114)
    def test_horizon_no_fetch_and_no_fake_cache(self):
        def fail(*a,**k):raise AssertionError('must not fetch')
        result=forecasts({'湖':{'lat':30,'lon':100}},date(2027,1,1),date(2027,1,3),fetcher=fail,now=datetime(2026,11,7,tzinfo=TZ))
        self.assertEqual(result[2],'FORECAST_OUTSIDE_HORIZON')
    def test_payload_partial_and_independent_alternative(self):
        profile=self.profile();inn=copy.deepcopy(profile);inn['variant']='住店往返';inn['days'][0]['route']=['山村'];inn['days'][0]['sleep']={'name':'山村','kind':'inn'}
        point={'山村':{'lat':30,'lon':100,'source':'https://www.openstreetmap.org/node/1'},'湖畔':{'lat':30.1,'lon':100.1,'source':'https://www.openstreetmap.org/node/2'}}
        with patch('hiking_trip.catalog',return_value=[profile,inn]),patch('hiking_trip.resolve_points',return_value=point),patch('hiking_trip.forecasts',return_value=(self.weather(),'2026-11-07T08:00:00+08:00',None)):
            card=make_trip('测试山',source='发 徒步 测试山',now=datetime(2026,11,7,tzinfo=TZ))
        self.assertEqual(card['days'][0]['stats']['min'],-2)
        self.assertEqual(card['alternate']['days'][0]['stats']['min'],10)
        self.assertEqual(card['alternate']['nights'][0]['comfort'],None)
    def test_kailash_uses_five_reviewed_points_and_two_distinct_overnights(self):
        def fetch(points,start,end,**kwargs):
            self.assertEqual(list(points),['塔钦','曲古寺','止热寺','卓玛拉山口','尊珠寺'])
            self.assertEqual(len({p['source'] for p in points.values()}),5)
            self.assertTrue(all(30.9<p['lat']<31.2 and 81.2<p['lon']<81.45 for p in points.values()))
            self.assertEqual(end,start+timedelta(days=3))
            base=datetime.combine(start,datetime.min.time())
            times=[(base+timedelta(hours=i)).isoformat(timespec='minutes') for i in range(96)]
            data={name:{at:dict(temperature_2m=low,cloud_cover=30,precipitation=0,rain=0,showers=0,
                                snowfall=0,wind_gusts_10m=3) for at in times}
                  for name,low in zip(points,[2,0,-8,-16,-4])}
            return data,'2026-12-24T08:00:00+08:00',None
        with patch('hiking_trip.forecasts',side_effect=fetch):
            card=make_trip('冈仁波齐转山',source='发 徒步 冈仁波齐转山',now=datetime(2026,12,24,tzinfo=TZ),
                           locator=lambda *a:self.fail('bundled points must not need geocoding'))
        self.assertEqual(card['status'],'ok')
        self.assertEqual(card['missing'],[])
        self.assertEqual([d['distance'] for d in card['days']],[22,22,12])
        self.assertEqual(card['days'][1]['stats']['min'],-16)
        self.assertEqual([(n['name'],n['kind'],n['low'],n['comfort']) for n in card['nights']],
                         [('止热寺','inn',-8,None),('尊珠寺','inn',-4,None)])
        self.assertEqual([d['distance'] for d in card['alternate']['days']],[22,34])
        self.assertEqual(card['days'][0]['route'][0],card['days'][-1]['route'][-1])

    def test_explicit_kailash_command_uses_the_fixed_tool_even_with_chat_available(self):
        from agent_worker import Runner
        runner=Runner(self.fail,self.fail,time.time)
        def matched(text):
            return runner.run(dict(type='match_media',id='hiking_test',text=text,
                                   now='2026-12-24T08:00:00+08:00'))['matched']
        self.assertTrue(matched('发 徒步 冈仁波齐转山'))
        self.assertTrue(matched('发 徒步 冈仁波齐 两日 2027-02-02 不露营'))
        self.assertFalse(matched('冈仁波齐转山三天需要带什么？'))
        self.assertFalse(matched('发 徒步 冈仁波齐转山 然后查教室'))

    def test_kailash_fixed_query_selects_documented_variant_and_date(self):
        from fixed_commands import parse
        now=datetime(2026,12,24,tzinfo=TZ)
        for name,duration,n in [('冈仁波齐','两日',2),('冈仁波齐峰','3天',3),('冈仁波齐外转山','两日线',2)]:
            text=f'发 徒步 {name} {duration} 2027-02-02 不露营'
            tool,args=parse(text,now.date())
            self.assertEqual(tool,'hiking_trip_card')
            with patch('hiking_trip.forecasts',return_value=({},None,'FORECAST_OUTSIDE_HORIZON')):
                card=build_hiking_tool(source=text).invoke(args)['hikingCard']
            self.assertEqual(card['topic'],'冈仁波齐转山')
            self.assertEqual(len(card['days']),n)
            self.assertEqual(card['start'],'2027-02-02')
            self.assertTrue(all(r['low'] is None and r['comfort'] is None for r in card['nights']))
            self.assertEqual(card['error'],'FORECAST_OUTSIDE_HORIZON')

    def test_kailash_never_invents_camping_or_accepts_unmentioned_destination(self):
        card=make_trip('冈仁波齐',route_variant='两日线',overnight='tent',source='冈仁波齐 两日线 露营')
        self.assertEqual(card['status'],'pending')
        self.assertEqual(card['days'],[])
        with self.assertRaisesRegex(ValueError,'HIKING_PUBLIC_NAME_REQUIRED'):
            make_trip('冈仁波齐',source='发 徒步 其他路线')
        self.assertEqual(route_topic('冈仁波齐内转山'),'冈仁波齐内转山')

    def test_catalogue_types_and_bounded_route_storage(self):
        profiles=seed_profiles();self.assertGreaterEqual(len({p['topic'] for p in profiles}),3)
        with self.tempdir() as temp:
            q=ResearchQueue(Path(temp)/'queue.sqlite3');s=HikingStore(q);p=self.profile()
            p['checked_at']=q.clock()
            s.put(p);self.assertEqual(s.get('测试山'),[])
            s.put(p,machine_checked=True)
            self.assertEqual(s.get('测试山')[0]['variant'],p['variant'])
            canonical=RagStore(Path(temp)/'rag.sqlite3');ingest_profile(canonical,p)
            q.clock=lambda:time.time()+8*86400
            self.assertEqual(s.get('测试山'),[])
    def test_extraction_grounding_rejects_invented_camp_and_coordinates(self):
        p=self.profile();p.pop('points');p.pop('reviewed');p.pop('checked_at');p.pop('notice');p.pop('season')
        evidence=['第1天测试山山村至湖畔，湖畔露营，第二天继续徒步。','第2天湖畔回到山村，行程结束，离山返程。']
        for d,e in zip(p['days'],evidence):d['evidence']=e;d.pop('distance_km')
        pages=[{'url':p['sources'][0]['url'],'title':'测试山行程','text':'\n'.join(evidence)}]
        value=extract_profiles('测试山',pages,'unused',requester=lambda:json.dumps({'profiles':[p]}))
        self.assertEqual(len(value),1);self.assertFalse(value[0]['reviewed']);self.assertEqual(value[0]['points'],{})
        p['days'][0]['sleep']['name']='虚构营地'
        self.assertEqual(extract_profiles('测试山',pages,'unused',requester=lambda:json.dumps({'profiles':[p]})),[])
    def test_private_topic_not_sent_to_search(self):
        with self.assertRaises(ValueError):make_trip('我家后山',source='去我家后山徒步')
    def test_extraction_line_numbers_bind_original_evidence_without_llm_copying(self):
        lines=['测试山路线攻略，各天行程如下。','D1 山村至湖畔营地，湖畔营地露营。','D2 湖畔营地返回山村，徒步结束。']
        p={'topic':'测试山','variant':'两日','days':[
            {'route':['山村','湖畔营地'],'sleep':{'name':'湖畔营地','kind':'tent'},'source':0,'evidence_lines':[2,2]},
            {'route':['湖畔营地','山村'],'sleep':None,'source':0,'evidence_lines':[3,3]}]}
        pages=[{'url':'https://www.8264.com/a','title':'测试山攻略','text':'\n'.join(lines)}]
        result=extract_profiles('测试山',pages,'unused',requester=lambda:json.dumps({'profiles':[p]}))
        self.assertEqual(result[0]['days'][0]['evidence'],lines[1])
        p['days'][0]['evidence_lines']=[3,3]
        self.assertEqual(extract_profiles('测试山',pages,'unused',requester=lambda:json.dumps({'profiles':[p]})),[])
        p['days'][0]['evidence_lines']=[0,100]
        self.assertEqual(extract_profiles('测试山',pages,'unused',requester=lambda:json.dumps({'profiles':[p]})),[])
    def test_chinese_day_labels_and_camp_do_not_invent_tents_or_inns(self):
        p={'topic':'测试山','variant':'三日穿越','days':[
          {'route':['起点村','湖畔营地'],'sleep':{'name':'湖畔营地','kind':'tent'},'source':0,'evidence':'第一天：测试山从起点村徒步到湖畔营地，结束当天行程。'},
          {'route':['湖畔营地','山脊营地'],'sleep':{'name':'山脊营地','kind':'camp'},'source':0,'evidence':'第二天：湖畔营地到山脊营地，沿途经过草甸。'},
          {'route':['山脊营地','终点村'],'sleep':None,'source':0,'evidence':'第三天：山脊营地翻过垭口，徒步至终点村结束。'}]}
        pages=[{'url':'https://www.8264.com/a','title':'测试山三日行程','text':'\n'.join(d['evidence'] for d in p['days'])}]
        result=extract_profiles('测试山',pages,'unused',requester=lambda:json.dumps({'profiles':[p]}))
        self.assertEqual(len(result),1);self.assertEqual(result[0]['days'][0]['sleep']['kind'],'camp')
        self.assertFalse(inn_plan(result[0]))
        missing=copy.deepcopy(result[0]);missing['days'][0]['sleep']=None;missing['days'][1]['sleep']=None
        self.assertFalse(inn_plan(missing))
        for d in p['days']:d['source']=1
        pages.insert(0,{'url':'https://example.gov.cn/notice','title':'测试山公告','text':'测试山公告没有路线行程。'})
        result=extract_profiles('测试山',pages,'unused',requester=lambda:json.dumps({'profiles':[p]}))
        self.assertEqual(result[0]['sources'][0]['url'],'https://www.8264.com/a')
        self.assertEqual(len(result[0]['sources']),1)
    def test_unmapped_route_does_not_trust_a_single_global_homonym(self):
        p=self.profile();calls=[]
        def locator(name,anchor=None):
            calls.append(name)
            return {'lat':30,'lon':100,'source':'https://www.openstreetmap.org/node/1'} if name=='山村' else None
        points=resolve_points('测试山',[p],locator=locator)
        self.assertEqual(points,{});self.assertLessEqual(len(calls),7)
    def test_unmapped_route_uses_local_consensus_and_rejects_remote_homonym(self):
        p=self.profile();p['days'][0]['route']=['山村','湖畔','垭口'];calls=[]
        known={n:{'lat':lat,'lon':lon,'source':f'https://www.openstreetmap.org/node/{i}'} for i,n,lat,lon in [(1,'山村',31,93),(2,'湖畔',28.5,98.6),(3,'垭口',28.51,98.61)]}
        def locator(name,anchor=None):calls.append(name);return known.get(name)
        points=resolve_points('测试山',[p],locator=locator)
        self.assertEqual(set(points),{'湖畔','垭口'});self.assertLessEqual(len(calls),7)
    def test_representative_weather_changes_by_day_and_does_not_fill_source_gaps(self):
        p=self.profile();p['days'][0]['route']=['未知起点','山村','未知营地'];p['days'][0]['sleep']={'name':'未知营地','kind':'tent'}
        p['days'][1]['route']=['未知营地','湖畔','未知终点']
        weather=self.weather();weather['山村']['2026-11-07T11:00']['temperature_2m']=None
        value=plan_weather(p,date(2026,11,7),weather)
        self.assertEqual([d['weather_reference'] for d in value['days']],['山村','湖畔'])
        self.assertEqual(value['days'][0]['coverage']['min'],23)
        self.assertEqual(value['days'][0]['coverage']['cloud'],24)
        self.assertIsNone(value['days'][0]['series'][11][0]);self.assertIsNone(value['nights'][0]['comfort'])
    def test_mountain_pass_is_a_weather_point_not_an_arbitrary_place(self):
        def fake(*a,**k):return {'features':[{'properties':{'name':'次丁垭口','osm_type':'N','osm_id':7703068703,'osm_key':'mountain_pass','osm_value':'yes'},'geometry':{'coordinates':[98.65,28.53]}}]}
        self.assertEqual(locate('次丁垭口',fetcher=fake)['lat'],28.53)
    def test_approved_regional_climate_name_keeps_complete_historical_context(self):
        from types import SimpleNamespace
        profile=self.profile();card={**plan_weather(profile,date(2026,11,7),self.weather()),'topic':'测试山','start':'2026-11-07','status':'ok','timings':{}}
        service=SimpleNamespace(normals=lambda location,month:{'months':[{'complete':True,'month':month,'temperature_mean_c':2,'precipitation_mm':20}]})
        config={'locations':{'test':'fixed-location'},'location_names':{'test':'某省测试山代表点'},'climate_service':service}
        with patch('hiking_trip.make_trip',return_value=card):
            result=build_hiking_tool(source='发 徒步 测试山',outdoor_config=config).invoke({'destination':'测试山'})
        self.assertIn('ERA5 1991—2020',result['hikingCard']['climate'])
    def test_background_promotes_only_after_committed_verification(self):
        from bounded_research import run_next
        from research_checks import perform_check
        from research_verifier import build_verifier
        from hashlib import sha256
        with self.tempdir() as temp:
            q=ResearchQueue(Path(temp)/'queue.sqlite3');q.enqueue('测试山');p=self.profile();p['checked_at']=time.time()
            body='测试山第1天山村至湖畔，湖畔露营；第2天返回山村。此为历史行程，当前开放情况需核对。'
            for day in p['days']:day['evidence']=body
            candidate={'url':p['sources'][0]['url'],'title':'测试山两日行程','text':body,'published_at':'2026-11-07','fetched_at':datetime.now(TZ).isoformat(),'content_hash':sha256(body.encode()).hexdigest()}
            result={'status':'completed','candidates':[candidate],'metrics':{},'hiking_profiles':[p]}
            store=RagStore(Path(temp)/'rag.sqlite3')
            with patch('bounded_research.run_child',return_value=result):out=run_next(q,store=store)
            self.assertEqual(out['status'],'completed')
            self.assertEqual(HikingStore(q).get('测试山'),[])
            self.assertFalse(store.active_chunks(namespace='test',domain='outdoor',include_shared=True))
            def model(packet,key):
                count=len(json.loads(packet['messages'][1]['content'])['claims'])
                self.assertEqual((packet['reasoning_effort'],packet['thinking']['type']),('max','enabled'))
                reply={'decisions':[{'status':'supported','citations':[{'source':1,'quote':body}]} for _ in range(count)]}
                return {'choices':[{'finish_reason':'stop','message':{'content':json.dumps(reply)}}]}
            graph=build_verifier('fixture',call=model)
            for _ in range(4):perform_check(q,q.claim_check(),store,'fixture',verifier=graph)
            self.assertIsNone(q.claim_check())
            self.assertEqual(HikingStore(q).get('测试山')[0]['variant'],'两日穿越')
            self.assertEqual(len({d['doc_id'] for d in store.active_chunks(namespace='test',domain='outdoor',include_shared=True)}),2)
    def test_auto_reference_never_overwrites_same_named_reviewed_route(self):
        with self.tempdir() as temp:
            store=RagStore(Path(temp)/'rag.sqlite3');p=self.profile();p['reviewed']=True
            manual=ingest_profile(store,p);p['reviewed']=False
            automatic=ingest_profile(store,p)
            self.assertNotEqual(manual['doc_id'],automatic['doc_id'])
            self.assertFalse(ingest_profile(store,{**p,'reviewed':True})['changed'])

if __name__=='__main__':unittest.main()
