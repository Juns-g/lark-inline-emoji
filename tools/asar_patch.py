#!/usr/bin/env python3
"""Coexistence-safe incremental patcher for Lark / Feishu Desktop lark-api.asar.

Key design guarantees:
- Injects ONLY between isolated markers:
    /* LARK_INLINE_EMOJI_START */ ... /* LARK_INLINE_EMOJI_END */
- Reads the CURRENT lark-api.asar before injecting so other marker-based plugins
  (such as lark-emoji-kit) are preserved intact.
- On --uninstall, strips ONLY our own marker block, leaving other plugins untouched.
- NEVER modifies Contents/Info.plist so Apple Developer ID code signature and
  macOS TCC grants (Screen Recording, Keychain, etc.) stay valid.
- Zero external dependencies: Python 3 stdlib only.
"""
import argparse
import hashlib
import json
import os
import plistlib
import shutil
import struct
import subprocess
import time

BLOCK = 4 * 1024 * 1024
REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KIT_HOME = os.environ.get('LIE_KIT_HOME') or os.path.expanduser('~/.lark-inline-emoji')
BACKUP_ROOT = os.path.join(KIT_HOME, 'backup')

MARKER_START = b'/* LARK_INLINE_EMOJI_START */'
MARKER_END = b'/* LARK_INLINE_EMOJI_END */\n'
OTHER_MARKERS = {
    'lark-emoji-kit': b'/* LARK_EMOJI_KIT_START */',
}
# Hard guardrail: Lark Desktop's ShellAPI preload loader truncates / overruns
# lark-api-injected.js at 704 KiB (0xB0000 = 720,896 bytes) on macOS arm64,
# causing V8 compile failure ("Page error"). Keep a 64 KiB safety margin.
MAX_INJECTED_JS_BYTES = 640 * 1024


def find_webcontent(app):
    fw = os.path.join(app, 'Contents/Frameworks/Lark Framework.framework/Versions')
    if not os.path.isdir(fw):
        raise SystemExit('cannot locate Lark Framework under ' + app)
    versions = [d for d in os.listdir(fw) if d and d[0].isdigit() and d.replace('.', '').isdigit()]
    versions.sort(key=lambda d: [int(x) for x in d.split('.')], reverse=True)
    for v in versions:
        wc = os.path.join(fw, v, 'Resources/webcontent')
        if os.path.isfile(os.path.join(wc, 'lark-api.asar')):
            return v, wc
    raise SystemExit('cannot locate webcontent/lark-api.asar under ' + app)


def parse_header(data):
    if len(data) < 16:
        raise ValueError('invalid asar: file too short')
    b = struct.unpack('<I', data[4:8])[0]
    d = struct.unpack('<I', data[12:16])[0]
    header = json.loads(data[16:16 + d].decode('utf-8'))
    return header, 8 + b


def integrity_of(content):
    blocks = [hashlib.sha256(content[i:i + BLOCK]).hexdigest() for i in range(0, len(content), BLOCK)]
    return {
        'algorithm': 'SHA256',
        'hash': hashlib.sha256(content).hexdigest(),
        'blockSize': BLOCK,
        'blocks': blocks,
    }


def collect_entries(header):
    entries = []

    def walk(node, path):
        if 'files' in node:
            for k, v in node['files'].items():
                walk(v, path + [k])
        else:
            entries.append((path, node))

    walk(header, [])
    return entries


def read_asar(path):
    with open(path, 'rb') as f:
        data = f.read()
    header, base = parse_header(data)
    entries = collect_entries(header)
    files = {}
    for p, node in entries:
        if node.get('unpacked') or node.get('link'):
            continue
        off = int(node['offset'])
        files[tuple(p)] = data[base + off:base + off + node['size']]
    return header, entries, files


def build_asar(header, entries, files):
    order = sorted(entries, key=lambda e: int(e[1].get('offset', 0)))
    body = bytearray()
    for p, node in order:
        if node.get('unpacked') or node.get('link'):
            continue
        c = files[tuple(p)]
        node['offset'] = str(len(body))
        node['size'] = len(c)
        if 'integrity' in node:
            node['integrity'] = integrity_of(c)
        body += c
    hjson = json.dumps(header, separators=(',', ':'), ensure_ascii=False).encode('utf-8')
    pad = (4 - (len(hjson) % 4)) % 4
    payload = struct.pack('<I', len(hjson)) + hjson + b'\x00' * pad
    header_pickle = struct.pack('<I', len(payload)) + payload
    head = struct.pack('<I', 4) + struct.pack('<I', len(header_pickle)) + header_pickle
    return head + bytes(body), hashlib.sha256(hjson).hexdigest()


