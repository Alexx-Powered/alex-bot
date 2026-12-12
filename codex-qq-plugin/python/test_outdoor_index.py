import unittest
from outdoor_index import OutdoorHour, assess_period, outdoor_index


def sample(**changes):
    rows = [dict(time=f'2026-11-03T{hour:02}:00:00+08:00', cloud=0.0, pm25=0.0,
                 wind=1.0, gust=2.0, rain=0.0, code=0) for hour in range(6, 18)]
    for row in rows:
        row.update(changes)
    return {'date': '2026-11-03', 'hours': rows}


class OutdoorIndexTests(unittest.TestCase):
    def test_daily_220_requires_every_local_hour_strictly_above_and_lists_independent_warnings(self):
        template=sample(wind=4.0)['hours'][0]
        rows=[dict(template,time=f'2026-11-03T{h:02}:00:00+08:00',pm25=221.0) for h in range(24)]
        def score(hours,red=()):
            return outdoor_index.invoke({'date':'2026-11-03','hours':hours,'red_hazards':list(red)})
        dirty=score(rows)
        self.assertEqual(dirty['score'],0)
        self.assertEqual(dirty['dailyDanger']['reasons'],['全天PM2.5高于220 μg/m³'])
        for weaker in [rows[1:], [dict(rows[0],pm25=220.0),*rows[1:]], [dict(rows[0],pm25=None),*rows[1:]],
                       [dict(rows[0],time=rows[0]['time'].replace('11-03','11-04')),*rows[1:]]]:
            self.assertNotIn('dailyDanger',score(weaker))
        combined=score(rows,['重污染天气','空气重污染','大风','暴雨','冰雹'])
        self.assertCountEqual(combined['dailyDanger']['reasons'],['重污染天气红色预警','大风红色预警','暴雨红色预警','冰雹红色预警'])
        self.assertEqual(len(score(rows,['大风'])['dailyDanger']['reasons']),2)
        unknown_weather=score([],['道路结冰'])
        self.assertEqual(unknown_weather['recommendation']['suffix'],'应当避免外出')
        self.assertTrue(all(p['score']==0 and p['character']=='拉' for p in unknown_weather['periods']))

    def invoke(self, **changes):
        return outdoor_index.invoke(sample(**changes))

    def test_gold_and_cloud_only_floor(self):
        self.assertEqual(self.invoke()['grade'], 'gold')
        full_cloud = self.invoke(cloud=100.0)
        self.assertEqual(full_cloud['score'], 85)
        self.assertEqual(full_cloud['grade'], 'excellent')
        self.assertEqual(self.invoke(cloud=20.0)['score'], 94)

    def test_pm_boundaries(self):
        self.assertEqual(self.invoke(pm25=60.0)['score'], 95)
        self.assertEqual(self.invoke(pm25=100.0)['score'], 75)
        self.assertEqual(self.invoke(pm25=150.0)['score'], 35)

    def test_missing_pm_uses_hourly_sustained_wind_for_scoring(self):
        for wind, grade in [(3.39, 'unknown'), (3.4, 'excellent'), (10.8, 'fair'), (17.2, 'poor')]:
            with self.subTest(wind=wind):
                period = self.invoke(pm25=None, wind=wind, gust=12.0)['periods'][0]
                self.assertEqual(period['grade'], grade)
                if grade != 'unknown':
                    self.assertIsNone(period['conditions']['pm25Peak'])
        packet = sample(wind=3.4, pm25=None)
        packet['hours'][1].update(wind=3.3, pm25=100.0)
        packet['hours'][7].update(wind=3.3)
        morning, afternoon = outdoor_index.invoke(packet)['periods']
        self.assertAlmostEqual(morning['score'], 95.55555556)
        self.assertEqual(morning['conditions']['pm25Peak'], 100)
        self.assertEqual(afternoon['status'], 'unknown')

    def test_observed_clean_morning_and_forecast_rebound(self):
        data = sample(pm25=130.0)
        for row in data['hours'][:4]:
            row['observed'] = 18.0
        morning, afternoon = outdoor_index.invoke(data)['periods']
        self.assertEqual(morning['grade'], 'excellent')
        self.assertGreater(morning['score'], afternoon['score'])
        self.assertIn('09:00实测站点最高 18', morning['reason'])
        data['red_hazards'] = ['大风']
        self.assertEqual(outdoor_index.invoke(data)['score'], 0)
        for row in data['hours']:
            row.update(pm25=18.0, observed=None)
        data.pop('red_hazards')
        data['hours'][0]['observed'] = 18.0
        self.assertEqual(outdoor_index.invoke(data)['grade'], 'gold')

    def test_observed_and_hourly_forecast_blend_until_twelve_hours(self):
        base = sample(pm25=120.0)['hours'][0]
        def hour(h, forecast, observed=None):
            return OutdoorHour(**{**base, 'time':f'2026-11-03T{h:02}:00:00+08:00',
                                  'pm25':forecast, 'observed':observed})
        anchor = hour(7, 80.0, 40.0)
        # At 13:00 the observation weighs 25% against that hour's forecast of 120.
        for row, loss in [(hour(5, 120.0), 41), (hour(6, 80.0, 20.0), 50/12),
                          (anchor, 5), (hour(13, 120.0), 25), (hour(19, 120.0), 41),
                          (hour(20, 120.0), 41), (hour(6, None, 60.0), 5)]:
            h = int(row.time[11:13])
            with self.subTest(hour=h):
                period = assess_period('测试', h, h+1, [row], anchor)
                self.assertAlmostEqual(period['deductions']['pm25'], loss)
        missing_forecast = hour(7, None, 40.0)
        self.assertEqual(assess_period('测试', 13, 14, [hour(13, 120.0)], missing_forecast)['deductions']['pm25'], 25)
        self.assertEqual(assess_period('测试', 13, 14, [hour(13, None)], anchor)['status'], 'unknown')

    def test_wind_thresholds_and_gusts(self):
        for wind, gust, score in [(10.7,13.8,100),(10.8,13.8,78),(1,13.9,78),
                                  (17.1,20.7,78),(17.2,2,30),(1,20.8,30),(24.5,2,0),(1,28.5,0)]:
            with self.subTest(wind=wind,gust=gust):
                self.assertEqual(self.invoke(wind=float(wind),gust=float(gust))['score'],score)

    def test_clean_air_blue_is_fair_and_a_yellow_gust_penalizes_only_its_period(self):
        data = sample(pm25=24.0, cloud=20.0, wind=11.0, gust=14.0)
        data['hours'][-1]['gust'] = 20.8
        result = outdoor_index.invoke(data)
        morning, afternoon = result['periods']
        self.assertEqual((morning['score'], morning['character'], morning['deductions']['wind']), (70, '可', 22))
        self.assertIn('扣22分', morning['reason'])
        self.assertEqual((afternoon['score'], afternoon['character'], afternoon['deductions']['wind']), (22, '拉', 70))
        self.assertIn('扣70分', afternoon['reason'])
        self.assertEqual(result['recommendation'], {'word': '上午', 'suffix': '户外条件尚可', 'causes': ['大风']})
        self.assertEqual(self.invoke(pm25=100.0, wind=11.0)['grade'], 'poor')

    def test_three_rain_deductions_and_hard_zero(self):
        brief = sample()
        for index in (0, 6):
            brief['hours'][index].update(rain=0.2, code=51)
        self.assertEqual(outdoor_index.invoke(brief)['score'], 80)
        self.assertEqual(self.invoke(rain=0.1,code=51)['score'],65)
        self.assertEqual(self.invoke(rain=0.4,code=61)['score'],50)
        self.assertEqual(self.invoke(rain=1.0,code=61)['score'],0)
        self.assertEqual(self.invoke(code=63)['score'],0)
        self.assertEqual(self.invoke(code=67)['score'],0)
        pulse = sample()
        for index in (0,6): pulse['hours'][index]['rain']=2.6
        self.assertEqual(outdoor_index.invoke(pulse)['score'],0)

    def test_best_half_day_and_all_day_wording(self):
        data = sample()
        for row in data['hours'][:6]: row['pm25']=150.0
        result = outdoor_index.invoke(data)
        self.assertEqual(result['bestPeriod'],'下午')
        self.assertEqual(result['recommendation'],{'word':'下午','suffix':'宜户外活动'})
        self.assertEqual(self.invoke()['recommendation']['word'],'全天')
        self.assertEqual(self.invoke(rain=0.1,code=51)['recommendation']['suffix'],'户外条件尚可')
        self.assertEqual(self.invoke(pm25=150.0)['recommendation'],
                         {'word':'全天','suffix':'不宜户外活动','causes':['雾霾（PM2.5 偏高）']})

    def test_advice_score_follows_its_period_and_dominant_causes(self):
        data = sample(pm25=60.0)
        for row in data['hours'][6:]:
            row['cloud'] = 50.0
        result = outdoor_index.invoke(data)
        self.assertEqual([p['score'] for p in result['periods']], [95, 85])
        self.assertEqual(result['recommendation']['word'], '全天')
        self.assertEqual(result['score'], 90)
        for row in data['hours'][:6]:
            row['wind'] = 18.0
        result = outdoor_index.invoke(data)
        self.assertEqual((result['recommendation']['word'], result['score']), ('下午', 85))
        for row in data['hours'][6:]:
            row.update(rain=1.0, code=63)
        result = outdoor_index.invoke(data)
        self.assertEqual(result['score'], 12.5)
        self.assertEqual(result['recommendation']['causes'], ['降雨'])
        for row in data['hours'][:6]:
            row['wind'] = 25.0
        self.assertEqual(outdoor_index.invoke(data)['recommendation']['causes'], ['大风', '降雨'])
        data = sample()
        for row in data['hours'][6:]:
            row['cloud'] = 100.0
        result = outdoor_index.invoke(data)
        self.assertFalse(result['gold'])
        self.assertEqual((result['grade'], result['score']), ('excellent', 92.5))

    def test_fair_reports_the_main_losses_for_the_period_being_rated(self):
        haze = '雾霾（PM2.5 偏高）'
        for fair_hours, word in [(slice(0, 6), '上午'), (slice(6, 12), '下午')]:
            data = sample(wind=18.0)
            for row in data['hours'][fair_hours]:
                row.update(wind=1.0, pm25=100.0)
            result = outdoor_index.invoke(data)
            self.assertEqual((result['grade'], result['score']), ('fair', 75))
            self.assertEqual(result['recommendation'], {'word':word, 'suffix':'户外条件尚可', 'causes':[haze]})
        data = sample(cloud=100.0)
        for row in data['hours'][:6]:
            row['wind'] = 11.0
        for row in data['hours'][6:]:
            row['pm25'] = 72.0
        result = outdoor_index.invoke(data)
        self.assertEqual((result['grade'], result['recommendation']['word'], result['score']), ('fair','全天',68.5))
        self.assertEqual(result['recommendation']['causes'], ['云量较多'])
        self.assertTrue(result['periods'][0]['reason'].startswith('主要扣分：大风'))
        self.assertTrue(result['periods'][1]['reason'].startswith('主要扣分：云量较多'))
        self.assertEqual(result['periods'][1]['reason'].count('云量较多'), 1)
        self.assertEqual(self.invoke(pm25=80.0, cloud=100.0)['recommendation']['causes'], [haze, '云量较多'])
        self.assertEqual(self.invoke(rain=0.1, code=51)['recommendation']['causes'], ['降雨'])
        self.assertNotIn('causes', self.invoke()['recommendation'])

    def test_missing_or_unrated_weather_is_not_zero_or_good(self):
        for changes in [dict(pm25=None),dict(code=95),dict(code=66)]:
            self.assertEqual(self.invoke(**changes)['status'],'unknown')
        data=sample(); data['hours'].pop()
        self.assertEqual(outdoor_index.invoke(data)['status'],'unknown')

    def test_regular_snow_waives_all_rain_penalties_and_describes_the_forecast_evidence(self):
        for code in (71, 73, 75, 77, 85, 86):
            result = self.invoke(code=code, cloud=100, pm25=30.0)
            self.assertEqual(result['score'], self.invoke(cloud=100, pm25=30.0)['score'])
            self.assertEqual(result['snowNotice'], '有概率降雪')
            self.assertIn('有概率降雪', result['periods'][0]['reason'])
        self.assertEqual(self.invoke(code=73, rain=0.1, snowfallCm=0.07)['snowNotice'], '有降雪')
        data = sample(code=63, rain=3.0)
        night = dict(data['hours'][0], time='2026-11-03T23:00:00+08:00', code=71)
        data['hours'].append(night)
        snow = outdoor_index.invoke(data)
        self.assertTrue(snow['gold'])
        self.assertTrue(all(p['score']==100 and p['deductions']['rain']==0 and p['conditions']['rainTotal']==18
                            for p in snow['periods']))
        night['time'] = '2026-11-04T00:00:00+08:00'
        rain = outdoor_index.invoke(data)
        self.assertEqual(rain['score'], 0)
        self.assertNotIn('snowNotice', rain)

    def test_daily_snow_summary_and_missing_rain_do_not_hide_an_independent_hazard(self):
        data = dict(sample(code=3, rain=None), daily_weather_code=85)
        result = outdoor_index.invoke(data)
        self.assertEqual(result['snowNotice'], '有概率降雪')
        self.assertTrue(result['gold'])
        self.assertIsNone(result['periods'][0]['conditions']['rainTotal'])
        red = outdoor_index.invoke(dict(data, red_hazards=['暴雨']))
        self.assertEqual(red['score'], 0)
        self.assertEqual(red['snowNotice'], '有概率降雪')
        self.assertEqual(red['dailyDanger']['reasons'], ['暴雨红色预警'])
        self.assertEqual(self.invoke(code=73, pm25=201, rain=3)['score'], 0)
        self.assertEqual(self.invoke(code=73, wind=25, rain=3)['score'], 0)

    def test_blizzard_uses_snow_water_totals_and_only_rates_affected_periods_zero(self):
        def result(amount, source, **extra):
            packet = sample()
            packet['snow_source'] = source
            packet['hours'][2].update(code=75, snowfallCm=amount, **extra)
            return outdoor_index.invoke(packet)
        self.assertGreater(result(4.19, 'Open-Meteo')['score'], 0)
        snow = result(4.2, 'Open-Meteo')
        self.assertEqual([r['score'] for r in snow['periods']], [0, 100])
        self.assertIn('暴雪', snow['periods'][0]['reason'])
        self.assertNotIn('dailyDanger', snow)
        self.assertEqual(result(9, 'Visual Crossing', precipitationMm=1)['periods'][0]['score'], 100)
        self.assertEqual(result(1, 'Visual Crossing', precipitationMm=6)['periods'][0]['score'], 0)
        packet = sample()['hours'][0]
        # Each 12-hour window below 6 mm, full day exactly 10 mm.
        rows = [dict(packet, time=f'2026-11-03T{h:02}:00:00+08:00', snowfallCm=7.0 / 24) for h in range(24)]
        params = dict(date='2026-11-03', hours=rows, snow_source='Open-Meteo')
        self.assertEqual(outdoor_index.invoke(params)['score'], 0)
        rows[-1]['snowfallCm'] = None
        self.assertEqual(outdoor_index.invoke(params)['score'], 100)

    def test_first_day_isolated_and_invalid_packet_rejected(self):
        data=sample()
        data['hours'] += [dict(row,time=row['time'].replace('11-03','11-04'),pm25=150.0) for row in data['hours']]
        self.assertEqual(outdoor_index.invoke(data)['score'],100)
        for mutate in [lambda d:d['hours'].append(d['hours'][0]),
                       lambda d:d['hours'][0].update(time='2026-11-03T06:00:00Z'),
                       lambda d:d['hours'][0].update(pm25=float('nan')),
                       lambda d:d['hours'][0].update(temperature=20),
                       lambda d:d.update(command='not allowed')]:
            bad=sample(); mutate(bad)
            with self.assertRaises(Exception): outdoor_index.invoke(bad)


if __name__ == '__main__':
    unittest.main()
