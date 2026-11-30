import unittest
from unittest.mock import patch

import numpy as np
from PIL import Image

from native_forecast import native_wind
from weather_video_codec import VideoFailure
from wind_animation import wind_sequence


class WindTests(unittest.TestCase):
    def test_particles_keep_position_through_turn_at_hour_boundary(self):
        grid = np.full((4,4), 4, dtype=np.float32)
        zero = np.zeros_like(grid)
        vectors = [(grid,zero), (zero,grid), (-grid,zero)]
        view = dict(top=490,size=20,world=1000)
        previous = None
        ticks = []
        for image, animation, t in wind_sequence(160,view,[0,3600,7200],vectors,6):
            with image:
                ticks.append(t)
                east = 4*(1-t/3600)
                north = 4*(1-abs(1-t/3600))
                self.assertAlmostEqual(image.getpixel((0,0)),np.hypot(east,north),places=5)
                if previous is not None:
                    old,life = previous
                    keep = (life>1) & np.all((old>20)&(old<140),axis=1)
                    self.assertGreater(keep.sum(),20)
                    shift = animation.points[keep]-old[keep]
                    scale = .68*np.cosh(np.pi*(1-2*(.49+old[keep,1]/160*.02)))
                    np.testing.assert_allclose(shift[:,0],scale*east,atol=1e-6)
                    np.testing.assert_allclose(shift[:,1],-scale*north,atol=1e-6)
                previous = animation.points.copy(),animation.life.copy()
        self.assertEqual(ticks,list(range(0,7201,600)))

    def test_opposing_winds_pass_through_calm(self):
        field = np.full((2,2),5,dtype=np.float32)
        zero = np.zeros_like(field)
        seq = wind_sequence(160,dict(top=0,size=10,world=100),[0,3600],[(field,zero),(-field,zero)],6)
        speeds = []
        for image,*_ in seq:
            with image:
                speeds.append(image.getpixel((0,0)))
        self.assertEqual(speeds[3],0)
        self.assertEqual(speeds[-1],5)

    def test_calm_layer_has_no_station_glyphs_or_fabricated_motion(self):
        zero = np.zeros((3,3),dtype=np.float32)
        for field, animation, _ in wind_sequence(160,dict(top=.49,size=.02,world=1),[0],[(zero,zero)],6):
            with field, Image.new('RGB',(160,160),'navy') as plain:
                before = plain.tobytes()
                animation.paint(plain)
                self.assertEqual(plain.tobytes(), before)

    def test_pinned_components_stop_at_last_common_hour(self):
        seen = []
        def component(layer, view, times, now, deadline, cache, *, domain, manifests):
            seen.append((domain,id(manifests)))
            if layer == 'wind_u':
                manifests[domain] = {'reference_time':'same_run'}
            self.assertEqual(manifests[domain]['reference_time'],'same_run')
            count = 3 if layer=='wind_u' else 2
            return [Image.new('F',(2,2),1) for _ in range(count)],'NOAA GFS',10
        with patch('native_forecast.native_forecast',side_effect=component):
            frames,source,_ = native_wind('wind',{},[0,3600,7200],1,100,domain='ncep_gfs013')
        self.assertEqual(len(frames),2)
        self.assertEqual(source,'NOAA GFS')
        self.assertEqual(seen[0],seen[1])
        np.testing.assert_array_equal(frames[1][1],np.ones((2,2)))

    def test_missing_component_never_generates_a_vector(self):
        east = Image.new('F',(2,2),1)
        with patch('native_forecast.native_forecast',side_effect=[([east],'IFS',10),VideoFailure('VIDEO_OUTSIDE_WINDOW')]):
            with self.assertRaisesRegex(VideoFailure,'VIDEO_OUTSIDE_WINDOW'):
                native_wind('wind',{},[0],1,100)

    def test_wind_falls_back_as_a_pair_and_keeps_the_shorter_window(self):
        from weather_video import prepare_video
        import time
        now = int(time.time())//3600*3600
        frames = [(np.zeros((2,2)),np.zeros((2,2)))]*2
        complete = (frames,'NOAA GFS · Open-Meteo',now)
        with patch('weather_video.native_wind',side_effect=[VideoFailure('VIDEO_NATIVE_UNAVAILABLE'),complete]) as read, \
                patch('weather_video.render_sequence',return_value=4) as render:
            meta = prepare_video(dict(layer='wind',name='桦皮岭',latitude=41.2,longitude=115.4,hours=48),
                                 [],now=now,fetch=lambda *_: self.fail('unexpected sampled fallback'))
        self.assertEqual(read.call_args_list[1].kwargs['domain'],'ncep_gfs013')
        self.assertEqual(render.call_args.args[3]['forecast_source'],'NOAA GFS · Open-Meteo')
        self.assertEqual(meta['source_times'],[now,now+3600])
        with patch('weather_video.native_wind',side_effect=VideoFailure('VIDEO_OUTSIDE_WINDOW')):
            with self.assertRaisesRegex(VideoFailure,'VIDEO_BOTH_OUTSIDE_WINDOW'):
                prepare_video(dict(layer='wind',name='桦皮岭',latitude=41.2,longitude=115.4),[],
                              now=now,fetch=lambda *_: self.fail('unexpected sampled fallback'))
