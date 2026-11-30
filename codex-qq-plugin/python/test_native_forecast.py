import struct
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from email.utils import parsedate_to_datetime
from pathlib import Path

import httpx
from PIL import Image
from native_forecast import (RangeFile, cached_frames, coordinate_axes, domain_for, forecast_run,
                             gaussian_row, libraries, projected_frames, store_frames)
from weather_video_codec import VideoFailure
from weather_video import area


class NativeForecastTests(unittest.TestCase):
    def test_calendar_midnight_selects_the_newest_run_with_both_wind_components(self):
        from datetime import datetime
        ts=lambda s: int(datetime.fromisoformat(s+'+00:00').timestamp())
        midnight=ts('2026-11-29T16:00')
        now=ts('2026-11-30T07:14')
        fields={'wind_u_component_10m','wind_v_component_10m'}
        calls=[]
        def serve(request):
            path=request.url.path
            calls.append(path)
            if path.endswith('/latest.json'):
                return httpx.Response(200,json={'reference_time':'2026-11-30T00:00:00Z'})
            if path.endswith('/1200Z/meta.json'):
                return httpx.Response(200,json={'reference_time':'2026-11-29T12:00:00Z',
                    'valid_times':['2026-11-29T16:00Z'],'variables':['wind_u_component_10m']})
            if path.endswith('/0600Z/meta.json'):
                return httpx.Response(404)
            if path.endswith('/0000Z/meta.json'):
                return httpx.Response(200,json={'reference_time':'2026-11-29T00:00:00Z',
                    'valid_times':['2026-11-29T16:00Z'],'variables':list(fields)})
            return httpx.Response(404)
        with httpx.Client(transport=httpx.MockTransport(serve)) as client:
            selected=forecast_run(client,'https://test.invalid',midnight,now,time.monotonic()+6,86400,fields)
            self.assertEqual(selected['reference_time'],'2026-11-29T00:00:00Z')
            self.assertEqual(len(calls),4)
            calls.clear()
            latest=forecast_run(client,'https://test.invalid',now+3600,now,time.monotonic()+6,86400,fields)
            self.assertEqual(latest['reference_time'],'2026-11-30T00:00:00Z')
            self.assertEqual(calls,['/latest.json'])
            with self.assertRaisesRegex(VideoFailure,'VIDEO_START_UNAVAILABLE'):
                forecast_run(client,'https://test.invalid',midnight,now,time.monotonic()+6,86400,{'other'})
            with self.assertRaisesRegex(ValueError,'run not available'):
                forecast_run(client,'https://test.invalid',now,now+86401,time.monotonic()+6,86400,fields)

    def test_gaussian_row_continuity_and_both_poles(self):
        next_point = 0
        for y in range(2560):
            start, width = gaussian_row(y)
            self.assertEqual(start,next_point)
            self.assertEqual(width,gaussian_row(2559-y)[1])
            next_point += width
        self.assertEqual(next_point,6599680)

    def test_global_grid_projection_at_dateline_and_europe_extent(self):
        np, _ = libraries()
        class Grid:
            shape = (451,900,1)
            def __getitem__(self, index):
                y,x,_ = index
                lon = -180+np.arange(x.start,x.stop)*.4
                # Periodic at the date line, with a north-south gradient.
                return ((-90+y*.4)+np.cos(np.radians(lon))*10).astype('float32')[:,None]
        view=area(-37,179.8)
        frames=projected_frames(Grid(),'cams_global',view,slice(0,1),(-100,100))
        with frames[0] as frame:
            lat,lon=coordinate_axes(view,frame.width)
            expected=lat[:,None]+np.cos(np.radians(lon))*10
            np.testing.assert_allclose(np.asarray(frame),expected,atol=.0002)
        self.assertEqual(domain_for('pm25',area(48.86,2.35)),'cams_europe')
        self.assertEqual(domain_for('pm25',area(48,44.5)),'cams_global')
        self.assertEqual(domain_for('pm25',area(39.9,116.4)),'cams_global')

    def test_gfs_projection_preserves_huapiling_position_and_orientation(self):
        np, _ = libraries()
        class Grid:
            shape = (1536,3072,1)
            def __getitem__(self, index):
                y,x,_ = index
                latitude = (y-767.5)*0.11714935
                longitude = -180+np.arange(x.start,x.stop)*360/3072
                return (latitude + longitude/10).astype('float32')[:,None]
        view = area(41.245,115.42)
        with projected_frames(Grid(),'ncep_gfs013',view,slice(0,1),(0,100))[0] as frame:
            lat,lon = coordinate_axes(view,frame.width)
            np.testing.assert_allclose(np.asarray(frame),lat[:,None]+lon[None,:]/10,atol=.00002)

    def test_cache_serves_shorter_window_and_ignores_truncated_data(self):
        with tempfile.TemporaryDirectory() as directory:
            prefix=Path(directory)/'native-test'
            frames=[Image.new('F',(4,4),float(i)) for i in range(48)]
            updated_at=1793718000
            store_frames(prefix,frames,updated_at)
            hit, cached_update=cached_frames(prefix,4,24,(0,100))
            self.assertEqual(cached_update,updated_at)
            self.assertEqual([f.getpixel((2,2)) for f in hit],list(range(24)))
            for frame in [*frames,*hit]:frame.close()
            path=prefix.with_suffix('.48.grid')
            path.write_bytes(path.read_bytes()[8:])
            self.assertIsNone(cached_frames(prefix,4,24,(0,100)))
            path.write_bytes(struct.pack('<f',1))
            self.assertIsNone(cached_frames(prefix,4,24,(0,100)))

    def test_range_reads_validate_pin_and_reuse_blocks(self):
        data=bytes(range(256))*1024
        calls=[]
        modified='Wed, 11 Nov 2026 00:00:00 GMT'
        def response(req):
            spec=req.headers['Range'].removeprefix('bytes=')
            if spec.startswith('-'):
                first,last=len(data)-int(spec[1:]),len(data)-1
            else:
                self.assertEqual(req.headers['If-Match'],'"fixed"')
                first,last=map(int,spec.split('-'))
            calls.append((first,last))
            return httpx.Response(206,content=data[first:last+1],headers={
                'ETag':'"fixed"','Content-Range':f'bytes {first}-{last}/{len(data)}',
                'Last-Modified':modified})
        with httpx.Client(transport=httpx.MockTransport(response)) as client:
            url='https://example.invalid/fixed'
            for block_size in (8192,16384,32768):
                with self.subTest(block_size=block_size):
                    calls.clear()
                    file=RangeFile(client,url,time.monotonic()+2,block_size=block_size)
                    self.assertEqual(file.updated_at,int(parsedate_to_datetime(modified).timestamp()))
                    intervals=[(200,260),(245,255),(block_size-8,block_size+7),(len(data)-22,len(data))]*4
                    with ThreadPoolExecutor(max_workers=12) as pool:
                        result=list(pool.map(lambda pair:file.cat_file(url,*pair),intervals))
                    self.assertEqual(result,[data[a:b] for a,b in intervals])
                    self.assertCountEqual(calls,[(0,block_size-1),(block_size,2*block_size-1),
                                                 (len(data)-16384,len(data)-1)])
