import json
import unittest
from datetime import datetime

from weather_alerts import TZ, parse_feed


class CityOutlookTest(unittest.TestCase):
    def parse(self, body, *, code='320118', city='320100', hazard='暴雪', color='蓝色',
              stamp='20261215090000', action='发布'):
        issue = datetime.strptime(stamp, '%Y%m%d%H%M%S').replace(tzinfo=TZ)
        head = '气象台' + action + hazard + color + '预警信号'
        row = dict(id=code + '41600000_' + stamp, title=head, headline=head, description=head + '：' + body,
                   type='p0006004', effective=issue.strftime('%Y/%m/%d %H:%M'))
        return parse_feed({'data': [row], 'code': 0}, [city], now=issue)['alerts'][0]['matches'][0]

    def test_regional_precipitation_uses_main_forecast_and_overlapping_dates(self):
        local = self.parse('预计今天夜里到明天上午，我区多个街镇有12小时雪量4毫米以上的降雪。')
        city = self.parse('今天白天到夜里，我市中南部将出现12小时5毫米以上的大雪，其中局部可达10毫米。', code='320100')
        parent = self.parse('今天到明天白天，南京南部、常州将出现雪量５毫米的大雪；其中部分地区有雪量10毫米的暴雪。', code='320000')
        self.assertIn('高淳', local['districtName'])
        a, b, c = (r['cityOutlook'] for r in (local, city, parent))
        self.assertEqual([a['hours'], b['hours'], c['hours']], [12, 12, None])
        self.assertEqual([a['strength'], b['strength'], c['strength']], [4, 5, 5])
        self.assertLess(a['start'], b['end'])
        self.assertLess(a['start'], c['end'])
        self.assertNotIn('街镇', json.dumps(a, ensure_ascii=False))
        self.assertEqual(datetime.fromtimestamp(a['limit'], TZ).hour, 12)

    def test_upgrade_uses_original_announcement_time(self):
        row = dict(id='32011841600000_20261215092309', type='p0006003', effective='2026/12/15 09:23',
                   title='高淳区暴雪黄色预警', headline='高淳区气象台发布暴雪黄色预警',
                   description='高淳区气象台2026年12月15日09时20分将暴雪蓝色预警信号升级为暴雪黄色预警信号。')
        a = parse_feed({'data':[row], 'code':0}, ['320100'], now=datetime(2026,12,15,10,tzinfo=TZ))
        self.assertEqual(a['alerts'][0]['publishedAt'], '2026-12-15T09:20:00+08:00')

    def test_end_and_year_rollover(self):
        a = self.parse('预计今晚至明晨，12小时降雪量可达6毫米。', stamp='20261231211500')['cityOutlook']
        self.assertEqual(datetime.fromtimestamp(a['end'], TZ).date().isoformat(), '2027-01-01')
        b = self.parse('未来2小时雪量5毫米。')['cityOutlook']
        self.assertEqual(b['limit'], b['start'] + 7200)

    def test_cold_wave_calendar_ranges_and_units(self):
        for dates in ('24日至26日', '24-26日', '12月24日到26日', '24～26日'):
            with self.subTest(dates=dates):
                body = f'预计{dates}我区竹镇、龙袍48小时最低气温将下降8℃到9℃，水面7到8级大风。'
                a = self.parse(body, hazard='寒潮', stamp='20261224101800')['cityOutlook']
                self.assertEqual((a['hours'], a['strength'], a['wind']), (48, 9, 8))
                self.assertEqual(datetime.fromtimestamp(a['end'], TZ), datetime(2026,12,27,tzinfo=TZ))
                self.assertEqual(a['limit'] - a['start'], 6 * 3600)
        s = self.parse('预计12月31日至1月2日，全市气温下降10度。', hazard='寒潮',
                       stamp='20261231211500')['cityOutlook']
        self.assertEqual(datetime.fromtimestamp(s['end'], TZ), datetime(2027,1,3,tzinfo=TZ))
        body = '预计31日至2日我区降温幅度8～9℃。'
        a = self.parse(body, hazard='寒潮', stamp='20270101091500')['cityOutlook']
        self.assertEqual(a['end'], s['end'])
        self.assertNotIn('cityOutlook', self.parse('预计32日至35日气温下降10度。', hazard='寒潮'))

    def test_snow_range_and_partial_comparison_are_separate_from_province_or_serious_notices(self):
        a = self.parse('预计今天夜里我区12小时内累计降雪量将达到5～8毫米。')['cityOutlook']
        self.assertEqual((a['hours'], a['strength']), (12, 8))
        self.assertTrue(self.parse('今天夜里有大雪。')['cityBatch']['partial'])
        for options in ({'color':'橙色'}, {'code':'320000'}, {'city':'320118'}, {'action':'解除'}):
            self.assertNotIn('cityBatch', self.parse('今天夜里南京有大雪。', **options))

    def test_conservative_on_local_events_ambiguous_text_and_upstream_scope(self):
        text = '预计今天到明天白天，雪量6毫米。'
        for opts in [{'city':'320118'}, {'code':'320000'}, {'color':'橙色'}, {'color':'红色'},
                     {'action':'解除'}, {'hazard':'雷电'}, {'hazard':'暴雨'}, {'hazard':'龙卷'}]:
            with self.subTest(opts=opts):
                self.assertNotIn('cityOutlook', self.parse(text, **opts))
        for body in ['预计12小时雪量4毫米。', '今天到明天白天有大雪。', '未知时段。']:
            self.assertNotIn('cityOutlook', self.parse(body))
        other = self.parse('预警区域：无锡市。南京附近今天到明天白天雪量6毫米。', code='320000')
        self.assertIn('deliveryScope', other)
        self.assertNotIn('cityOutlook', other)

    def test_windows_for_each_family_are_independent_of_bulletin_validity(self):
        for minutes, kinds in [
            (30, ['雷电','强对流','雷暴大风','雷雨大风','冰雹']),
            (60, ['暴雨','大风']),
            (180, ['暴雪','道路结冰','大雾']),
            (360, ['霾','沙尘暴','高温','寒潮']),
        ]:
            for kind in kinds:
                with self.subTest(kind=kind):
                    body = f'预计未来12小时内将有{kind}，阵风8到10级，雨量50毫米，能见度低于200米，雪量6毫米，最高气温37度，降温幅度15度。'
                    s = self.parse(body,hazard=kind)['cityOutlook']
                    self.assertEqual(s['end']-s['start'],43200)
                    self.assertEqual(s['limit']-s['start'],minutes*60)

    def test_wind_and_rain_retain_secondary_risks(self):
        s = self.parse('预计未来6小时将有雷电，6小时雨量50毫米，阵风8~10级。',hazard='暴雨')['cityOutlook']
        self.assertEqual((s['wind'],s['rain'],s['hours'],s['risks']),(10,50,6,['雷电']))
        self.assertNotIn('hourly',s)
        s = self.parse('预计未来6小时将有雷电，伴随冰雹，最大小时雨量70毫米，阵风10级。',hazard='强对流')['cityOutlook']
        self.assertEqual((s['hourly'],s['risks']),(70,['冰雹','雷电']))
        self.assertNotIn('cityOutlook',self.parse('预计未来6小时有暴雨。',hazard='暴雨'))
        self.assertNotIn('cityOutlook',self.parse('预计未来6小时有大风。',hazard='大风'))
        self.assertNotIn('cityOutlook',self.parse('预计未来6小时有雷电。',hazard='雷电',color='红色'))

    def test_municipal_subscriptions_keep_original_boundaries(self):
        from weather_alerts import areas, relation
        for code, district in [('110000','110108'),('120000','120101'),('310000','310101'),('500000','500101')]:
            self.assertEqual(relation(areas()[code],code),'本地')
            self.assertIsNone(relation(areas()[code],district))

    def test_clock_windows_roll_and_preserve_signing_verbs(self):
        from weather_alert_episode import warning_wave
        now = datetime(2026,12,31,21,tzinfo=TZ)
        base = dict(hazard='大风',cancelled=False,headline='气象台再次发布大风蓝色预警',
                    description='预计23时至次日凌晨有大风。')
        def wave(body):return warning_wave(dict(base,description=body),now)
        a=wave('预计31日23时至1日02时有8级大风。')
        self.assertTrue(a['fresh'])
        self.assertEqual(a['end']-a['start'],10800)
        self.assertEqual(wave('预计23时至02时有8级大风。')['end'],a['end'])
        self.assertNotIn('end',wave('预计23时至32时有大风。'))
        self.assertTrue(wave('预计未来6小时大风影响范围明显扩大。')['important'])

    def test_ice_and_visibility_have_distinct_content(self):
        ice = self.parse('今天到明天上午有对交通有影响的道路结冰。', hazard='道路结冰')
        fog = self.parse('预计未来6小时能见度低于200米。', hazard='大雾')
        self.assertEqual(ice['cityOutlook']['kind'], '道路结冰')
        self.assertEqual(fog['cityOutlook']['strength'], -200)
        self.assertNotIn('cityOutlook', self.parse('预计未来6小时能见度差。', hazard='大雾'))
