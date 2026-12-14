import unittest
from unittest.mock import patch
from amap_places import candidates, search


class AmapPlacesTest(unittest.TestCase):
    def test_search_uses_original_keywords_and_provider_rank_for_every_suffix(self):
        for query in ("盂县", "示例村", "样本岭", "北航沙河校区", "示例自然保护区"):
            first = dict(name="高德第一条", type="地名地址信息", id="B1", location="116.270541,40.153540")
            exact = dict(first, name=query, id="B2", location="117,42")
            with self.subTest(query=query), patch("amap_places.fetch", return_value={
                "status": "1", "pois": [first, exact]
            }) as fetch:
                places = search(query, key="test")
                fetch.assert_called_once_with("v5/place/text", key="test", keywords=query,
                                              page_size=20, output="json")
                self.assertEqual([r["id"] for r in places], ["amap-B1"])
                self.assertEqual((places[0]["longitude"], places[0]["latitude"]), (116.26448, 40.152306))

    def test_valid_first_result_is_preserved_for_observing_request_and_cache(self):
        from datetime import date
        from fixed_commands import parse
        import static_forecast as weather
        import light_pollution
        main = dict(id="B000A87JYS", pname="北京市", cityname="北京市", adname="昌平区",
                    name="北京航空航天大学沙河校区", type="科教文化服务;学校;高等院校",
                    location="116.270541,40.153540")
        rows = [main, dict(main, id="C2", name="北航沙河校区", location="117,41")]
        with patch("amap_places.credential",return_value="test"), \
                patch("amap_places.fetch",return_value={"status":"1","pois":rows}) as fetch, \
                patch.object(weather,"_place_cache",weather.OrderedDict()), \
                patch("outdoor_places.fetch",side_effect=AssertionError("unexpected fallback")):
            for q in ("今晚北航沙河校区观星指数", "发 观星云图 北航沙河校区"):
                tool, args = parse(q, date(2026,12,14))
                self.assertEqual(tool, "stargazing_image")
                place = light_pollution.resolve(args["city"])
                self.assertEqual(place["id"], "amap-B000A87JYS")
                self.assertEqual(place["name"], "北京市·昌平区·北京航空航天大学沙河校区")
            self.assertEqual(weather.resolve_place("amap-B000A87JYS"), place)
            self.assertEqual(fetch.call_count, 1)

    def test_malformed_rows_and_duplicate_ids_do_not_shift_valid_provider_order(self):
        row = dict(id="P1", name="测试地", location="116,40")
        rows = [None, dict(row,location="NaN,40"), dict(row,name="<script>"),
                dict(row,id="../file"),dict(row,location="170,80"),row,
                dict(row,location="117,41"), dict(row,id="P2",name="测试地二")]
        places = candidates(dict(status="1",pois=rows),"另一个关键词")
        self.assertEqual([r["id"] for r in places],["amap-P1","amap-P2"])
        self.assertLess(places[0]["longitude"],116)
        self.assertEqual(candidates(dict(status="1",pois=[]),"空"), [])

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
