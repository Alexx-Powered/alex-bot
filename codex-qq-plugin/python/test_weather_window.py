"""Coverage for explicit Beijing-time windows, including solar transitions."""
from copy import deepcopy
from datetime import datetime, timedelta
import unittest

from weather_summary import weather_summary, TZ

DAY = "2026-12-25"
START = datetime.fromisoformat(DAY).replace(tzinfo=TZ)


def packet(*, hour=7, minute=25, morning=False, offset=0, code=3, cloud=0):
    now = START + timedelta(days=offset, hours=hour, minutes=minute)
    return dict(date=DAY, code=code, window=dict(
        now=int(now.timestamp()), morning=morning, latitude=39.9042, longitude=116.4074,
        hours=[dict(time=(START+timedelta(hours=i)).isoformat(), cloudCoverPct=cloud, weatherCode=0)
               for i in range(24)]))


def event(p, hour, code, cloud=100):
    p["window"]["hours"][hour].update(weatherCode=code, cloudCoverPct=cloud)


class SummaryWindowTests(unittest.TestCase):
    def test_beijing_recheck_night_clouds_do_not_choose_the_heading(self):
        for hour, minute, morning, start in [(7,25,True,7),(7,50,False,6),(17,50,False,16),(23,59,False,22)]:
            p = packet(hour=hour, minute=minute, morning=morning)
            for h, v in enumerate([91,96,14,1,4,3,8,2,1]):
                event(p,h,3 if h<2 else 0,v)
            row = weather_summary.invoke(p)
            self.assertEqual((row["label"],row["icon"],row["fromHour"]), ("晴","sunny",start))
            self.assertNotIn("note",row)

    def test_actual_cutoffs_morning_and_on_demand(self):
        for h, minute, morning, start in [(6,55,True,7),(7,59,True,7),(9,0,True,7),
                                           (0,5,False,0),(1,59,False,0),(2,0,False,1),
                                           (17,0,False,16),(17,50,False,16),(17,59,False,16),
                                           (18,0,False,17),(23,59,False,22)]:
            p = packet(hour=h, minute=minute, morning=morning, code=95)
            if start:
                event(p,start-1,95)
            result = weather_summary.invoke(p)
            self.assertEqual(result['fromHour'],start)
            self.assertEqual(result['label'],'晴')
            self.assertNotIn('note',result)
            event(p,start,95)
            value = weather_summary.invoke(p)
            self.assertIn('雷',value['label']+value.get('note',''))

    def test_future_starts_at_midnight_not_the_current_hour(self):
        p=packet(hour=23,minute=50,offset=-1)
        event(p,1,71)
        row=weather_summary.invoke(p)
        self.assertEqual((row['fromHour'],row['code'],row['note']),(0,0,'凌晨有雪'))
        with self.assertRaises(ValueError):
            weather_summary.invoke(packet(offset=1))

    def test_mean_and_breakpoints_use_only_relevant_hours(self):
        for pct,code in [(0,0),(19.9,0),(20,1),(49.99,1),(50,2),(79.9,2),(80,3),(100,3)]:
            p=packet(cloud=pct, code=0)
            self.assertEqual(weather_summary.invoke(p)['code'],code)
        p=packet(morning=True)
        event(p,12,3)
        self.assertEqual(weather_summary.invoke(p)['code'],0)
        p=packet(hour=17, minute=50)
        for i in range(16):
            event(p,i,3)
        self.assertEqual(weather_summary.invoke(p)['code'],0)
        for i in (16,17):
            event(p,i,3)
        self.assertEqual(weather_summary.invoke(p)['code'],1)  # 200 / 8, including 16:00

    def test_specific_hazards_and_day_night_wording(self):
        p=packet(morning=True)
        event(p,20,73)
        r=weather_summary.invoke(p)
        self.assertEqual((r['code'],r['note']),(0,'夜间有中雪'))
        event(p,14,95)
        r=weather_summary.invoke(p)
        self.assertEqual((r['code'],r['note']),(95,'夜间有中雪'))
        p=packet(morning=True)
        event(p,12,80)
        self.assertEqual(weather_summary.invoke(p)['note'],'12时有阵雨')
        event(p,13,80)
        self.assertEqual(weather_summary.invoke(p)['icon'],'showers')
        event(p,9,66)
        self.assertEqual(weather_summary.invoke(p)['icon'],'freezing-rain')
        event(p,10,97)
        self.assertEqual(weather_summary.invoke(p)['icon'],'severe-thunderstorm')
        p=packet(morning=True)
        for h in range(17,24):
            event(p,h,3)
        self.assertEqual(weather_summary.invoke(p)['note'],'夜间转阴')
        p['window'].update(now=int((START+timedelta(hours=20)).timestamp()),morning=False)
        self.assertEqual(weather_summary.invoke(p)['label'],'阴')

    def test_no_daylight_at_high_latitude_and_local_solar_boundaries(self):
        p=packet(morning=True,cloud=88)
        p['window']['latitude']=89.0
        self.assertEqual(weather_summary.invoke(p)['code'],3)
        p=packet(hour=17, minute=50)
        event(p,18,95)
        p['window']['longitude']=76.0
        self.assertEqual(weather_summary.invoke(p)['code'],95)

    def test_partial_input_never_resurrects_a_past_daily_code(self):
        p=packet(code=99,cloud=None)
        event(p,4,99)
        self.assertIsNone(weather_summary.invoke(p)['icon'])
        event(p,10,95,None)
        self.assertEqual(weather_summary.invoke(p)['code'],95)

    def test_reject_overflow_untrusted_clock_and_bad_dates(self):
        original=packet()
        for mutate in [lambda w:w['hours'].append(w['hours'][0]),lambda w:w['hours'].pop(),
                       lambda w:w.update(morning=1),lambda w:w.update(now=True),
                       lambda w:w.update(latitude=91),lambda w:w.update(path='x'),
                       lambda w:w['hours'][1].update(weatherCode=True),
                       lambda w:w['hours'][0].update(cloudCoverPct=101),
                       lambda w:w['hours'][0].update(time='2026-12-25T01:00:00+08:00'),
                       lambda w:w['hours'][0].update(time='2026-12-24T16:00:00+00:00')]:
            p=deepcopy(original)
            mutate(p['window'])
            with self.assertRaises(ValueError):
                weather_summary.invoke(p)