def sha256_file(path):
    try:
        with open(path, 'rb') as f:
            return hashlib.sha256(f.read()).hexdigest()
    except Exception:
        return ''


def app_identity(app, version):
    build = ''
    exe_name = ''
    try:
        with open(os.path.join(app, 'Contents/Info.plist'), 'rb') as f:
            pl = plistlib.load(f)
        build = str(pl.get('CFBundleVersion') or '')
        exe_name = str(pl.get('CFBundleExecutable') or '')
    except Exception:
        pass
    exe = os.path.join(app, 'Contents/MacOS', exe_name) if exe_name else ''
    exec_sha = sha256_file(exe) if (exe and os.path.isfile(exe)) else ''
    key = '%s_%s_%s' % (version, (build or '0').replace('/', '_'), exec_sha[:12] or 'nohash')
    return key, exec_sha, build


def strip_own_marker(content):
    while True:
        start = content.find(MARKER_START)
        if start == -1:
            break
        end = content.find(MARKER_END, start)
        if end == -1:
            break
        # Also trim the leading '\n;\n' separator we added before MARKER_START.
        trim_start = start - 3 if start >= 3 and content[start - 3:start] == b'\n;\n' else start
        content = content[:trim_start] + content[end + len(MARKER_END):]
    return content


def _strip_embedded_data_gz(data_js):
    """Drop window.__LARK_INLINE_EMOJI_DATA_GZ__ while keeping LIVE_URL & STAMP_URL."""
    kept = []
    for line in data_js.splitlines(True):
        if line.lstrip().startswith('window.__LARK_INLINE_EMOJI_DATA_GZ__='):
            continue
        kept.append(line)
    return ''.join(kept)


def build_injection(feature_js_path, data_js_path=None, strip_embedded_data=False):
    chunks = []
    if data_js_path and os.path.isfile(data_js_path):
        with open(data_js_path, 'r', encoding='utf-8') as f:
            data_src = f.read()
        if strip_embedded_data:
            data_src = _strip_embedded_data_gz(data_src)
        if data_src.strip():
            chunks.append(data_src)
    if not os.path.isfile(feature_js_path):
        raise SystemExit('missing feature script: ' + feature_js_path)
    with open(feature_js_path, 'r', encoding='utf-8') as f:
        chunks.append(f.read())
    payload = '\n;\n'.join(chunks)
    wrapped = (
        ';(function () {\n'
        '  try {\n'
        + payload +
        '\n  } catch (e) {\n'
        '    try { console.error("[lark-inline-emoji]", e); } catch (_) {}\n'
        '  }\n'
        '})();\n'
    )
    return MARKER_START + b'\n' + wrapped.encode('utf-8') + MARKER_END


def codesign_ok(app):
    try:
        res = subprocess.run(['codesign', '--verify', app], capture_output=True, text=True, timeout=15)
        return res.returncode == 0
    except Exception:
        return None


def inspect_status(app, kit_home=KIT_HOME):
    version, wc = find_webcontent(app)
    asar_path = os.path.join(wc, 'lark-api.asar')
    app_key, _, build = app_identity(app, version)
    header, entries, files = read_asar(asar_path)
    content = files.get(('lark-api-injected.js',), b'')
    coexisting = [name for name, m in OTHER_MARKERS.items() if m in content]
    bdir = os.path.join(kit_home, 'backup', app_key)
    return {
        'app': app,
        'version': version,
        'build': build,
        'asar': asar_path,
        'asarBytes': os.path.getsize(asar_path),
        'injectedJsBytes': len(content),
        'maxInjectedJsBytes': MAX_INJECTED_JS_BYTES,
        'oversized': len(content) > MAX_INJECTED_JS_BYTES,
        'patched': MARKER_START in content,
        'coexistingPlugins': coexisting,
        'backupExists': os.path.isfile(os.path.join(bdir, 'lark-api.asar')),
        'codesignValid': codesign_ok(app),
    }


