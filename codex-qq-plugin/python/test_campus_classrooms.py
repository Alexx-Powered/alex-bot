import copy
import io
import json
import tempfile
import unittest
from datetime import datetime,timezone,timedelta
from pathlib import Path
from unittest.mock import patch,MagicMock
from pydantic import ValidationError
from campus_classrooms import build_query_tool,normalize,CampusError,query_day,SCHEMA,login_failure,browser_collect,_await_login
import campus_planner as plan
from campus_report import observations,render_report
from campus_board import board_data
from campus_worker import process

CLOCK=datetime(2026,10,29,15,0,tzinfo=timezone(timedelta(hours=8)))
CREDS={'enabled':True,'username':'offline-student','password':'offline-password'}
PAYLOAD={'e':0,'d':{'list':{'三号楼':[{'name':'(三)105','kxsds':'1,6,7,8,9,10,11,12,13,14'},
    {'name':'(三)204','kxsds':'1,2,3,4,5,6,7,8,9,10,11,12,13,14'}],
    '主楼':[{'name':'主M101','kxsds':''}],'新主楼':[{'name':'B102','kxsds':'1,14'}]}}}

class CampusTests(unittest.TestCase):
    def test_login_uses_headless_on_ecs_and_interactive_only_on_windows(self):
        for platform,expected in [('linux',False),('win32',True)]:
            seen=[]
            def collect(*args,**kw):seen.append(kw['interactive']);return copy.deepcopy(PAYLOAD)
            with patch('campus_worker.sys.platform',platform):
                result=process({'type':'campus','mode':'login','credentials':CREDS,'args':{}},collector=collect)
            self.assertTrue(result['data']['ok']);self.assertEqual(seen,[expected])
    def tool(self,collector=None,credentials=CREDS):
        return build_query_tool(credentials,Path('unused-private'),clock=lambda:CLOCK,
            collector=collector or (lambda *_a,**_k:copy.deepcopy(PAYLOAD)))

    def test_real_langchain_tool_always_projects_fixed_json_without_credentials(self):
        result=self.tool().invoke({'date':'2026-10-29'})
        self.assertTrue(result['ok']);self.assertEqual(result['schema_version'],SCHEMA)
        self.assertEqual(result['buildings'],['三号楼','主楼','新主楼'])
        self.assertEqual(result['rooms'][0]['free_periods'],[1,6,7,8,9,10,11,12,13,14])
        self.assertEqual(result['rooms'][0]['busy_periods'],[2,3,4,5])
        self.assertEqual(result['rooms'][2]['busy_periods'],list(range(1,15)))
        self.assertNotIn('offline-student',json.dumps(result))
        self.assertNotIn('offline-password',json.dumps(result))
        self.assertEqual(set(result),{'schema_version','ok','code','campus','date','fetched_at','source','semantics','buildings','rooms'})

    def test_interface_free_marks_are_preserved_even_for_earlier_periods(self):
        result=normalize(PAYLOAD,'2026-10-29',CLOCK)
        data=observations(result)
        self.assertEqual(data['rows'][0]['slots'],'FBBBBFFFFFFFFF')
        self.assertEqual(len(data['rows']),2)
        self.assertNotIn('?',data['rows'][0]['slots'])

    def test_invalid_dates_and_unconfigured_disabled_accounts_never_access_network(self):
        def forbidden(*_a,**_k):raise AssertionError('must not reach network')
        self.assertEqual(self.tool(forbidden).invoke({'date':'2026-10-28'})['code'],'CAMPUS_INVALID_DATE')
        self.assertEqual(self.tool(forbidden).invoke({'date':'2026-11-06'})['code'],'CAMPUS_INVALID_DATE')
        self.assertEqual(self.tool(forbidden,{}).invoke({})['code'],'CAMPUS_NOT_CONFIGURED')
        self.assertEqual(self.tool(forbidden,{**CREDS,'enabled':False}).invoke({})['code'],'CAMPUS_DISABLED')
        self.assertEqual(query_day('',CLOCK),'2026-10-29')

    def test_tool_schema_does_not_accept_credentials_urls_or_paths(self):
        for args in [{'username':'not-allowed'},{'password':'not-allowed'},{'url':'https://example.invalid'},{'path':'C:/'}]:
            with self.subTest(args=list(args)):
                with self.assertRaises(ValidationError):self.tool().invoke(args)

    def test_api_errors_bad_periods_duplicate_rooms_and_wrong_shapes_fail_closed(self):
        cases=[{'e':1}, {'e':0,'d':{}}, {'e':0,'d':{'list':{'三号楼':[{'name':'105','kxsds':'15'}]}}},
            {'e':0,'d':{'list':{'三号楼':[{'name':'105','kxsds':''},{'name':'105','kxsds':'1'}]}}},
            {'e':0,'d':{'list':{'三号楼':[{'name':'105','kxsds':None}]}}}]
        for payload in cases:
            with self.subTest(payload=payload):
                result=self.tool(lambda *_a,**_k:payload).invoke({})
                self.assertFalse(result['ok']);self.assertEqual(result['rooms'],[])

    def test_auth_network_and_exception_details_are_never_exposed(self):
        for error in [CampusError('CAMPUS_AUTH_FAILED'),RuntimeError('offline-password and account data')]:
            def failed(*_a,**_k):raise error
            result=self.tool(failed).invoke({})
            self.assertFalse(result['ok'])
            self.assertNotIn('offline-password',json.dumps(result))
            self.assertEqual(result['rooms'],[])

    def test_login_redirect_detached_frame_is_not_a_network_or_auth_failure(self):
        from unittest.mock import MagicMock
        from playwright.sync_api import Error as BrowserError
        frame=MagicMock()
        frame.locator.return_value.inner_text.side_effect=BrowserError('Frame was detached during navigation')
        self.assertIsNone(login_failure(frame))
        frame.locator.return_value.inner_text.side_effect=None
        frame.locator.return_value.inner_text.return_value='用户名或密码错误'
        self.assertEqual(login_failure(frame),'CAMPUS_AUTH_FAILED')
        frame.locator.return_value.inner_text.return_value=''
        frame.locator.return_value.is_visible.return_value=True
        self.assertEqual(login_failure(frame),'CAMPUS_INTERACTION_REQUIRED')

    def test_daily_renderer_uses_only_canvas_and_excludes_204(self):
        from PIL import Image
        data=normalize(PAYLOAD,'2026-10-29',CLOCK)
        with tempfile.TemporaryDirectory() as temp:
            import subprocess
            run = subprocess.run
            def only_canvas(command, **kwargs):
                self.assertEqual(Path(command[1]).name, 'render-worker-media.mjs')
                self.assertEqual(command[2:], ['campus'])
                return run(command, **kwargs)
            with patch('subprocess.run', side_effect=only_canvas) as renderer:
                summary={}
                artifact=render_report(data,temp,demo=True,summary=summary)
            renderer.assert_called_once()
            file=Path(temp)/'campus-output'/(artifact+'.png')
            with Image.open(file) as image:
                self.assertEqual(image.width,1800);self.assertLessEqual(image.height,16000)
                rgb = image.convert('RGB')
                self.assertEqual(rgb.getpixel((86,614)), (200,234,219))
                self.assertEqual(rgb.getpixel((735,614)), (244,246,243))
                self.assertEqual(rgb.getpixel((760,614)), (255,255,255))
            result=plan.analyze(observations(data))
            self.assertNotIn('204',result['rooms'])
            top=result['sessions']['下午']['recommendations'][0]
            self.assertEqual((top['room'],top['grade'],top['usable_until']),('105','A','22:15'))
            self.assertEqual(summary,plan.daily_trace(result))
            self.assertEqual(summary['gapPeriods'],4)
            self.assertTrue(file.stat().st_size<1_500_000)
            self.assertEqual(json.loads((file.parent/'latest.json').read_text(encoding='utf-8'))['rooms'],data['rooms'])

    def test_reference_rooms_use_their_own_timetable_only_and_do_not_change_any_plan(self):
        data = normalize(PAYLOAD, '2026-10-29', CLOCK)
        def model(snapshot):
            return board_data(plan.analyze(observations(snapshot)), snapshot)
        original = model(data)
        self.assertEqual(original['reference'], [{'name': name, 'slots': '?'*14} for name in ('主201','主219')])
        extra = [
            {'building': '主楼', 'room': '主201', 'free_periods': list(range(1,15))},
            {'building': '主楼', 'room': '主219', 'free_periods': []},
            {'building': '主楼', 'room': '主北219', 'free_periods': [7]},
            {'building': '新主楼', 'room': 'A201', 'free_periods': [8]},
        ]
        updated = model({**data, 'rooms': data['rooms'] + extra})
        self.assertEqual(updated['reference'], [{'name': '主201', 'slots': 'F'*14}, {'name': '主219', 'slots': 'B'*14}])
        for key in ('small', 'other', 'sessions', 'overview'):
            self.assertEqual(updated[key], original[key])

    def test_overview_matches_continuous_and_partial_windows(self):
        data = normalize(PAYLOAD, '2026-10-29', CLOCK)
        data['rooms'] = [{'building': '三号楼', 'room': '105', 'free_periods': [1,2,3,4,5,10,11,12,13,14]},
                         {'building': '主楼', 'room': '主219', 'free_periods': list(range(1,15))}]
        data['rooms'][0]['busy_periods'] = sorted(set(range(1,15))-set(data['rooms'][0]['free_periods']))
        overview = board_data(plan.analyze(observations(data)), data)['overview']
        self.assertEqual(overview['headline'], '全天有空档，请分时段选择')
        self.assertEqual(overview['notice'], '第6—9节未查到空闲教室。')
        self.assertEqual([(p['kind'],p['room'],p['time']) for p in overview['picks']], [
            ('B 级','105','08:00–12:15'), ('D 级','105','17:25–22:15'), ('A 级','105','18:15–22:15')])
        data['rooms'][0]['free_periods'] = []
        data['rooms'][0]['busy_periods'] = sorted(set(range(1,15))-set(data['rooms'][0]['free_periods']))
        overview = board_data(plan.analyze(observations(data)), data)['overview']
        self.assertTrue(all(not p['time'] for p in overview['picks']))
        self.assertEqual(overview['headline'], '全天有空档，请分时段选择')

    def test_daily_board_keeps_reference_grid_and_grades_when_regular_room_owns_the_day(self):
        from PIL import Image
        data=normalize(PAYLOAD,'2026-10-29',CLOCK)
        def row(name,free,building='三号楼'):
            return dict(room=name,building=building,free_periods=list(free),
                        busy_periods=sorted(set(range(1,15))-set(free)))
        data['rooms']=[row('105',range(1,6)), row('201',range(1,15)),
                       row('主201',[1,14],'主楼'), row('主219',[2],'主楼')]
        board=board_data(plan.analyze(observations(data)),data)
        self.assertEqual(board['best']['room'],'201')
        self.assertEqual(board['allDayCount'],1)
        self.assertEqual([r['grade'] for r in board['sessions'][0]['plans']],['B','S'])
        with tempfile.TemporaryDirectory() as temp:
            artifact=render_report(data,temp)
            with Image.open(Path(temp)/'campus-output'/(artifact+'.png')) as im:
                rgb=im.convert('RGB')
                self.assertEqual(rgb.getpixel((814,642)),(234,229,245))
                start=494+284+2*58+2*78+124+25+108
                for j,ref in enumerate(board['reference']):
                    for n,state in enumerate(ref['slots']):
                        x=40+113+n*35+12*(n//5)
                        self.assertEqual(rgb.getpixel((x+15,start+j*78+8)),
                                         (200,234,219) if state=='F' else (255,255,255))

    def test_render_transfer_day_and_day_without_candidates(self):
        for periods,expected in [(['1,2,3,4,5,6,7','8,9,10,11,12,13,14'],'route'),(['',''],'gap')]:
            with self.subTest(expected=expected), tempfile.TemporaryDirectory() as temp:
                data=normalize({'e':0,'d':{'list':{'三号楼':[
                    {'name':r,'kxsds':p} for r,p in zip(['105','106'],periods)]}}},'2026-10-29',CLOCK)
                summary={}
                artifact=render_report(data,temp,summary=summary)
                self.assertEqual(summary['kind'],expected)
                self.assertLess((Path(temp)/'campus-output'/(artifact+'.png')).stat().st_size,1_500_000)

    def test_dedicated_worker_returns_only_json_and_no_credential_echo(self):
        result=process({'type':'campus','mode':'query','args':{},'credentials':{}},collector=lambda *_a,**_k:PAYLOAD)
        self.assertEqual(result['kind'],'campus');self.assertIsNone(result['artifact_id'])
        self.assertEqual(result['data']['code'],'CAMPUS_NOT_CONFIGURED')

    def test_morning_profile_is_host_owned_and_default_tool_protocol_unchanged(self):
        with patch('campus_worker.browser_collect',return_value={'e':1}) as collect:
            for mode,extra in [('query',{}),('report',{}),('report',{'timeout_profile':'morning'})]:
                result=process({'type':'campus','mode':mode,'args':{},'credentials':CREDS,**extra})
                self.assertEqual(result['data']['code'],'CAMPUS_AUTH_FAILED')
                self.assertEqual(collect.call_args.kwargs.get('timeout_profile','normal'),extra.get('timeout_profile','normal'))
            for mode,profile in [('query','morning'),('login','morning'),('report',900000)]:
                count=collect.call_count
                result=process({'type':'campus','mode':mode,'args':{},'credentials':CREDS,'timeout_profile':profile})
                self.assertEqual(result['data']['code'],'CAMPUS_QUERY_FAILED')
                self.assertEqual(collect.call_count,count)
        with self.assertRaises(ValidationError):self.tool().invoke({'timeout_profile':'morning'})

    def test_slow_school_response_gets_longer_budget_only_for_scheduled_profile(self):
        # Deliver the real-shaped initial payload at 45 seconds. Ordinary
        # queries time out at 40; the scheduled profile can continue to search.
        for profile,succeeds in [('normal',False),('morning',True)]:
            with self.subTest(profile=profile):
                clock=[0.0];callbacks={}
                page=MagicMock();page.frames=[]
                initial=MagicMock(ok=True,url='https://app.buaa.edu.cn/buaafreeclass/wap/default/index1')
                initial.body.return_value=b'{}'
                initial.json.return_value={'e':0,'d':{'xqs':[{'name':'学院路校区','xqid':'offline'}]}}
                page.on.side_effect=lambda event,callback:callbacks.update({event:callback})
                def tick(ms):
                    clock[0]+=ms/1000
                    if clock[0]>=45:callbacks['response'](initial)
                page.wait_for_timeout.side_effect=tick
                context=MagicMock();context.new_page.return_value=page
                response=context.request.get.return_value;response.ok=True
                response.body.return_value=b'{}';response.json.return_value=copy.deepcopy(PAYLOAD)
                browser=MagicMock();browser.new_context.return_value=context
                playwright=MagicMock();playwright.chromium.launch.return_value=browser
                with patch('playwright.sync_api.sync_playwright') as manager,patch('campus_classrooms.sys.platform','linux'),patch('campus_classrooms.time.monotonic',side_effect=lambda:clock[0]):
                    manager.return_value.__enter__.return_value=playwright
                    if succeeds:
                        result=browser_collect(CREDS,Path('unused-private'),'2026-10-29',timeout_profile=profile)
                        self.assertEqual(result,PAYLOAD)
                        self.assertEqual(context.request.get.call_args.kwargs['timeout'],60_000)
                        self.assertEqual(context.request.get.call_count,1)
                    else:
                        with self.assertRaises(CampusError) as error:browser_collect(CREDS,Path('unused-private'),'2026-10-29',timeout_profile=profile)
                        self.assertEqual(error.exception.code,'CAMPUS_LOGIN_TIMEOUT')
                        context.request.get.assert_not_called()
                self.assertEqual(page.goto.call_args.kwargs['timeout'],60_000 if succeeds else 25_000)
                context.close.assert_called_once();browser.close.assert_called_once()

    def test_login_action_timeout_reports_only_the_failed_step(self):
        from playwright.sync_api import TimeoutError as BrowserTimeout
        for failed_step,expected_stage,expected_code in [
            (0,'campus_login_fill_account','CAMPUS_LOGIN_ACCOUNT_TIMEOUT'),
            (1,'campus_login_fill_password','CAMPUS_LOGIN_PASSWORD_TIMEOUT'),
            (2,'campus_login_click','CAMPUS_LOGIN_SUBMIT_TIMEOUT'),
        ]:
            with self.subTest(stage=expected_stage):
                page=MagicMock();frame=MagicMock(url='https://sso.buaa.edu.cn/login');page.frames=[frame]
                account,secret,captcha,submit=(MagicMock() for _ in range(4))
                frame.locator.side_effect={'#unPassword':account,'#pwPassword':secret,'#cptPassword':captcha,
                    'input[onclick="loginPassword()"]':submit}.__getitem__
                account.count.return_value=secret.count.return_value=1
                account.is_visible.return_value=True
                captcha.is_visible.return_value=False
                actions=[account.fill,secret.fill,submit.click]
                actions[failed_step].side_effect=BrowserTimeout('offline-password')
                traces=[]
                with self.assertRaises(CampusError) as failure:
                    _await_login(page,{},CREDS,interactive=False,login_seconds=120,action_ms=20_000,
                        on_stage=lambda stage,phase,**fields:traces.append((stage,phase,fields)))
                self.assertEqual(failure.exception.code,expected_code)
                self.assertEqual(traces[-1][:2],(expected_stage,'error'))
                self.assertEqual(traces[-1][2]['timeoutMs'],20_000)
                self.assertNotIn('offline-password',str(traces))
                self.assertTrue(all(not action.called for action in actions[failed_step+1:]))

    def test_no_free_rooms_does_not_invent_recommendations(self):
        data=normalize({'e':0,'d':{'list':{'三号楼':[{'name':'105','kxsds':''}]}}},'2026-10-29',CLOCK)
        result=plan.analyze(observations(data))
        self.assertEqual(data['rooms'][0]['free_periods'],[])
        self.assertTrue(all(not s['recommendations'] for s in result['sessions'].values()))

class CampusRoutingTests(unittest.TestCase):
    def test_owner_agent_routes_to_campus_without_campus_secrets_or_json_in_model(self):
        import agent_worker
        from test_agent_worker import ScriptedModel,call,packet
        model=ScriptedModel(responses=[call('buaa_classroom_query',{'date':'2026-10-29'})])
        calls=[]
        runner=agent_worker.build_runner(model_factory=lambda _c:model,rpc_callback=lambda *args:calls.append(args) or '本机图片已生成。')
        result=runner.run(packet(text='学院路现在有什么空教室，给我三号楼简报',context={'scope':'c2c'}))
        self.assertEqual(result['kind'],'tool');self.assertEqual(calls[0][2],'buaa_classroom_query')
        self.assertIn('buaa_classroom_query',model.bound[0]);self.assertEqual(len(model.seen),1)
        self.assertNotIn('offline-student',str(model.seen));self.assertNotIn('offline-password',str(model.seen))

    def test_group_agent_has_no_campus_tool(self):
        import agent_worker
        from test_agent_worker import ScriptedModel,call,packet
        model=ScriptedModel(responses=[call('clarify_or_ignore',{'reason':'ignore'})])
        runner=agent_worker.build_runner(model_factory=lambda _c:model,rpc_callback=lambda *_a:self.fail('no RPC'))
        result=runner.run(packet(text='查学院路空教室',context={'scope':'group','currentSpeaker':'member-123abc','groupContext':[]}))
        self.assertEqual(result['kind'],'ignore');self.assertNotIn('buaa_classroom_query',model.bound[0])

if __name__=='__main__':unittest.main()
