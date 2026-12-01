import unittest
from unittest.mock import patch

from langchain_core.messages import AIMessage
from test_agent_worker import ScriptedModel, call, packet
from agent_worker import build_runner
from static_forecast import resolve_place


class WeatherPlaceRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.args = {'city': '桃源仙谷景区', 'hours': 48, 'day': 'tomorrow'}
        self.model = ScriptedModel()
        self.runner = build_runner(model_factory=lambda _: self.model, profiling=True)
        self.grants = []
        self.executes = []
        self.denied = None
        self.miss = {'text': '未找到该地点，请补充省市。', 'location_error': 'LOCATION_NOT_FOUND'}
        self.runner.gateway = self.gateway
        poi = dict(id='B001', name='桃源仙谷自然风景区', type='风景名胜', pname='北京市',
                   adname='密云区', location='116.794133,40.541541')
        self.fetch = self.enterContext(patch('amap_places.fetch', return_value={'status': '1', 'pois': [poi]}))
        self.enterContext(patch('amap_places.credential', return_value='test'))
        self.enterContext(patch('worker_business.execute', side_effect=self.execute))

    def gateway(self, request, op, **fields):
        self.grants.append((op, fields['tool']))
        return {'allowed': op != self.denied, 'config': packet()['config']}

    def execute(self, name, args, packet, performance, grant):
        self.executes.append((name, args))
        if args['city'] == 'amap-B001':
            self.assertEqual(resolve_place(args['city'])['latitude'], 40.540209)
            return {'text': '', 'media': {'type': 'video'}}
        return dict(self.miss)

    def run_request(self, *actions, **overrides):
        self.model.responses = [call('temperature_video', self.args), *actions]
        return self.runner.run(packet(text='明天桃源仙谷景区48小时气温', replyFormat='attachment-v1', **overrides))

    def test_model_selects_local_poi_and_retries_only_original_tool(self):
        out = self.run_request(call('search_weather_places', {'query': '北京 桃源仙谷'}),
                               call('retry_weather_at_place', {'candidate_id': 'amap-B001'}))
        self.assertIn('media', out)
        self.assertEqual([args for name, args in self.executes], [self.args, {**self.args, 'city': 'amap-B001'}])
        self.assertEqual(self.grants, [(op, 'temperature_video') for op in
                         ('authorize', 'weather_place_recovery', 'weather_place_continue')])
        self.assertEqual(self.fetch.call_args.kwargs['keywords'], '北京 桃源仙谷')
        self.assertIn('桃源仙谷自然风景区', self.model.seen[-1][-1].content)
        self.assertNotIn('116.79', self.model.seen[-1][-1].content)

    def test_model_can_requery_then_ask_and_cannot_guess_an_id(self):
        out = self.run_request(call('search_weather_places', {'query':'旧别名'}),
                               call('search_weather_places', {'query':'桃源仙谷'}),
                               call('clarify_weather_place', {'candidate_ids':[]}))
        self.assertIn('所在省市', out['text'])
        self.assertNotIn('search_weather_places', self.model.bound[-1])
        self.assertEqual((self.fetch.call_count, len(self.executes)), (2, 1))
        out = self.run_request(call('search_weather_places', {'query':'桃源仙谷'}),
                               call('retry_weather_at_place', {'candidate_id':'amap-OtherSession'}))
        self.assertEqual(out['text'], self.miss['text'])
        self.assertEqual(len(self.executes), 2)

    def test_no_repeat_when_second_grant_denied_or_model_calls_parallel_tools(self):
        self.denied = 'weather_place_continue'
        out = self.run_request(call('search_weather_places', {'query':'桃源仙谷'}),
                               call('retry_weather_at_place', {'candidate_id':'amap-B001'}))
        self.assertEqual(out['text'], self.miss['text'])
        self.assertEqual(len(self.executes), 1)
        both = AIMessage(content='', tool_calls=[dict(name='search_weather_places', args={'query':q}, id=q)
                                                for q in ['甲','乙']])
        self.run_request(both)
        self.assertEqual(self.fetch.call_count, 1)

    def test_same_name_two_streets_can_be_clarified(self):
        base = self.fetch.return_value['pois'][0]
        self.fetch.return_value = {'status':'1', 'pois':[
            dict(base, id='N', cityname='北京市', address='北路18号'),
            dict(base, id='S', cityname='北京市', address='南街2号')]}
        out = self.run_request(call('search_weather_places', {'query':'桃源仙谷'}),
                               call('clarify_weather_place', {'candidate_ids':['amap-N','amap-S']}))
        self.assertEqual(len(self.executes), 1)
        self.assertIn('（北路18号）', out['text'])
        self.assertIn('（南街2号）', out['text'])

    def test_fixed_followup_reuses_only_this_speakers_selected_coordinates(self):
        base = self.fetch.return_value['pois'][0]
        self.fetch.return_value = {'status':'1', 'pois':[
            dict(base, id='N', address='北街18号', location='116.790000,40.560000'),
            dict(base, id='S', address='南街2号', location='116.794133,40.541541')]}
        resolved = []

        def render(name, args, packet, performance, grant):
            city = args['city']
            if city == self.args['city']:
                return dict(self.miss)
            point = resolve_place(city)
            resolved.append((point['id'], point['latitude']))
            return {'text':'', 'media':{'type':'video'}}

        now = [100]
        self.runner.clock = lambda: now[0]
        group = {'scope':'group', 'access':'white', 'currentSpeaker':'member-ab'}
        def followup(session='group-a', context=None, text='/动态温度'):
            return self.runner.run(packet(type='fixed_request', sessionKey=session, context=context or group,
                                          text=text, replyFormat='attachment-v1'))

        with patch('worker_business.execute', side_effect=render):
            chosen = self.run_request(call('search_weather_places', {'query':'桃源仙谷'}),
                                      call('retry_weather_at_place', {'candidate_id':'amap-S'}),
                                      sessionKey='group-a', context=group)
            self.assertIn('media', chosen)
            for _ in range(2):
                self.assertIn('media', followup())
            self.assertEqual(resolved, [('amap-S', 40.540209)]*3)
            for other in (followup(session='group-b'), followup(context={**group, 'currentSpeaker':'member-cd'})):
                self.assertEqual((other['kind'], other['reason']), ('clarify','missing_place'))
            self.assertIn('media', followup(text='/动态温度 天津'))
            self.assertIn('media', followup())
            self.assertEqual([p[0] for p in resolved[-2:]], ['tianjin','tianjin'])
            now[0] += 1800
            self.assertEqual(followup()['reason'], 'missing_place')
            self.assertEqual(self.fetch.call_count, 1)

    def test_fixed_command_can_recover_on_demand_and_source_outage_never_retries(self):
        self.model.responses = [call('search_weather_places', {'query':'北京桃源仙谷'}),
                                call('retry_weather_at_place', {'candidate_id':'amap-B001'})]
        out = self.runner.run(packet(type='fixed_request', text='/发天气图 桃源仙谷景区', config=None,
                              context={'scope':'c2c'}, replyFormat='attachment-v1'))
        self.assertIn('media', out, out)
        self.assertEqual([n for n, _ in self.executes], ['weather_image']*2)
        self.miss = {'text':'数据源暂不可用。','location_error':'LOCATION_SOURCE_UNAVAILABLE'}
        self.grants.clear()
        out = self.run_request()
        self.assertEqual(out['text'], self.miss['text'])
        self.assertEqual(self.grants, [('authorize', 'temperature_video')])

    def test_fixed_command_with_disabled_recovery_keeps_the_original_reply(self):
        self.denied = 'weather_place_recovery'
        self.runner.model_factory = lambda _: self.fail('no model call without a budget grant')
        out = self.runner.run(packet(type='fixed_request', text='/发天气图 桃源仙谷景区', config=None,
                              context={'scope':'c2c'}, replyFormat='attachment-v1'))
        self.assertEqual(out['text'], self.miss['text'])
        self.assertEqual(self.grants, [('authorize', 'weather_image'), ('weather_place_recovery', 'weather_image')])
        self.assertEqual(self.fetch.call_count, 0)
