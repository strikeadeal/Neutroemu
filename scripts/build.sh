#!/bin/sh
# Builds the deployable site into site/: the Rust core as wasm, plus the static web files with
# the version stamped into the page and the service worker's file list.
set -eu
cd "$(dirname "$0")/.."
cargo build --manifest-path core/Cargo.toml --release --target wasm32-unknown-unknown
rm -rf site
mkdir site
cp -R web/. site/
cp core/target/wasm32-unknown-unknown/release/neutro_core.wasm site/
python3 - <<'PY'
import hashlib, json, pathlib
site = pathlib.Path('site')
files = sorted(p.relative_to(site).as_posix() for p in site.rglob('*') if p.is_file() and p.name != 'sw.js')
h = hashlib.sha256()
for f in files:
    h.update(f.encode()); h.update((site / f).read_bytes())
version = h.hexdigest()[:12]
for name in ('sw.js', 'app.js'):
    p = site / name
    p.write_text(p.read_text().replace('__VERSION__', version).replace('__FILES__', json.dumps(['./'] + files)))
print(f'site/ built, version {version}, {len(files)} files')
PY
