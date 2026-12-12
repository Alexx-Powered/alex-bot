import unittest
from unittest.mock import patch
from langchain_core.messages import AIMessage
from campus_classrooms import envelope
import campus_planner as plan
from campus_recommendations import recommend, build_recommendation_tool, verified_explanation
import campus_worker
import agent_worker
from test_agent_worker import ScriptedModel, packet, call


def snapshot():
    data=envelope('2026-10-29','OK')
    data.update(ok=True,fetched_at='2026-10-29T09:00:00+08:00',buildings=['三号楼'])
    rooms=['105','106','107','117','119','120','123','125','126','127','201','202','203','209','214','215','204']
    data['rooms']=[dict(building='三号楼',room=room,free_periods=list(range(1,15)),busy_periods=[]) for room in rooms]
    return data


def set_busy(data,room,*periods):
    row=next(r for r in data['rooms'] if r['room']==room)
    row.update(free_periods=[p for p in range(1,15) if p not in periods],busy_periods=list(periods))


class DailyTests(unittest.TestCase):
    @staticmethod
    def daily(slots):
        return plan.analyze({'building':'三号楼','date':'2026-10-29',
                             'rows':[dict(room=r,slots=s) for r,s in slots.items()]})

    def test_same_rank_and_windows_at_the_daily_anchor_for_all_sessions(self):
        from campus_report import observations
        data = snapshot()
        data['fetched_at'] = '2026-10-29T07:25:00+08:00'
        data['rooms'] = data['rooms'][:4] + [data['rooms'][10]]
        for room, busy in [('105',[5]), ('106',[11]), ('107',[7,9]), ('117',[1,5,12])]:
            set_busy(data, room, *busy)
        result = plan.analyze(observations(data))
        self.assertEqual(result['day_plan']['rooms'], ['201'])
        self.assertEqual(result['day_plan']['moves'], 0)
        for label, session in [('上午','morning'), ('下午','afternoon'), ('晚上','evening')]:
            direct = build_recommendation_tool(data,'2026-10-29T08:00:00+08:00').invoke({'session':session})
            fields = ('room','grade','tier','usable_from','usable_until','start_period','end_period')
            def values(rows):
                return [tuple(r[k] for k in fields) for r in rows]
            rows = result['sessions'][label]['recommendations']
            self.assertEqual(values(rows),values(direct['candidates']))
            self.assertTrue(rows[0]['small'] and rows[0]['complete_remaining'])
        self.assertEqual([(r['room'], r['grade']) for r in result['sessions']['下午']['recommendations']],
                         [('105','A'), ('117','B'), ('106','B'), ('201','S'), ('107','D')])
        self.assertEqual(plan.daily_trace(result)['afternoon'],{'topGrade':'A','topUntil':'22:15'})

    def test_day_avoids_two_independent_transfers_and_never_crosses_a_class(self):
        result = self.daily({'105':'F'*5+'B'*9, '106':'B'*5+'F'*5+'B'*4,
                             '201':'F'*10+'B'*4, '202':'B'*10+'F'*4, '204':'F'*14})
        day = result['day_plan']
        self.assertEqual((day['kind'],day['moves']),('route',1))
        self.assertEqual([(s['room'],s['start'],s['end']) for s in day['segments']],
                         [('201',1,10),('202',11,14)])
        self.assertEqual(day['transfers'][0]['leave_after'],'18:15')
        trace = plan.daily_trace(result)
        self.assertEqual(trace['morning'],{'topGrade':'B','topUntil':'12:15'})
        self.assertEqual(trace['evening'],{'topGrade':'A','topUntil':'22:15'})
        self.assertNotIn('201',str(trace))

    def test_gap_unknown_and_conflicting_records_never_become_full_day(self):
        result = self.daily({'105':'F'*5+'?'+'F'*8})
        self.assertEqual(result['day_plan']['uncovered_periods'],[6])
        self.assertNotIn('moves',plan.daily_trace(result))
        row = result['sessions']['下午']['recommendations'][0]
        self.assertEqual((row['grade'],row['usable_from']), ('D','14:50'))
        result = plan.analyze({'building':'三号楼','rows':[dict(room='105',slots='F'*14),
                             dict(room='105',slots='?'*10+'B'+'?'*3)]})
        self.assertEqual(result['day_plan']['uncovered_periods'], [11])
        self.assertEqual(result['sessions']['下午']['full'][0]['usable_until'],'18:15')
        self.assertEqual(result['sessions']['晚上']['recommendations'][0]['kind'],'evening')
        empty = self.daily({'105':'B'*14})
        self.assertEqual(plan.daily_trace(empty),{'kind':'gap','gapPeriods':14,'allDayRooms':0})

    def test_session_route_has_no_single_room_grade_and_prefers_nearby(self):
        result = self.daily({'105':'FF'+'B'*12, '106':'BB'+'F'*12, '201':'BB'+'F'*12})
        pick = result['sessions']['上午']['recommendations'][0]
        self.assertEqual((pick['kind'],pick['moves']),('route',1))
        self.assertNotIn('grade',pick)
        self.assertEqual(pick['segments'][1]['room'],'106')
        self.assertEqual(plan.daily_trace(result)['morning'],{'moves':1})

    def test_late_evening_route_does_not_cover_a_gap_in_period_eleven(self):
        result = self.daily({'105':'B'*11+'FBB', '106':'B'*12+'FF'})
        session = result['sessions']['晚上']
        self.assertEqual(session['uncovered_periods'],[11])
        self.assertEqual(session['complete_count'],0)
        pick = session['recommendations'][0]
        self.assertEqual((pick['kind'],pick['start'],pick['end'],pick['moves']),('route',12,14,1))

    def test_report_refuses_incomplete_api_periods(self):
        from campus_classrooms import CampusError
        from campus_report import observations
        data = snapshot()
        data['rooms'][0]['busy_periods'] = [1]
        with self.assertRaises(CampusError) as caught:
            observations(data)
        self.assertEqual(caught.exception.code, 'CAMPUS_SCHEMA_CHANGED')


