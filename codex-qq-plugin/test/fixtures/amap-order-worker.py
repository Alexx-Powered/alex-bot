"""Simulate AMap ranking a university ahead of an exact local string match."""
import json
import sys
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "python"))
from outdoor_places import search_outdoor_places

main = dict(id="B000A87JYS", name="北京航空航天大学沙河校区", location="116.270541,40.153540",
            pname="北京市", cityname="北京市", adname="昌平区", type="科教文化服务;学校;高等院校")
rows = [main, dict(main, name="北航沙河校区", id="SECOND", location="117,41")]
with patch("amap_places.credential", return_value="test"), patch(
    "amap_places.fetch", return_value={"status": "1", "pois": rows}
):
    print(json.dumps(search_outdoor_places.invoke(json.loads(sys.stdin.readline()))))
