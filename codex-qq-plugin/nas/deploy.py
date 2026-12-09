"""Install or operate one local Compose project. Run on the Docker host."""
import argparse
import json
import os
from pathlib import Path
import re
import secrets
import socket
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
PLUGIN = HERE.parent
COMPOSE = "docker-compose.yml"
RECORD = "alexbot-install.json"


def run(args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


def output(args):
    return run(args, stdout=subprocess.PIPE, text=True, encoding="utf-8").stdout.strip()


def local_docker():
    if os.environ.get("DOCKER_HOST"):
        raise ValueError("Use a local Docker context and unset DOCKER_HOST")
    context = output(["docker", "context", "show"])
    cli = ["docker", "--context", context]
    endpoint = output([*cli, "context", "inspect", context, "--format", "{{.Endpoints.docker.Host}}"])
    if not endpoint.startswith(("npipe://", "unix://")):
        raise ValueError("Run the installer on the Docker host with a local Docker context")
    if output([*cli, "info", "--format", "{{.OSType}}"]) != "linux":
        raise ValueError("Linux containers required")
    output([*cli, "compose", "version"])
    return cli


def publish_once(file, content):
    # Exclusive publication also lets another apply resume an interrupted installation.
    with tempfile.NamedTemporaryFile(dir=file.parent, prefix=".alexbot-", delete=False) as stream:
        temporary = Path(stream.name)
        stream.write(content.encode("utf-8"))
    try:
        try:
            os.link(temporary, file)
        except FileExistsError:
            pass
    finally:
        temporary.unlink()


def source_image(cli, revision=None):
    revision = revision or output(["git", "-C", str(PLUGIN), "rev-parse", "HEAD"])
    tag = "alexbot-nas:" + revision
    images = output([*cli, "image", "ls", "-q", tag])
    if images:
        label = output([*cli, "image", "inspect", tag, "--format",
                        '{{index .Config.Labels "org.opencontainers.image.revision"}}'])
        if label != revision:
            raise ValueError("Local image revision differs from its tag")
        return tag
    # Build only committed files. Operator state and untracked files never enter the context.
    with tempfile.TemporaryFile() as archive:
        run(["git", "-C", str(PLUGIN.parent), "archive", "--format=tar", revision + ":codex-qq-plugin",
             "src", "python", "config", "data", "public", "nas", "package.json",
             "package-lock.json", "THIRD_PARTY_NOTICES.md"], stdout=archive)
        archive.seek(0)
        run([*cli, "build", "--label", "org.opencontainers.image.revision=" + revision,
             "-t", tag, "-f", "nas/Dockerfile", "-"], stdin=archive, stdout=sys.stderr)
    return tag


def image_id(cli, image):
    inspect = [*cli, "image", "inspect", "--format", "{{.Id}}", image]
    exists = subprocess.run(inspect, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
    if exists.returncode == 0:
        return exists.stdout.strip()
    source_tag = re.fullmatch(r"alexbot-nas:([a-f0-9]{40})", image)
    if source_tag:
        source_image(cli, source_tag[1])
    else:
        run([*cli, "pull", image], stdout=sys.stderr)
    return output(inspect)


def check_port(port):
    with socket.socket() as listener:
        try:
            listener.bind(("127.0.0.1", port))
        except OSError as error:
            raise ValueError(f"Console port {port} unavailable. Select a free --port") from error


def load_install(args, cli):
    folder = args.dir.resolve()
    record = folder / RECORD
    if not record.is_file():
        if args.action != "apply":
            raise ValueError("Apply to an empty directory first")
        folder.mkdir(parents=True, exist_ok=True)
        if any(folder.iterdir()):
            raise ValueError("Select an empty deployment directory")
        port = args.port or 29427
        check_port(port)
        image = args.image or source_image(cli)
        item = {"project": "alexbot-" + secrets.token_hex(8), "port": port, "image": image,
                "imageId": image_id(cli, image)}
        publish_once(record, json.dumps(item, indent=2) + "\n")
    item = json.loads(record.read_text(encoding="utf-8"))
    if not re.fullmatch(r"alexbot-[a-f0-9]{16}", item["project"]):
        raise ValueError("Invalid deployment project")
    if not isinstance(item["port"], int) or not 1024 <= item["port"] <= 65535 or item["port"] == 19327:
        raise ValueError("Invalid deployment port")
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._/@:-]{0,254}", item["image"]):
        raise ValueError("Invalid image reference")
    if (args.port and args.port != item["port"]) or (args.image and args.image != item["image"]):
        raise ValueError("Existing installation has a different port or image")
    yaml = (HERE / COMPOSE).read_text(encoding="utf-8").replace(
        "${ALEXBOT_IMAGE:?Set ALEXBOT_IMAGE}", item["image"]).replace("${ALEXBOT_PORT:-29427}", str(item["port"]))
    yaml = "name: " + item["project"] + "\n" + yaml
    target = folder / COMPOSE
    if args.action == "apply":
        publish_once(target, yaml)
    if target.read_text(encoding="utf-8") != yaml:
        raise ValueError("Deployment Compose file differs from the installer template")
    return item, [*cli, "compose", "--project-directory", str(folder), "-p", item["project"], "-f", str(target)]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["check", "apply", "status", "recreate", "console"])
    parser.add_argument("--dir", type=Path, required=True, help="Dedicated deployment directory")
    parser.add_argument("--image", help="Optional prebuilt image to use on first install")
    parser.add_argument("--port", type=int, help="Loopback console port (default 29427)")
    args = parser.parse_args()
    if args.port is not None and (not 1024 <= args.port <= 65535 or args.port == 19327):
        parser.error("choose port 1024..65535, excluding 19327")
    if args.image and not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._/@:-]{0,254}", args.image):
        parser.error("invalid image reference")
    cli = local_docker()
    if args.action == "check":
        if not (args.dir / RECORD).exists():
            check_port(args.port or 29427)
        print(json.dumps({"ready": True, "context": cli[-1], "architecture":
              output([*cli, "info", "--format", "{{.Architecture}}"])}))
        return
    item, compose = load_install(args, cli)
    if args.action == "console":
        from importlib.util import module_from_spec, spec_from_file_location
        spec = spec_from_file_location("console_handoff", PLUGIN / "scripts/open-console-page.py")
        handoff = module_from_spec(spec)
        spec.loader.exec_module(handoff)
        token = output([*compose, "exec", "-T", "bot", "cat", "/var/lib/alexbot/.private/admin-token"])
        handoff.open_page("/", port=item["port"], token=token)
        return
    if args.action in ("apply", "recreate"):
        if image_id(cli, item["image"]) != item["imageId"]:
            raise ValueError("Installed image tag changed. Restore the recorded image before recreating")
        up = [*compose, "up", "-d"]
        if args.action == "recreate":
            up.append("--force-recreate")
        run(up, stdout=sys.stderr)
    container = output([*compose, "ps", "-q", "bot"])
    if not container:
        raise ValueError("Container is not running")
    if args.action != "status":
        deadline = time.monotonic() + 150
        while output([*cli, "inspect", "--format", "{{.State.Health.Status}}", container]) != "healthy":
            if time.monotonic() >= deadline:
                raise ValueError("Startup timed out. Inspect this project's container logs")
            time.sleep(2)
    probe = [*compose, "exec", "-T", "bot", "node", "nas/status.mjs"]
    if args.action != "status":
        probe.append("--verify")
    result = json.loads(output(probe))
    result.update(item, container=container[:12])
    print(json.dumps(result, ensure_ascii=True))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as error:
        print(json.dumps({"ready": False, "error": str(error)}), file=sys.stderr)
        sys.exit(1)