class RecommendationTests(unittest.TestCase):
    @staticmethod
    def limited(busy, clock='16:30:00', **args):
        data=snapshot()
        data['rooms']=[r for r in data['rooms'] if r['room'] in busy]
        for room,periods in busy.items():
            set_busy(data,room,*periods)
        return recommend(data,args,'2026-10-29T'+clock+'+08:00')

    def test_f203_actual_all_day_timetable_extends_to_last_period(self):
        data=envelope('2026-12-12','OK',[
            dict(building='新主楼',room='F203',free_periods=list(range(1,15)),busy_periods=[])])
        data['fetched_at']='2026-12-12T07:25:10+08:00'
        report=recommend(data,dict(regions=['新主楼F座']),'2026-12-12T12:44:28+08:00')
        row,=report['candidates']
        self.assertEqual((row['grade'],row['tier'],row['room']),('S',1,'F203'))
        self.assertEqual((row['usable_from'],row['usable_until']),('12:44','22:15'))
        self.assertEqual((row['start_period'],row['end_period']),(6,14))
        self.assertTrue(row['available_now'] and row['complete_remaining'])
        self.assertIn('S 级 · 全天无课',report['message'])
        self.assertIn('12:44—22:15',report['message'])
        self.assertIn('约 9 小时 31 分钟',report['message'])
        self.assertFalse(verified_explanation(report,'F203 肯定有座。'))
        self.assertTrue(verified_explanation(report,'可以选新主楼F座203，按课表可用到22:15。'))
        for text in ['去G203。','新主楼G座203空闲。','F203可用到21:15。','去Ｆ２０３，可用到２３：１５。']:
            self.assertFalse(verified_explanation(report,text),text)

    def test_inconsistent_or_missing_periods_do_not_earn_an_all_day_grade(self):
        data=snapshot()
        row=data['rooms'][0]
        row['busy_periods']=[10]
        self.assertEqual(recommend(data,{},'2026-10-29T12:44:00+08:00')['code'],'CAMPUS_SCHEMA_CHANGED')
        row['busy_periods']=[]
        row['free_periods'].remove(10)
        self.assertEqual(recommend(data,{},'2026-10-29T12:44:00+08:00')['code'],'CAMPUS_SCHEMA_CHANGED')
        for field in ['busy_periods','free_periods']:
            data=snapshot()
            del data['rooms'][0][field]
            self.assertEqual(recommend(data,{},'2026-10-29T12:44:00+08:00')['code'],'CAMPUS_SCHEMA_CHANGED')

    def test_complete_small_precedes_full_day_regular_but_short_or_waiting_does_not(self):
        result=self.limited({'201':[], '202':[5], '105':[11], '106':[8], '107':[9]})
        rows=result['candidates']
        self.assertEqual([(r['room'],r['grade']) for r in rows],
                         [('105','B'),('201','S'),('202','A'),('106','C'),('107','D')])
        self.assertEqual([r['tier'] for r in rows],[3,1,2,4,5])
        self.assertEqual(rows[0]['usable_until'],'18:15')
        self.assertEqual(rows[3]['usable_from'],'16:35')
        self.assertFalse(rows[3]['available_now'])
        self.assertFalse(rows[4]['complete_remaining'])

    def test_five_minutes_left_loses_to_regular_and_promotion_happens_before_limit(self):
        rooms={'201':[], '105':[9]}
        rows=self.limited(rooms,'16:30:00')['candidates']
        self.assertEqual([(r['room'],r['usable_until']) for r in rows],[('201','22:15'),('105','16:35')])
        self.assertEqual(self.limited(rooms,limit=1)['candidates'][0]['room'],'201')
        rooms['105']=[11]
        report=self.limited(rooms,limit=1)
        self.assertEqual(report['candidates'][0]['room'],'105')
        self.assertIn(plan.SIZE_POLICY,report['message'])
        self.assertEqual(self.limited(rooms,exclude_room='105')['candidates'][0]['room'],'201')

    def test_daily_top_five_keeps_full_session_small_rooms_before_regular_all_day(self):
        slots={str(n):'F'*14 for n in [201,202,203,214,215]}
        slots.update({'105':'F'*5+'B'*9,'106':'B'*5+'F'*5+'B'*4,'107':'B'*10+'F'*4})
        result=DailyTests.daily(slots)
        self.assertEqual(result['day_plan']['rooms'],['201','202','203','214','215'])
        for session,room in zip(result['sessions'].values(),['105','106','107']):
            self.assertEqual([r['room'] for r in session['recommendations']],[room,'201','202','203','214'])

    def test_planned_start_and_immediate_wait_have_different_coverage(self):
        rooms={'201':[], '105':[10]}
        planned=self.limited(rooms,'18:10:00',session='evening')['candidates']
        self.assertEqual(planned[0]['room'],'105')
        self.assertFalse(planned[0]['available_now'])
        self.assertEqual(planned[0]['usable_from'],'18:15')
        self.assertEqual(self.limited(rooms,'18:10:00')['candidates'][0]['room'],'201')
        self.assertEqual(self.limited(rooms,'18:15:00')['candidates'][0]['room'],'105')

    def test_pending_and_just_released_boundaries(self):
        for clock,grade,pending,released in [
            ('16:24:59','D',False,False),('16:25:00','C',True,False),
            ('16:34:59','C',True,False),('16:35:00','A',False,True),
            ('16:45:00','A',False,True),('16:45:01','A',False,False),
            ('17:20:00','A',False,False)]:
            row,=self.limited({'106':[8]},clock)['candidates']
            self.assertEqual((row['grade'],row['release_pending'],row['just_released']),
                             (grade,pending,released),clock)
            if pending:
                self.assertFalse(row['available_now'])
                self.assertEqual(row['usable_from'],'16:35')
        row,=self.limited({'106':[8,10]})['candidates']
        self.assertEqual(row['grade'],'D')  # Another class prevents complete coverage.

    def test_same_grade_complete_small_before_just_released_regular(self):
        rows=self.limited({'201':[8],'106':[1],'202':[2]},'16:36:00')['candidates']
        self.assertEqual([r['room'] for r in rows],['106','201','202'])
        self.assertTrue(all(r['grade']=='A' for r in rows))
        rows=self.limited({'105':[11],'106':[13]},'14:10:00')['candidates']
        self.assertEqual([(r['room'],r['grade'],r['usable_until']) for r in rows],
                         [('106','B','20:35'),('105','B','18:15')])

    def test_pending_release_crosses_noon_and_evening(self):
        for period,clock,label in [(5,'12:10','下午'),(10,'18:10','晚上')]:
            report=self.limited({'106':[period],'105':[]},clock+':00')
            self.assertEqual(report['session'],label)
            self.assertEqual([r['grade'] for r in report['candidates']],['S','C'])
            self.assertTrue(report['candidates'][1]['release_pending'])

    def test_no_bridge_across_a_busy_period_and_no_unrequested_late_start(self):
        for period in range(7,15):
            row,=self.limited({'105':[period]},'14:05:00')['candidates']
            self.assertEqual(row['end_period'],period-1)
            self.assertEqual(row['usable_until'],plan.RULES['periods'][period-2][1])
        self.assertEqual(self.limited({'105':list(range(6,11))},'12:44:00')['code'],'CAMPUS_NO_CANDIDATES')
        row,=self.limited({'105':[11]},'19:01:00')['candidates']
        self.assertEqual(row['grade'],'D')
        self.assertFalse(row['complete_remaining'])

    def test_future_session_is_not_available_now(self):
        rows=self.limited({'105':[],'106':[10],'107':[12]},'12:44:00',session='evening')['candidates']
        self.assertEqual([r['grade'] for r in rows],['S','A','D'])
        self.assertFalse(any(r['available_now'] for r in rows))
        self.assertEqual(rows[0]['usable_from'],'18:15')
        data=snapshot()
        data['date']='2026-10-30'
        report=recommend(data,dict(date=data['date'],session='afternoon'),'2026-10-29T16:00:00+08:00')
        self.assertTrue(report['planned'])
        self.assertTrue(all(r['grade']=='S' and not r['available_now'] for r in report['candidates']))

    def test_many_evening_options_use_unique_real_rooms_and_exclude_current_and_blacklist(self):
        report=recommend(snapshot(),dict(session='evening',limit=12,exclude_room='105'),'2026-10-29T16:00:00+08:00')
        self.assertTrue(report['ok']);self.assertEqual(len(report['candidates']),12)
        ids=[r['room'] for r in report['candidates']]
        self.assertEqual(len(ids),len(set(ids)));self.assertNotIn('105',ids);self.assertNotIn('204',ids)
        self.assertFalse(report['candidates'][0]['available_now'])
        self.assertIn('稍后可用',report['message']);self.assertIn('09:00',report['message'])

    def test_afternoon_entry_is_previous_lesson_end_not_1400(self):
        data=snapshot();set_busy(data,'106',5)
        data['rooms']=[r for r in data['rooms'] if r['room']=='106']
        for clock,available,opening in [('11:00:00',False,'12:15'),('12:15:00',True,'12:15'),('13:00:00',True,'13:00'),('14:20:00',True,'14:20')]:
            report=recommend(data,dict(session='afternoon',limit=12),'2026-10-29T'+clock+'+08:00')
            row=next(r for r in report['candidates'] if r['room']=='106')
            self.assertEqual(row['available_now'],available)
            self.assertEqual(row['usable_from'],opening)
        # Another occupied lesson still prevents early entry.
        data=snapshot();set_busy(data,'106',6)
        data['rooms']=[r for r in data['rooms'] if r['room']=='106']
        row=next(r for r in recommend(data,dict(session='afternoon',limit=12),'2026-10-29T13:00:00+08:00')['candidates'] if r['room']=='106')
        self.assertFalse(row['available_now']);self.assertEqual(row['usable_from'],'14:45')

    def test_change_now_uses_beijing_clock_and_clips_elapsed_periods(self):
        data=snapshot();set_busy(data,'105',13)
        report=recommend(data,dict(session='now'),'2026-10-29T13:01:00Z')
        self.assertEqual(report['session'],'晚上')
        self.assertTrue(report['candidates'][0]['available_now'])
        self.assertEqual(report['candidates'][0]['usable_from'],'21:01')
        self.assertEqual(report['candidates'][0]['start_period'],13)
        self.assertNotEqual(report['candidates'][0]['room'],'105')
        self.assertNotIn('19:00—',report['message'])

    def test_past_session_day_finished_cache_missing_or_expired_do_not_make_up_options(self):
        for data,args,now,code in [
            (None,{},'2026-10-29T16:00:00+08:00','CAMPUS_CACHE_EMPTY'),
            (snapshot(),dict(session='morning'),'2026-10-29T16:00:00+08:00','CAMPUS_SESSION_FINISHED'),
            (snapshot(),{},'2026-10-29T22:16:00+08:00','CAMPUS_DAY_FINISHED'),
            (snapshot(),dict(date='2026-10-29'),'2026-10-30T16:00:00+08:00','CAMPUS_DATE_PASSED'),
            ({**snapshot(),'fetched_at':'2026-10-28T08:00:00+08:00'},{},'2026-10-29T16:00:00+08:00','CAMPUS_CACHE_EXPIRED'),
        ]:
            with self.subTest(code=code):
                report=recommend(data,args,now);self.assertEqual(report['code'],code);self.assertEqual(report['candidates'],[])

    def test_tool_rejects_user_clock_and_unbounded_amount_and_worker_never_collects(self):
        tool=build_recommendation_tool(snapshot(),'2026-10-29T16:00:00+08:00')
        for args in [dict(limit=13),dict(now='2000-01-01'),dict(exclude_room='../105')]:
            with self.assertRaises(Exception):tool.invoke(args)
        result=campus_worker.process(dict(type='campus',mode='recommend',args=dict(session='evening'),snapshot=snapshot(),now='2026-10-29T16:00:00+08:00'),collector=lambda *_:self.fail('no crawling'))
        self.assertTrue(result['recommendation']['ok']);self.assertNotIn('credentials',result)

    def test_empty_or_excluded_only_snapshots_return_explicit_no_candidates(self):
        for records in [[],[r for r in snapshot()['rooms'] if r['room']=='204']]:
            report=recommend({**snapshot(),'rooms':records},{},'2026-10-29T16:00:00+08:00')
            self.assertEqual(report['code'],'CAMPUS_NO_CANDIDATES');self.assertEqual(report['candidates'],[])


