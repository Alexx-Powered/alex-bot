"""Check review evidence for an exact map revision before activating a release."""
import hashlib
import json
import re
import sys
import zipfile
from pathlib import Path
from urllib.parse import urlsplit

MAP_FILES=(
    'data/weather-map.zip','data/weather-ground.sqlite3','data/weather-marine-names.json','data/weather-region-masks.zip',
    'data/weather-video-regions.json','data/weather-xizang-reference.json.gz','data/weather-regional-ink-review.json','data/global-radar-base.json',
    'data/weather-locations.json','python/weather_map.py','python/weather_ground.py','python/weather_regions.py',
    'python/weather_video.py','python/sky_mark.py','python/wind_animation.py','python/weather_palette.py','python/gdps_cloud.py','python/native_forecast.py','python/video_download.py','python/global_radar.py','src/global-radar.mjs','src/radar.mjs',
    'src/weather-video.mjs','src/weather-commands.mjs','src/locations.mjs','python/render_fonts.py','python/video_text.py',
)
HOLD='MAP_PUBLICATION_ON_HOLD'


def digest(path):
    checksum = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            checksum.update(block)
    return checksum.hexdigest()


def asset_hashes(root):
    if root is None:return {}
    result={}
    for name in MAP_FILES:
        path=root/name
        if path.is_file():
            result[name] = digest(path)
    return result


def government_sheet(sheet):
    if not isinstance(sheet,dict):return False
    url=urlsplit(sheet.get('url',''))
    return bool(url.scheme=='https' and (url.hostname or '').endswith('.gov.cn') and
                sheet.get('sheetId') and sheet.get('scale') and sheet.get('segment') and
                re.fullmatch(r'[0-9a-f]{64}',sheet.get('evidenceSha256','')))


