"""Hourly maximum of valid PM2.5 readings within a resolved administrative area."""
import csv
import io
import json
import re
from collections import defaultdict
from datetime import timedelta
from functools import lru_cache
from pathlib import Path
from urllib.request import urlopen

DATA = Path(__file__).resolve().parents[1] / "data"
HOUR = timedelta(hours=1)
LIMIT = 5 * 1024 * 1024


@lru_cache(maxsize=1)
def station_index():
    # Never guess an area from a POI's name or a substring of its address.
    areas = defaultdict(set)
    for province, city, district, codes in json.loads((DATA / "pm25-stations.json").read_bytes())["areas"]:
        prefix = province if province == city else province + city
        for key in (province, prefix, prefix + district):
            areas[key].update(codes)
    result = {"beijing": areas["北京市"], "tianjin": areas["天津市"], "guangzhou": areas["广东省广州市"]}
    for place in json.loads((DATA / "weather-locations.json").read_bytes())["places"]:
        if place.get("countryCode") != "CN":
            continue
        province, city = place["admin1"], place["admin2"]
        prefix = province if province == city else province + city
        name = place["sourceName"]
        if place["name"].replace("·", "") == prefix or city == name + "市":
            codes = areas.get(prefix)
        elif province == "河北省" and name in ("辛集", "定州"):
            codes = areas.get(province + name + "市")
        else:
            matches = [areas[prefix + name + suffix] for suffix in ("", "区", "县", "市", "旗")
                       if prefix + name + suffix in areas]
            codes = matches[0] if len(matches) == 1 else None
        if codes:
            result[place["id"]] = codes
    return result, areas


def station_ids(place):
    index, areas = station_index()
    ident = place.get("id") or ""
    if ident.startswith("amap-geo"):
        return areas.get(place.get("name"), ())
    return index.get(ident, ())


def hourly_maxima(raw, codes, start, now):
    if len(raw) > LIMIT or start.date() != now.date():
        return {}
    rows = csv.reader(io.StringIO(raw.decode("utf-8-sig")))
    header = next(rows, [])
    if header[:3] != ["date", "hour", "type"]:
        return {}
    columns = [i for i, code in enumerate(header) if code in codes]
    day = start.strftime("%Y%m%d")
    samples = {}
    for row in rows:
        if (len(row) != len(header) or row[0] != day or row[2] != "PM2.5"
                or not re.fullmatch(r"[0-9]{1,2}", row[1])):
            continue
        hour = int(row[1])
        if hour > now.hour:
            continue
        for i in columns:
            value = row[i].strip()
            if re.fullmatch(r"[0-9]+(?:\.[0-9]+)?", value) and float(value) <= 5000:
                samples[hour] = max(samples.get(hour, 0), float(value))
    return samples if samples and now - (start + max(samples) * HOUR) <= 3 * HOUR else {}


def observations(place, start, now):
    if start.date() != now.date():
        return {}
    try:
        codes = station_ids(place)
        if not codes:
            return {}
        url = f"https://quotsoft.net/air/data/china_sites_{start:%Y%m%d}.csv"
        with urlopen(url, timeout=6) as response:
            return hourly_maxima(response.read(LIMIT + 1), codes, start, now)
    except (OSError, ValueError, csv.Error):
        return {}