def patch_asar(app, feature_js_path, data_js_path=None, kit_home=KIT_HOME, dry_run=False, max_injected_bytes=MAX_INJECTED_JS_BYTES):
    version, wc = find_webcontent(app)
    asar_path = os.path.join(wc, 'lark-api.asar')
    app_key, exec_sha, build = app_identity(app, version)
    bdir = os.path.join(kit_home, 'backup', app_key)
    backup_asar = os.path.join(bdir, 'lark-api.asar')

    header, entries, files = read_asar(asar_path)
    current = files.get(('lark-api-injected.js',), b'')

    # Save pristine backup ONLY when lark-api.asar has neither our marker nor any known plugin marker.
    has_any_marker = (MARKER_START in current) or any(m in current for m in OTHER_MARKERS.values())
    if not has_any_marker and not os.path.isfile(backup_asar) and not dry_run:
        os.makedirs(bdir, exist_ok=True)
        shutil.copyfile(asar_path, backup_asar)
        with open(os.path.join(bdir, 'meta.json'), 'w', encoding='utf-8') as f:
            json.dump({
                'version': version,
                'build': build,
                'executableSha256': exec_sha,
                'backupAsarSha256': sha256_file(backup_asar),
                'createdAt': time.strftime('%Y-%m-%d %H:%M:%S'),
            }, f, ensure_ascii=False, indent=2)

    base_js = strip_own_marker(current)
    coexisting = [name for name, m in OTHER_MARKERS.items() if m in base_js]
    stripped_embedded_data = False
    injection = build_injection(feature_js_path, data_js_path, strip_embedded_data=False)
    combined_js = base_js + b'\n;\n' + injection
    if len(combined_js) > max_injected_bytes and data_js_path:
        # Fallback: strip embedded DATA_GZ and rely on file:// live-data.json
        injection = build_injection(feature_js_path, data_js_path, strip_embedded_data=True)
        combined_js = base_js + b'\n;\n' + injection
        stripped_embedded_data = True
    if len(combined_js) > max_injected_bytes:
        raise SystemExit(
            'Refusing to write lark-api.asar: combined lark-api-injected.js is %d bytes '
            '(base %d + injection %d), exceeding safe limit %d bytes (Lark preload buffer ceiling ~704 KiB).'
            % (len(combined_js), len(base_js), len(injection), max_injected_bytes)
        )
    new_files = dict(files)
    new_files[('lark-api-injected.js',)] = combined_js
    out, new_hash = build_asar(header, entries, new_files)

    if not dry_run:
        tmp = asar_path + '.lie.tmp'
        try:
            with open(tmp, 'wb') as f:
                f.write(out)
            os.replace(tmp, asar_path)
        except PermissionError as e:
            if os.path.exists(tmp):
                try:
                    os.remove(tmp)
                except OSError:
                    pass
            raise SystemExit(
                'Permission denied writing %s (%s).\n'
                'On macOS, grant your terminal App Management permission in:\n'
                '  System Settings -> Privacy & Security -> App Management\n'
                'and run the command directly in your local terminal (not over SSH).' % (asar_path, e)
            )

    return {
        'version': version,
        'asar': asar_path,
        'size': len(out),
        'injectedJsBytes': len(combined_js),
        'maxInjectedJsBytes': max_injected_bytes,
        'strippedEmbeddedData': stripped_embedded_data,
        'injectionBytes': len(injection),
        'headerHash': new_hash,
        'coexistingPlugins': coexisting,
        'infoPlistTouched': False,
        'dryRun': dry_run,
    }


def unpatch_asar(app, kit_home=KIT_HOME, dry_run=False):
    version, wc = find_webcontent(app)
    asar_path = os.path.join(wc, 'lark-api.asar')
    header, entries, files = read_asar(asar_path)
    current = files.get(('lark-api-injected.js',), b'')
    if MARKER_START not in current:
        return {'version': version, 'asar': asar_path, 'removed': False, 'coexistingPlugins': [n for n, m in OTHER_MARKERS.items() if m in current]}

    cleaned = strip_own_marker(current)
    coexisting = [name for name, m in OTHER_MARKERS.items() if m in cleaned]
    new_files = dict(files)
    new_files[('lark-api-injected.js',)] = cleaned
    out, new_hash = build_asar(header, entries, new_files)
    if not dry_run:
        tmp = asar_path + '.lie.tmp'
        with open(tmp, 'wb') as f:
            f.write(out)
        os.replace(tmp, asar_path)
    return {
        'version': version,
        'asar': asar_path,
        'removed': True,
        'size': len(out),
        'headerHash': new_hash,
        'coexistingPlugins': coexisting,
    }


def main():
    ap = argparse.ArgumentParser(description='Patch Lark Desktop lark-api.asar incrementally.')
    ap.add_argument('--app', default='/Applications/Lark.app')
    ap.add_argument('--feature', default=os.path.join(REPO_ROOT, 'src', 'inline-emoji.js'))
    ap.add_argument('--data', default=None)
    ap.add_argument('--status', action='store_true')
    ap.add_argument('--uninstall', action='store_true')
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()

    if args.status:
        print(json.dumps(inspect_status(args.app), ensure_ascii=False, indent=2))
    elif args.uninstall:
        print(json.dumps(unpatch_asar(args.app, dry_run=args.dry_run), ensure_ascii=False, indent=2))
    else:
        print(json.dumps(patch_asar(args.app, args.feature, args.data, dry_run=args.dry_run), ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