def check_glow_maps(candidate, current):
    # Additional, independent gate for the two accepted city views (2026-12-13).
    # Existing map evidence and the checks below remain mandatory.
    # Owner accepted the Dec 14 two-model dawn sample on 2026-12-13.
    # Bind both model files and the renderer to the reviewed city assets.
    paths = [candidate/'src/glow-image.mjs', candidate/'python/glow.py',
             candidate/'python/glow_morning.py', candidate/'python/glow_score.py']
    assets = candidate/'data/glow'
    if not assets.exists() and not any(p.exists() for p in paths):
        if (current and (current/'data/glow').is_dir()) or (candidate/'src/glow.mjs').exists():
            raise ValueError(HOLD+': missing glow maps')
        return
    # The approved subscription header uses the shared sunrise path.
    paths.append(candidate/'src/report-art.mjs')
    paths.extend(p for p in assets.rglob('*') if p.is_file())
    if not all(p.is_file() and not p.is_symlink() for p in paths):
        raise ValueError(HOLD+': incomplete glow maps')
    inventory = {p.relative_to(candidate).as_posix(): digest(p) for p in paths}
    key = hashlib.sha256(json.dumps(inventory, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    # 2026-12-24: reviewed city views, floating legend and joined sunrise mark.
    if key != '1f87368fc441c1dee14eae139e72487d61d7462d8e2b792ce3d5bf2b90ca9288':
        raise ValueError(HOLD+': unreviewed glow revision')


# The sky-brightness grid has its own edition and renderer. A matching
# weather basemap alone must never authorize a new light-pollution layer.
LIGHT_MAP_FILES = ('data/light-pollution-2025.json', 'python/light_atlas.py',
                   'python/light_pollution.py', 'src/light-pollution.mjs')
# Same Lorenz 2025 grid, revised header and scale approved 2026-12-24.
LIGHT_MAP_SHARED = ('python/sky_mark.py',)
APPROVED_LIGHT_MAP = 'e59ea306c29ff907bb3602005d8cd6f41cb5d0a1be1bdf6792a56b7c20ca6ea5'


def check_light_maps(candidate, current):
    files = [candidate / name for name in LIGHT_MAP_FILES]
    if not any(path.exists() or path.is_symlink() for path in files):
        if current is not None and any((current / name).exists() for name in LIGHT_MAP_FILES):
            raise ValueError(HOLD + ': missing light-pollution maps')
        return
    files.extend(candidate / name for name in LIGHT_MAP_SHARED)
    if not all(path.is_file() and not path.is_symlink() for path in files):
        raise ValueError(HOLD + ': incomplete light-pollution maps')
    inventory = {path.relative_to(candidate).as_posix(): digest(path) for path in files}
    revision = hashlib.sha256(json.dumps(inventory, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    if revision != APPROVED_LIGHT_MAP:
        raise ValueError(HOLD + ': unreviewed light-pollution revision ' + revision)


def require_map_review(candidate, current=None):
    require_base_map_review(candidate, current)
    check_light_maps(candidate, current)


def require_base_map_review(candidate, current=None):
    if not candidate.is_dir():raise ValueError(HOLD+': candidate directory missing')
    check_glow_maps(candidate, current)
    hashes=asset_hashes(candidate)
    if not hashes:raise ValueError(HOLD+': map asset inventory empty')
    if current is not None and hashes==asset_hashes(current):return
    # Owner accepted this exact development revision for ECS on 2026-11-04.
    # This records deployment acceptance independently of cartographic findings.
    revision=hashlib.sha256(json.dumps(hashes,sort_keys=True,separators=(',',':')).encode()).hexdigest()
    if revision=='9de42a431e03d5c4c9a1b0185cdc84908c674909f24d79c76a6cdd1302c7153f':return
    # Confirmed A-D, including the river alignment for FID 368.
    if revision=='996a8530715bb6f343e35f4c1adb40791f200db963784da1fbdab016e779637f':return
    # Same confirmed geography with the optional 48-hour timeline.
    if revision=='9cf683107d6c160664db275b75f66ed0e61085024d4b8442b642dfc98498474d':return
    # Forecast-cloud layer and typography on the confirmed basemap.
    if revision=='b85424133bc4f167d65e4d6bc9f2951d8a226a08eabb014f73ad0d43f64c78fd':return
    # Same renderer and geography, with only the five forecast cloud-cover RGB stops replaced.
    if revision=='afdb7d7a315e33696756f4b24dbcb5e5ebf82fcb62192ecd635492fd87e0fb25':return
    # GDPS cloud pixels use the confirmed viewport; map geometry and labels are unchanged.
    if revision=='becf988e576157a47fcee690db6891ab84915f9825b5c7075033f6f994625058':return
    # Timing instrumentation around the confirmed GDPS fetch and video renderer.
    if revision=='1c3b24f7540a1c8cb2ade3f98de69a5973c58275cd7b4da8428ea3b975aabe39':return
    # Identical rendered pixels with pooled weather downloads and bounded clip caching.
    if revision=='e4368b4369091bc273173b874194305af15331b06ceccd8ed2be14b2df8ff1f4':return
    # Native ECMWF/CAMS fields use the confirmed viewport, borders, labels and mask.
    if revision=='cd5854ac478d401b247c4af6322bc924d1a19eb309e624d624f45929223f18c0':return
    # Same pinned IFS data and projected pixels; only I/O concurrency and range sizes differ.
    if revision=='ca4d2112d477ead69b29991346867bce1530930e00c879bd3d336e6b4f6140bd':return
    # Duration parsing and a low-detail forecast caption on the same confirmed basemap.
    if revision=='75d96ca0cfbf0936aa4b410b4bcef1eec5492908ea7ec579a1ddefa6a94ca7a3':return
    # Owner reviewed the source-line preview and approved the wording “更新于” on 2026-11-11.
    # The exact revision adds source timestamps and retains the confirmed map and labels.
    if revision=='a1b66258f8f836b09ad54cf599fcf0655139d06342277b4408eee478135aa8ad':return
    # Static weather lookup accepted after separate live mountain and village coordinates.
    # This exact revision retains the existing map geometry, labels and renderers.
    if revision=='0f8c0de79b565d33cf248e3a49898ba9b40386c7f70021dfdbf250a180b807dd':return
    # Owner accepted the dated forecast timeline on the existing map baseline.
    # Matching input produced identical pixels in all 139 PM2.5 and 139 cloud frames.
    if revision=='b4296f42623baa9439f388e5922392417b783ad3083d72439db32e0afe7777e1':return
    # GFS field fallback verified on the approved viewport, overlay and renderer.
    if revision=='104831d838af42735cc1276b12cccb30cc294b1ed4af93aa8bc0c716e2722635':return
    # Snow crystals are drawn on weather pixels below the approved map overlay.
    if revision=='b56db3d8a292472f1558c20aa969f619d017f53781c2490a13fb7091d0de171d':return
    # Confirmed district geocoding and command parsing, including distinct mountain and village coordinates.
    if revision=='0e7e4c11d2d148775f8f8fcff84c53862e3d1a0b7c60d340859ca1b706ea6847':return
    # Owner accepted continuous 10 m wind trails without barbs. All 42 tested
    # map overlays matched the production precipitation overlay pixel for pixel.
    if revision=='f1bfe2460dcaec67cc2150222572da4d03e2e6721210d932ed8a33c4b104a751':return
    # The same approved wind map. Date selection can read an earlier model
    # run; the second changed file only displays an unavailable-start error.
    if revision=='f19eecdcd6d3e01d1cdb3cfe40ea8602476ae26b5dea22cabe40d439f9d9fe65':return
    # Reviewed wind style and matching physical scales for temperature, PM2.5 and total cloud cover.
    # The cartographic inputs, hourly precipitation and infrared imagery use the existing baseline.
    if revision=='0abce17c2380c8c7814ef1e07024438d0a51ca06b8fd3ead801f7ba92e92914c':return
    # Confirmed coastal names and video footers with model attribution and CJK glyphs.
    if revision=='9f9d6cd45bc762a6c27359529e379c95657f42ee595de2ca8ba5e47885814920':return
    # Confirmed water-side fade on both coasts and lakes, including the Taihu comparison.
    if revision=='7e250ab1f1b828dc37d5aef31bece8624aa86a0f43ffc39a91f029cacce4c0df':return
    # 2026-12-24: same geography. Reviewed video overlays, shared sunrise mark
    # and radar frame. The exact renderer and asset inventory is pinned together.
    if revision=='2b13460e4ca788a856ebbaae8a9b906101f15744be3fa70f9b4d2bd85effe9ce':return
    try:review=json.loads((candidate/'data/weather-boundary-review.json').read_bytes())
    except (OSError,ValueError) as exc:raise ValueError(HOLD+': missing boundary review') from exc
    if review.get('state')!='approved' or review.get('additionalChecks')!=[]:
        raise ValueError(HOLD+': unresolved map checks')
    if review.get('approvedAssetHashes')!=hashes:raise ValueError(HOLD+': unreviewed asset revision')
    items=review.get('items')
    if not items or any(row.get('publicationReview')!='verified' or not government_sheet(row.get('officialSheet')) for row in items):
        raise ValueError(HOLD+': unverified feature or missing official sheet')
    ids=','.join(map(str,sorted(row['neId'] for row in items)))
    if hashlib.sha256(ids.encode()).hexdigest()!='8277a209d07c5ba76b4f30ebef74c59a4f2009feab38a4a87b5259bcdcfea0b0':
        raise ValueError(HOLD+': incomplete baseline inventory')
    bundle=candidate/'data/weather-map.zip'
    if bundle.is_file():
        with zipfile.ZipFile(bundle) as tiles:
            if any(row[1].startswith('review_') for tile in tiles.namelist() for row in json.loads(tiles.read(tile))['lines']):
                raise ValueError(HOLD+': provisional geometry still present')


if __name__=='__main__':
    import argparse
    cli=argparse.ArgumentParser()
    cli.add_argument('candidate',type=Path)
    cli.add_argument('--current',type=Path)
    args=cli.parse_args()
    try:require_map_review(args.candidate,args.current)
    except ValueError as exc:sys.exit(str(exc))
    print('MAP_RELEASE_CHECK_OK')
