import unittest
from unittest.mock import patch
from amap_places import candidates, search


class AmapPlacesTest(unittest.TestCase):
    def test_county_geocode_requires_matching_address_and_administrative_level(self):
        row = dict(formatted_address='山西省阳泉市盂县', level='区县', location='113.412279,38.086041')
        payload = dict(status='1', geocodes=[dict(row, level='道路'), dict(row, location=[]), row])
        with patch('amap_places.credential', return_value='test'), patch('amap_places.fetch', return_value=payload) as fetch:
            place, = search('盂县')
            fetch.assert_called_once_with('v3/geocode/geo', key='test', address='盂县', output='json')
            self.assertEqual(place['name'], row['formatted_address'])
            self.assertTrue(113.40 < place['longitude'] < 113.412279)
            fetch.side_effect = [payload, dict(status='1', pois=[])]
            self.assertEqual(search('山西省盂县镇'), [])

    def test_scenic_area_falls_back_to_the_poi_itself(self):
        district = dict(formatted_address='台湾省高雄市桃源区', level='区县', location='120.8,23.1')
        name = '桃源仙谷自然风景区'
        park = dict(name=name, type='风景名胜;风景名胜;国家级景点', id='B000A0884D',
                    pname='北京市', cityname='北京市', adname='密云区', location='116.794133,40.541541')
        pois = dict(status='1', pois=[dict(park, name=name+'售票处', id='T1'), park])
        for geocode in (dict(status='1', geocodes=[district]), TimeoutError()):
            with self.subTest(geocode=type(geocode)), patch('amap_places.credential', return_value='test'), \
                    patch('amap_places.fetch', side_effect=[geocode, pois]) as fetch:
                place, = search(name)
                self.assertEqual([c.args[0] for c in fetch.call_args_list], ['v3/geocode/geo','v5/place/text'])
                self.assertEqual(place, dict(id='amap-B000A0884D',name='北京市·密云区·'+name,
                                             longitude=116.787984,latitude=40.540209))

    def test_poi_fallback_does_not_accept_a_nearby_facility(self):
        park = '样本自然保护区'
        parking = dict(name=park+'停车场', type='交通设施服务', id='P1', location='116.8,40.5')
        missing = dict(status='1', geocodes=[])
        with patch('amap_places.credential', return_value='test'), \
                patch('amap_places.fetch', side_effect=[missing, dict(status='1',pois=[parking])]):
            self.assertEqual(search(park), [])

    def test_landform_and_settlement_keep_distinct_points(self):
        # Synthetic provider response, including a third, similarly named business.
        def row(name, kind, ident, xy):
            return dict(name=name,type=kind,id=ident,location=xy,cityname='样本市')
        payload=dict(status='1',pois=[
            row('样本岭村','地名地址信息;普通地名;村庄级地名','V1','114.84,39.72'),
            row('样本岭','购物服务;商店','S1','114.83,39.73'),
            row('样本岭','地名地址信息;自然地名;山','M1','114.85,39.74')])
        mountain,=candidates(payload,'样本岭')
        village,=candidates(payload,'样本岭村')
        self.assertEqual((mountain['id'],village['id']),('amap-M1','amap-V1'))
        self.assertGreater(mountain['latitude']-village['latitude'],0.019)
        self.assertTrue(114.84 < mountain['longitude'] < 114.85)
        self.assertEqual(candidates(payload,'另一省样本岭'),[])
        self.assertEqual(candidates(payload,'样本市样本岭'),[mountain])

    def test_auth_errors_are_not_empty_successes(self):
        with self.assertRaisesRegex(ValueError,'AMAP_UNAVAILABLE'):
            candidates({'status':'0','pois':[]},'样本岭')

    def test_completed_amap_miss_remains_retryable_if_backups_are_offline(self):
        from static_forecast import resolve_place
        for response, code in [([], 'LOCATION_NOT_FOUND'), (TimeoutError(), 'LOCATION_SOURCE_UNAVAILABLE')]:
            with self.subTest(code=code), patch('amap_places.credential',return_value='test'), \
                    patch('amap_places.search',side_effect=[response]), patch('outdoor_places.fetch',side_effect=OSError()), \
                    patch('static_forecast.get_json',side_effect=OSError()):
                with self.assertRaisesRegex(ValueError,code):
                    resolve_place('测试局部故障景区')
