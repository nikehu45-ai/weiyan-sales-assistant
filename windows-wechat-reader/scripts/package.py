"""Package only published binaries and intentionally selected docs/source; never local reports."""
from pathlib import Path
import hashlib
import json
import zipfile

root = Path(__file__).resolve().parents[1]
published = root / 'out' / 'win-x64'
if not (published / 'WechatReader.exe').is_file():
    raise SystemExit('Run dotnet publish for win-x64 first.')
release = root / 'release'
release.mkdir(exist_ok=True)
name = 'WechatReader-Windows-x64-0.1.0'
archive = release / f'{name}.zip'
manifest = []
entries = [(p, p.relative_to(published).as_posix()) for p in sorted(published.rglob('*')) if p.is_file()]
entries += [(root / n, n) for n in ['README.md', '验证反馈模板.md', 'VALIDATION.md', 'LICENSE']]
for directory in ['src', 'tests', 'scripts']:
    entries += [(p, 'source/' + p.relative_to(root).as_posix()) for p in sorted((root / directory).glob('*'))
                if p.is_file() and p.suffix in {'.cs', '.csproj', '.manifest', '.json', '.py'}]
entries += [(root / n, 'source/' + n) for n in ['README.md', '验证反馈模板.md', 'VALIDATION.md', 'LICENSE', '.gitignore']]
# Runtime packages carry licenses that dotnet publish does not automatically copy.
assets = json.loads((root / 'src' / 'obj' / 'project.assets.json').read_text())
runtime = json.loads((published / 'WechatReader.runtimeconfig.json').read_text())
versions = {f['name']: f['version'] for f in runtime['runtimeOptions']['includedFrameworks']}
for package, framework, short in [
        ('microsoft.netcore.app.runtime.win-x64', 'Microsoft.NETCore.App', 'dotnet-core'),
        ('microsoft.windowsdesktop.app.runtime.win-x64', 'Microsoft.WindowsDesktop.App', 'dotnet-desktop')]:
    locations = [Path(folder) / package / versions[framework] for folder in assets['packageFolders']]
    location = next((p for p in locations if p.is_dir()), None)
    if location is None:
        raise SystemExit('Missing published runtime package license: ' + package)
    notices = [p for p in location.iterdir() if p.is_file()
               and ('license' in p.name.lower() or 'notices' in p.name.lower())]
    if not notices:
        raise SystemExit('No license found: ' + package)
    entries += [(p, 'licenses/' + short + '-' + p.name) for p in notices]
if len({relative for _, relative in entries}) != len(entries):
    raise SystemExit('Duplicate archive paths.')
for file, relative in entries:
    if file.is_symlink():
        raise SystemExit(f'Refusing symlink: {relative}')
    manifest.append({'path': relative, 'bytes': file.stat().st_size,
                     'sha256': hashlib.sha256(file.read_bytes()).hexdigest()})
with zipfile.ZipFile(archive, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as bundle:
    for file, relative in entries:
        bundle.write(file, name + '/' + relative)
    bundle.writestr(name + '/package-manifest.json', json.dumps(manifest, ensure_ascii=False, indent=2))
checksum = hashlib.sha256(archive.read_bytes()).hexdigest()
(release / f'{name}.sha256').write_text(f'{checksum}  {archive.name}\n')
print(f'{archive}\n{archive.stat().st_size / 1024 / 1024:.1f} MiB\nSHA256 {checksum}')
