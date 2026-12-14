"""Resolve named mainland POIs and normalize their GCJ-02 coordinates for weather."""
import json
import math
import os
import re
import unicodedata
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener


def forecast_coords(lon, lat):
    # Invert the mainland GCJ displacement at the POI; return WGS84 lon, lat.
    if not (72 <= lon <= 138 and 0.8 <= lat <= 56):
        raise ValueError('UNSUPPORTED_COORDINATE')
    xlon, ylat = lon, lat
    for _ in range(3):
        x, y = xlon - 105, ylat - 35
        wave = lambda a: math.sin(math.pi * a)
        common = (20 * wave(6*x) + 20 * wave(2*x)) * 2/3
        dy = (-100+2*x+3*y+.2*y*y+.1*x*y+.2*math.sqrt(abs(x)) + common
              + (20*wave(y)+40*wave(y/3)+160*wave(y/12)+320*wave(y/30))*2/3)
        dx = (300+x+2*y+.1*x*x+.1*x*y+.1*math.sqrt(abs(x)) + common
              + (20*wave(x)+40*wave(x/3)+150*wave(x/12)+300*wave(x/30))*2/3)
        rad = math.radians(ylat)
        eccentricity = 0.006693421622965943
        m = 1 - eccentricity*math.sin(rad)**2
        ylat = lat - math.degrees(dy*m**1.5/(6378245*(1-eccentricity)))
        xlon = lon - math.degrees(dx*math.sqrt(m)/(6378245*math.cos(rad)))
    return round(xlon, 6), round(ylat, 6)


PLACE_TEXT = re.compile(r"[\w ·（）(),，.'’\-]+")
CATEGORY_TEXT = re.compile(r"[\w ();/|·\-]+")
POI_ID = re.compile(r"[A-Za-z0-9]{1,40}")


def label(raw, limit, pattern=PLACE_TEXT):
    if not isinstance(raw, str) or not 1 <= len(raw) <= limit:
        return ""
    value = unicodedata.normalize("NFKC", raw)
    return value.strip() if len(value) <= limit and pattern.fullmatch(value) else ""


def normalize_poi(row):
    if not isinstance(row, dict):
        return None
    name = label(row.get("name"), 80)
    category = label(row.get("type"), 80, CATEGORY_TEXT)
    ident = row.get("id")
    if not name or not isinstance(ident, str) or not POI_ID.fullmatch(ident):
        return None
    coords = row.get("location")
    if not isinstance(coords, str) or len(coords) > 48:
        return None
    try:
        lon, lat = map(float, coords.split(","))
        lon, lat = forecast_coords(lon, lat)
    except ValueError:
        return None

    province, city, district = (label(row.get(k), 40) for k in ("pname", "cityname", "adname"))
    parts = list(dict.fromkeys(p for p in (province, city, district, name) if p))
    display = "·".join(parts)
    if len(display) > 100:
        display = name
    place_id = "amap-" + ident
    info = dict(id=place_id, name=name, category=category, province=province, city=city,
                district=district)
    parent = row.get("parent")
    if isinstance(parent, str) and POI_ID.fullmatch(parent):
        info["parent_id"] = "amap-" + parent
    return info, dict(id=place_id, name=display, latitude=lat, longitude=lon)


def ordered_pois(payload):
    """Validate provider fields once. Neither name similarity nor type changes rank."""
    if (not isinstance(payload, dict) or payload.get('status') != '1'
            or not isinstance(payload.get('pois'), list) or len(payload['pois']) > 20):
        raise ValueError('AMAP_UNAVAILABLE')
    seen = set()
    for row in payload['pois']:
        pair = normalize_poi(row)
        if pair is None:
            continue
        info, place = pair
        if place['id'] in seen:
            continue
        seen.add(place['id'])
        yield info, place, row


def candidates(payload, query=None):
    return [place for _, place, _ in ordered_pois(payload)][:8]


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):
        raise ValueError('AMAP_REDIRECT')


def credential(name):
    value = os.environ.get(name)
    if value:
        return value.strip()
    filename = os.environ.get(name+'_FILE')
    if filename:
        value = Path(filename).read_text(encoding='utf-8-sig').strip()
        if not value:
            raise ValueError('AMAP_EMPTY_CREDENTIAL')
    return value


def fetch(endpoint, **params):
    request = Request('https://restapi.amap.com/'+endpoint+'?'+urlencode(params))
    with build_opener(NoRedirect()).open(request,timeout=5) as response:
        raw=response.read(524289)
    if len(raw)>524288:
        raise ValueError('AMAP_RESPONSE_TOO_LARGE')
    return json.loads(raw)


def search_pois(query, key):
    return fetch('v5/place/text', key=key, keywords=query, page_size=20, output='json')


def search(query, *, key=None):
    if key is None:
        key = credential('AMAP_WEB_KEY')
    if not key:
        return []
    # Both automatic resolvers receive a single point. The interactive tool can
    # still enumerate ordered_pois() when the user needs to choose a location.
    return candidates(search_pois(query, key))[:1]