class ModelAdviceTests(unittest.TestCase):
    def report(self):return recommend(snapshot(),dict(session='evening'),'2026-10-29T16:00:00+08:00')

    def advice(self,answer,access='white'):
        model=ScriptedModel(responses=[AIMessage(content=answer)])
        runner=agent_worker.build_runner(model_factory=lambda _c:model,rpc_callback=lambda *_:self.fail('no tools during explanation'))
        request=packet(text='推荐一下晚上的教室，多推荐几个',context={'scope':'group','access':access})
        request.update(type='campus_advice',report=self.report())
        return runner.run(request),model

    def test_explainer_has_no_tools_and_fixed_candidates_and_timestamps_are_always_shown(self):
        result,model=self.advice('可以先选105，小教室更适合安静自习，到了开放时间再进去。')
        self.assertEqual(result['source'],'campus-recommendation');self.assertTrue(result['model_explained'])
        self.assertEqual(model.bound,[]);self.assertEqual(len(model.seen),1)
        self.assertIn('16:00',result['text']);self.assertIn('09:00',result['text'])
        for item in self.report()['candidates']:self.assertIn(item['room'],result['text'])

    def test_fabricated_room_or_time_falls_back_to_verified_facts(self):
        result,_=self.advice('去999，18:00已经可用。')
        self.assertFalse(result['model_explained']);self.assertNotIn('999',result['text']);self.assertNotIn('18:00',result['text'])
        self.assertEqual(verified_explanation(self.report(),'我已占座105。'),'')

    def test_gray_cannot_request_explanation_or_bind_cached_tool(self):
        result,model=self.advice('去105。',access='gray')
        self.assertEqual(result['kind'],'error');self.assertEqual(model.seen,[])
        model=ScriptedModel(responses=[call('buaa_classroom_recommend',dict(session='evening'))])
        runner=agent_worker.build_runner(model_factory=lambda _c:model,rpc_callback=lambda *_:self.fail('gray denied'))
        runner.run(packet(text='推荐晚上的教室',context={'scope':'group','access':'gray','currentSpeaker':'member-abcd','groupContext':[]}))
        self.assertNotIn('buaa_classroom_recommend',model.bound[0])


if __name__=='__main__':unittest.main()
