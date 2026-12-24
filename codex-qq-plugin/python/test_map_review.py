import json
import sys
import tempfile
import unittest
from pathlib import Path

APP=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(APP/'ops'))
from map_review import require_map_review, require_base_map_review, check_glow_maps


class MapReviewTests(unittest.TestCase):
    def test_old_rendered_dashes_all_have_source_receipts(self):
        data=json.loads((APP/'data/weather-boundary-review.json').read_bytes())
        items=data['items'];self.assertEqual(len({i['neId'] for i in items}),40)
        rendered=[i for i in items if i['oldSymbol']=='虚线']
        self.assertEqual(len(rendered),33)
        self.assertEqual(len({n for i in rendered for n in i['oldTileIds']}),36)
        indefinite=[i for i in items if i['rawClass']=='Indeterminant frontier']
        self.assertEqual([i['oldSymbol'] for i in indefinite],['实线','实线'])
        wrong=next(i for i in items if i['neId']==1746705337)
        self.assertGreater(wrong['fractionInsideOfficialTibet'],.99)

    def test_hold_blocks_changed_assets_but_allows_identical_map_revision(self):
        require_base_map_review(APP)
        require_base_map_review(APP,APP)
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp);(root/'data').mkdir()
            (root/'data/weather-map.zip').write_bytes(b'changed')
            (root/'data/weather-boundary-review.json').write_text(json.dumps({
                'state':'approved','items':[],'additionalChecks':[],'approvedAssetHashes':{}}))
            with self.assertRaisesRegex(ValueError,'MAP_PUBLICATION_ON_HOLD'):
                require_map_review(root,APP)

    def test_light_maps_require_separate_review_even_with_same_basemap(self):
        from unittest.mock import patch
        import map_review
        for current in (None, APP):
            with self.subTest(current=current):
                if map_review.APPROVED_LIGHT_MAP is None:
                    with self.assertRaisesRegex(ValueError, 'MAP_PUBLICATION_ON_HOLD: unreviewed light-pollution'):
                        require_map_review(APP, current)
                else:
                    require_map_review(APP, current)
        original = map_review.digest
        for file in map_review.LIGHT_MAP_FILES:
            with self.subTest(file=file), patch.object(map_review, 'digest',
                    side_effect=lambda p: '0' * 64 if p == APP / file else original(p)):
                with self.assertRaisesRegex(ValueError, 'MAP_PUBLICATION_ON_HOLD: unreviewed light-pollution'):
                    require_map_review(APP, APP)

    def test_review_also_binds_the_shared_mark_and_the_video_and_radar_renderers(self):
        from unittest.mock import patch
        import map_review
        original = map_review.digest
        for file in ('python/sky_mark.py', 'python/weather_video.py', 'python/global_radar.py'):
            with self.subTest(file=file), patch.object(map_review, 'digest',
                    side_effect=lambda p: '0' * 64 if p == APP / file else original(p)):
                with self.assertRaisesRegex(ValueError, 'MAP_PUBLICATION_ON_HOLD'):
                    require_base_map_review(APP)
                if file in map_review.LIGHT_MAP_SHARED:
                    with self.assertRaisesRegex(ValueError, 'unreviewed light-pollution'):
                        map_review.check_light_maps(APP, APP)

    def test_glow_guard_includes_the_dawn_source_and_scoring_rules(self):
        from unittest.mock import patch
        import map_review
        check_glow_maps(APP, APP)
        original = map_review.digest
        for file in ('python/glow_morning.py', 'python/glow_score.py', 'src/glow-image.mjs', 'src/report-art.mjs', 'data/glow/tj-cells.json'):
            with self.subTest(file=file), patch.object(map_review, 'digest',
                    side_effect=lambda p: '0' * 64 if p == APP / file else original(p)):
                with self.assertRaisesRegex(ValueError, 'MAP_PUBLICATION_ON_HOLD'):
                    check_glow_maps(APP, APP)
