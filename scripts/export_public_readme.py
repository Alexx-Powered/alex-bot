"""Export the public README and its explicit asset allowlist; never copy source history."""
from pathlib import Path, PurePosixPath
from urllib.parse import unquote, urlsplit
import argparse
import hashlib
import json
import re

ASSETS = (
    'docs/images/air-guangzhou.webp',
    'docs/images/alert-nanjing.webp',
    'docs/images/campus-summary.webp',
    'docs/images/campus.webp',
    'docs/images/console-accounts.webp',
    'docs/images/console-alerts.webp',
    'docs/images/console-feedback.webp',
    'docs/images/console-order.gif',
    'docs/images/console-order.webp',
    'docs/images/console-stars.png',
    'docs/images/console-sunset.webp',
    'docs/images/console.webp',
    'docs/images/forecast-cloud.gif',
    'docs/images/forecast-cloud.webp',
    'docs/images/forecast-pm.gif',
    'docs/images/forecast-pm.webp',
    'docs/images/forecast-rain.gif',
    'docs/images/forecast-rain.webp',
    'docs/images/forecast-sat.gif',
    'docs/images/forecast-sat.webp',
    'docs/images/forecast-temp.gif',
    'docs/images/forecast-temp.webp',
    'docs/images/forecast-video.gif',
    'docs/images/forecast-video.webp',
    'docs/images/help.webp',
    'docs/images/hiking-kailash-2.png',
    'docs/images/hiking-kailash-3.png',
    'docs/images/hiking-summary.webp',
    'docs/images/hiking.webp',
    'docs/images/light-pollution-preview.webp',
    'docs/images/light-pollution.webp',
    'docs/images/mark-dark.webp',
    'docs/images/mark-light.webp',
    'docs/images/morning-guangzhou.webp',
    'docs/images/provider-claude.webp',
    'docs/images/provider-deepseek.webp',
    'docs/images/provider-gemini.webp',
    'docs/images/provider-kimi.webp',
    'docs/images/provider-openai.webp',
    'docs/images/providers.webp',
    'docs/images/stargazing-beijing-subscription.png',
    'docs/images/stargazing-clouds.webp',
    'docs/images/stargazing-everest-summary.webp',
    'docs/images/stargazing-everest.webp',
    'docs/images/stargazing-kunming.webp',
    'docs/images/stargazing-shahe-summary.webp',
    'docs/images/stargazing-shahe.webp',
    'docs/images/stargazing-yanqing.webp',
    'docs/images/sunrise-tianjin.webp',
    'docs/images/sunset-beijing-preview.webp',
    'docs/images/sunset-beijing.webp',
    'docs/images/sunset-district.webp',
    'docs/images/sunset-yanqing-preview.webp',
    'docs/images/sunset-yanqing.webp',
    'docs/images/weather-clarity.webp',
    'docs/images/weather-clarity-1.webp',
    'docs/images/weather-clarity-2.webp',
    'docs/images/weather-clarity-3.webp',
    'docs/images/weather-clarity-4.webp',
    'docs/images/weather-clarity-5.webp',
    'docs/images/weather-scene-01.webp',
    'docs/images/weather-scene-02.webp',
    'docs/images/weather-scene-03.webp',
    'docs/images/weather-scene-04.webp',
    'docs/images/weather-scene-05.webp',
    'docs/images/weather-scene-06.webp',
    'docs/images/weather-scene-07.webp',
    'docs/images/weather-scene-08.webp',
    'docs/images/weather-scene-09.webp',
    'docs/images/weather-scene-10.webp',
    'docs/images/weather-scene-11.webp',
    'docs/images/weather-scene-12.webp',
    'docs/images/weather-scene-13.webp',
    'docs/images/weather-scene-14.webp',
    'docs/images/weather-scene-15.webp',
    'docs/images/weather-scene-16.webp',
    'docs/images/weather-scene-17.webp',
    'docs/images/weather-scene-18.webp',
    'docs/images/weather-scenes.webp',
    'docs/images/weather-summary.webp',
    'docs/images/weather.webp',
    'docs/public-assets.md',
    'docs/qq-mcp-setup.md',
)
MANIFEST = '.public-readme-sync.json'


def validate_text(text, name, allowed):
    forbidden = [r'public-readme:private:', r'-----BEGIN .*PRIVATE KEY-----', r'\b(?:sk-|lsv2_pt_)[A-Za-z0-9_-]{24,}',
                 r'\bAKIA[A-Z0-9]{16}\b', r'(?i)(?:access_token|api_key|token)=[A-Za-z0-9_-]{20,}',
                 r'(?i)[A-Z]:[\\/](?:Users|Projects)\b', r'/var/lib/alexbot', r'/opt/alex-bot',
                 r'HANDOVER\.md', r'生活费', r'living_cost_budget',
                 r'https://github\.com/Alexx-Powered/alex-bot(?:/|#|\s|\)|$)']
    if any(re.search(pattern, text) for pattern in forbidden):
        raise ValueError('private material in ' + name)
    links = re.findall(r'\]\(([^\s)]+)(?:\s+"[^"]*")?\)|(?:src|srcset|href)="([^"]+)"', text)
    for markdown, html in links:
        href = markdown or html
        parts = urlsplit(href)
        if parts.scheme:
            if parts.scheme != 'https' or parts.username or parts.password:
                raise ValueError('unsupported external link in ' + name)
            continue
        if not parts.path:
            continue
        target = PurePosixPath(name).parent / unquote(parts.path)
        if parts.netloc or target.is_absolute() or '..' in target.parts or str(target) not in allowed:
            raise ValueError('unexported relative link in ' + name + ': ' + href)


def build_files(root):
    root = Path(root).resolve()
    def read(name):
        path = root / name
        if path.is_symlink() or not path.resolve().is_relative_to(root) or not path.is_file():
            raise ValueError('invalid export input: ' + name)
        return path.read_bytes()
    files = {'README.md': read('README.md')}
    files.update((name, read(name)) for name in ASSETS)
    allowed = set(files)
    for name, data in files.items():
        if name.endswith('.md'):
            validate_text(data.decode('utf-8-sig'), name, allowed)
    files[MANIFEST] = (json.dumps({'version': 1, 'files': {
        name: hashlib.sha256(data).hexdigest() for name, data in sorted(files.items())
    }}, indent=2) + '\n').encode()
    return files


def export(root, destination):
    root, destination = Path(root).resolve(), Path(destination).resolve()
    if destination == root or root.is_relative_to(destination):
        raise ValueError('destination would overwrite the source repository')
    if destination.exists() and any(destination.iterdir()):
        raise ValueError('export requires an empty destination')
    files = build_files(root)
    for name, data in files.items():
        path = destination / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    return files


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    files = export(args.root, args.output)
    print(json.dumps({'files': len(files), 'bytes': sum(map(len, files.values()))}))
