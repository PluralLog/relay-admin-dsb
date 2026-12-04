"""Fetch the two upstream programs for the target machine. Only extract the
specific regular file we use (rather than extracting the whole archive).
"""
import hashlib
import io
import json
import pathlib
import platform
import re
import sys
import tarfile
import urllib.request
import zipfile

root = pathlib.Path(__file__).resolve().parents[1] / 'desktop/resources/tools'
root.mkdir(parents=True, exist_ok=True)
arch = {'AMD64':'amd64','x86_64':'amd64','arm64':'arm64','aarch64':'arm64'}[platform.machine()]
system = {'win32':'windows','darwin':'darwin','linux':'linux'}[sys.platform]


def get(url, limit=200 * 1024 * 1024):
    req = urllib.request.Request(url, headers={'User-Agent':'PluralLog-build'})
    with urllib.request.urlopen(req, timeout=120) as response:
        data = response.read(limit+1)
    if len(data) > limit:
        raise ValueError('Download too large')
    return data


def asset(repo, tag, name):
    if not re.fullmatch(r'[a-zA-Z0-9.\-]+', tag):
        raise ValueError('Invalid upstream tag')
    release = json.loads(get(f'https://api.github.com/repos/{repo}/releases/tags/{tag}', 2*1024*1024))
    if release['draft'] or release['prerelease']:
        raise ValueError('Use a stable upstream release')
    item = next(a for a in release['assets'] if a['name'] == name)
    digest = item.get('digest') or ''
    if not re.fullmatch(r'sha256:[a-f0-9]{64}', digest):
        raise ValueError(f'No GitHub SHA256 for {name}; choose a release with digests')
    data = get(item['browser_download_url'])
    if hashlib.sha256(data).hexdigest() != digest[7:] or len(data) != item['size']:
        raise ValueError('Upstream asset verification failed')
    return data


def unpack(data, name, binary):
    if name.endswith('.zip'):
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            member = next(m for m in z.infolist() if pathlib.PurePosixPath(m.filename).name == binary and not m.is_dir())
            if member.file_size > 200*1024*1024: raise ValueError('Binary too large')
            return z.read(member)
    if name.endswith(('.tgz','.tar.gz')):
        with tarfile.open(fileobj=io.BytesIO(data), mode='r:gz') as t:
            member = next(m for m in t if m.isfile() and pathlib.PurePosixPath(m.name).name == binary)
            if member.size > 200*1024*1024: raise ValueError('Binary too large')
            return t.extractfile(member).read()
    return data


versions = json.loads(pathlib.Path(__file__).with_name('tool-versions.json').read_text())
cf = versions['cloudflared']
caddy = versions['caddy']
exe = '.exe' if system == 'windows' else ''
cf_name = f'cloudflared-{system}-{arch}' + ('.tgz' if system == 'darwin' else exe)
caddy_system = "mac" if system == "darwin" else system
caddy_name = f'caddy_{caddy.removeprefix("v")}_{caddy_system}_{arch}' + ('.zip' if system == 'windows' else '.tar.gz')
for repo, tag, name, binary in [('cloudflare/cloudflared',cf,cf_name,'cloudflared'+exe),('caddyserver/caddy',caddy,caddy_name,'caddy'+exe)]:
    target = root / binary
    target.write_bytes(unpack(asset(repo,tag,name),name,binary))
    target.chmod(0o755)
    print(f'Staged {binary} from {repo}@{tag}')
