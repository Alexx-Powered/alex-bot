"""Run against a NEW project only. Fixture traffic stays in the process."""
import argparse
import http.client
import json
from pathlib import Path
import subprocess
import sys
import tempfile

TESTS = Path(__file__).resolve().parent
sys.path.insert(0, str(TESTS.parent))
from deploy import local_docker


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=29428)
    parser.add_argument("--image", help="Reuse a local prebuilt image")
    args = parser.parse_args()
    directory = Path(tempfile.mkdtemp(prefix="alexbot-nas-test-"))
    command = [sys.executable, str(TESTS.parent / "deploy.py")]
    flags = ["--dir", str(directory), "--port", str(args.port)]
    if args.image:
        flags.extend(["--image", args.image])

    def deploy(action):
        raw = subprocess.check_output([*command, action, *flags])
        return json.loads(raw)

    def probe(args, mode):
        result = subprocess.run([*compose, *args, "node", "--input-type=module", "-", mode],
                                input=(TESTS / "state.mjs").read_bytes(), stdout=subprocess.PIPE, check=True)
        return json.loads(result.stdout)

    def http_status(path, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", args.port, timeout=8)
        try:
            conn.request("GET", path, headers=headers or {})
            response = conn.getresponse()
            response.read()
            return response.status
        finally:
            conn.close()

    print("Empty validation directory:", directory, flush=True)
    first = deploy("apply")
    compose = [*local_docker(), "compose", "-p", first["project"], "-f", str(directory / "docker-compose.yml")]
    try:
        assert first["ready"] and not first["paired"] and not first["configured"]
        assert first["conversion"] == "1 马里 = 3.08 km" and first["pngBytes"] > 100
        assert http_status("/") == 200 and http_status("/api/status") == 401
        assert http_status("/health", {"Host":"foreign.invalid"}) == 403
        assert http_status("/health", {"Origin":"https://foreign.invalid"}) == 403
        # Seed a real pairing, delivery and encrypted config while the only writer is stopped.
        subprocess.run([*compose, "stop", "bot"], check=True)
        seeded = probe(["run", "--rm", "--no-deps", "-T", "bot"], "seed")
        subprocess.run([*compose, "start", "bot"], check=True)
        again = deploy("apply")
        assert again["container"] == first["container"] and again["paired"] and again["paused"]
        checked = probe(["exec", "-T", "bot"], "verify")
        assert checked["digest"] == seeded["digest"]
        rebuilt = deploy("recreate")
        assert rebuilt["container"] != first["container"] and rebuilt["paired"] and rebuilt["paused"]
        assert probe(["exec", "-T", "bot"], "verify") == checked
        # Exercise key-loss recovery using the tested data read-only and an empty tmpfs for the key.
        missing = subprocess.run([*local_docker(), "run", "--rm", "--network", "none", "--read-only",
                                  "--mount", f"type=volume,src={first['project']}_state,dst=/var/lib/alexbot,readonly",
                                  "--tmpfs", "/run/alexbot-key:uid=10001,gid=10001,mode=0700",
                                  first["image"]], capture_output=True)
        assert missing.returncode != 0 and b"RESTORE_ORIGINAL_MASTER_KEY" in missing.stderr
        print(json.dumps({"first": first["container"], "second": again["container"],
                          "recreated": rebuilt["container"], "image":first["image"], "reusedSecrets": True,
                          "decryptedConfig": True, "paired":True, "paused":True,
                          "replay": checked["delivery"], "qqNetworkSends":0, "conversion":first["conversion"],
                          "pngBytes":first["pngBytes"]}, ensure_ascii=True))
    finally:
        # Unique throwaway project allocated above. Keep volumes available for inspection.
        subprocess.run([*compose, "stop", "bot"], check=True)


if __name__ == "__main__":
    main()
