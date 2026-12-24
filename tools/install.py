#!/usr/bin/env python3
"""Installer & maintenance CLI for lark-inline-emoji (macOS Lark / Feishu Desktop).

Usage:
  python3 tools/install.py                         # Install/update plugin into Lark.app
  python3 tools/install.py --reapply-all           # Re-apply lark-emoji-kit (if present), then install lark-inline-emoji
  python3 tools/install.py --install-cli           # Install ~/.local/bin/lark-reinject helper command
  python3 tools/install.py --install-watcher       # Optional: install notify-only macOS LaunchAgent (auto-reinject disabled by default)
  python3 tools/install.py --uninstall-watcher     # Remove the update LaunchAgent
  python3 tools/install.py --add-catalog path.tsv  # Copy catalog JSON/table or subscribe non-CORS HTTPS JSON URL
  python3 tools/install.py --data-only --add-catalog https://example.com/emojis.json  # Hot-reload live-data.json only
  python3 tools/install.py --add-market https://market.example.com/registry.json  # Add a market without repatching Lark
  python3 tools/install.py --import-favorites f.json # Copy seed favorites JSON into ~/.lark-inline-emoji/favorites.json
  python3 tools/install.py --status                # Show installation, coexistence & codesign status
  python3 tools/install.py --uninstall             # Remove only lark-inline-emoji (preserves other plugins)
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import time
import urllib.parse

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.dirname(SCRIPT_DIR)
sys.path.insert(0, SCRIPT_DIR)

import asar_patch
import catalog_builder
import watch


def restart_lark(app):
    print('Restarting Lark Desktop...')
    subprocess.run(['osascript', '-e', 'tell application id "com.electron.lark" to quit'], capture_output=True)
    subprocess.run(['pkill', '-x', 'Feishu'], capture_output=True)
    subprocess.run(['pkill', '-x', 'Lark'], capture_output=True)
    deadline = time.time() + 3.0
    while time.time() < deadline:
        r1 = subprocess.run(['pgrep', '-x', 'Feishu'], capture_output=True)
        r2 = subprocess.run(['pgrep', '-x', 'Lark'], capture_output=True)
        if r1.returncode != 0 and r2.returncode != 0:
            break
        time.sleep(0.2)
    res = subprocess.run(['open', '-a', app], capture_output=True, text=True, check=False)
    if res.returncode != 0:
        err = ((res.stderr or '') + '\n' + (res.stdout or '')).strip()
        print('WARNING: Failed to launch %s (exit %d): %s' % (app, res.returncode, err or 'unknown error'))
        print('If macOS Gatekeeper reports Lark as damaged:')
        print('  1. Stop any background watcher: python3 ~/.lark-inline-emoji/app/tools/install.py --uninstall-watcher')
        print('  2. Clear quarantine if present: xattr -dr com.apple.quarantine %s' % app)
        print('  3. If Lark just updated and has never opened yet, restore pristine asar first:')
        print('     python3 ~/.lark-inline-emoji/app/tools/install.py --uninstall --no-restart')
        print('     codesign --verify --deep --strict %s && open -a %s' % (app, app))


def _copy_if_distinct(src, dst):
    if os.path.realpath(src) != os.path.realpath(dst):
        shutil.copyfile(src, dst)


def sync_app_files(kit_home):
    app_dir = os.path.join(kit_home, 'app')
    os.makedirs(os.path.join(app_dir, 'src'), exist_ok=True)
    os.makedirs(os.path.join(app_dir, 'tools'), exist_ok=True)
    feature_src = os.path.join(REPO_ROOT, 'src', 'inline-emoji.js')
    _copy_if_distinct(feature_src, os.path.join(app_dir, 'src', 'inline-emoji.js'))
    for tool_name in ('asar_patch.py', 'catalog_builder.py', 'install.py', 'market_builder.py', 'watch.py'):
        src = os.path.join(SCRIPT_DIR, tool_name)
        dst = os.path.join(app_dir, 'tools', tool_name)
        _copy_if_distinct(src, dst)
        os.chmod(dst, 0o755)
    return feature_src


def install_cli_wrapper(kit_home, bin_dir=None, python_exe=None):
    target_dir = os.path.expanduser(bin_dir or '~/.local/bin')
    os.makedirs(target_dir, exist_ok=True)
    wrapper = os.path.join(target_dir, 'lark-reinject')
    install_entry = os.path.join(kit_home, 'app', 'tools', 'install.py')
    watch_entry = os.path.join(kit_home, 'app', 'tools', 'watch.py')
    default_py = python_exe or watch.discover_authorized_python(fallback='/usr/bin/python3')
    script = (
        '#!/usr/bin/env bash\n'
        'set -euo pipefail\n'
        'PY="${PYTHON3:-%s}"\n'
        'if [ ! -x "$PY" ]; then PY="$(command -v python3)"; fi\n'
        'case "${1:-}" in\n'
        '  --status|status)\n'
        '    exec "$PY" %s --status\n'
        '    ;;\n'
        '  --check|check)\n'
        '    exec "$PY" %s --check-quiet\n'
        '    ;;\n'
        '  --uninstall-watcher|uninstall-watcher)\n'
        '    exec "$PY" %s --uninstall-watcher\n'
        '    ;;\n'
        '  --uninstall|uninstall)\n'
        '    shift\n'
        '    exec "$PY" %s --uninstall "$@"\n'
        '    ;;\n'
        '  --add-market|--remove-market|--list-markets|--data-only)\n'
        '    exec "$PY" %s "$@"\n'
        '    ;;\n'
        '  *)\n'
        '    exec "$PY" %s --reapply-all --no-network "$@"\n'
        '    ;;\n'
        'esac\n'
    ) % (
        default_py,
        json.dumps(install_entry),
        json.dumps(watch_entry),
        json.dumps(install_entry),
        json.dumps(install_entry),
        json.dumps(install_entry),
        json.dumps(install_entry),
    )
    with open(wrapper, 'w', encoding='utf-8') as f:
        f.write(script)
    os.chmod(wrapper, os.stat(wrapper).st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    return wrapper


def main():
    ap = argparse.ArgumentParser(description='Install or manage lark-inline-emoji for Lark/Feishu Desktop.')
    ap.add_argument('--app', default='/Applications/Lark.app', help='Path to Lark.app (default: /Applications/Lark.app)')
    ap.add_argument('--kit-home', default=catalog_builder.default_kit_home(), help='Local data directory (default: ~/.lark-inline-emoji)')
    ap.add_argument('--add-catalog', action='append', default=[], help='Copy a catalog JSON/TSV/CSV/Markdown file or HTTPS JSON URL into <kit-home>/catalogs/')
    ap.add_argument('--data-only', action='store_true', help='Rebuild live-data.json without patching or restarting Lark Desktop')
    ap.add_argument('--add-market', action='append', default=[], metavar='URL', help='Add an HTTPS market or pack URL without patching Lark')
    ap.add_argument('--remove-market', action='append', default=[], metavar='URL', help='Remove an HTTPS URL from the configured markets')
    ap.add_argument('--list-markets', action='store_true', help='Print configured markets as JSON')
    ap.add_argument('--import-favorites', default=None, help='Copy a favorites JSON file to <kit-home>/favorites.json')
    ap.add_argument('--reapply-all', action='store_true', help='If ~/.lark-emoji-kit is installed, re-apply it first so both plugins coexist cleanly')
    ap.add_argument('--install-cli', action='store_true', help='Install ~/.local/bin/lark-reinject helper command only')
    ap.add_argument('--install-watcher', action='store_true', help='Optional: install notify-only macOS LaunchAgent watcher (does not auto-write by default)')
    ap.add_argument('--auto-reinject', action='store_true', help='OPT-IN (experimental, known Gatekeeper first-launch race issue): allow --install-watcher to auto-write lark-api.asar in background')
    ap.add_argument('--uninstall-watcher', action='store_true', help='Disable & remove macOS LaunchAgent watcher')
    ap.add_argument('--deep-verify', action='store_true', help='With --status, also run slow `codesign --verify --deep --strict`')
    ap.add_argument('--no-network', action='store_true', help='Do not fetch remoteUrl catalogs during build (use local cache only)')
    ap.add_argument('--no-restart', action='store_true', help='Do not restart Lark Desktop after patching')
    ap.add_argument('--dry-run', action='store_true', help='Build payload and verify asar without writing to Lark.app')
    ap.add_argument('--status', action='store_true', help='Print current installation, watcher & signature status')
    ap.add_argument('--uninstall', action='store_true', help='Remove lark-inline-emoji from Lark.app (preserves other plugins)')
    args = ap.parse_args()

    kit_home = os.path.expanduser(args.kit_home)
    if args.add_market or args.remove_market or args.list_markets:
        if any((args.add_catalog, args.import_favorites, args.status, args.uninstall, args.install_cli,
                args.install_watcher, args.uninstall_watcher)):
            ap.error('Market configuration must run separately from other actions')
        add = [catalog_builder.market_url(url) for url in args.add_market]
        remove = [catalog_builder.market_url(url) for url in args.remove_market]
        if None in add or None in remove:
            ap.error('Market URLs must be valid HTTPS URLs without credentials')
        markets = {it['url']: it for it in catalog_builder.load_markets(kit_home)}
        for url in remove:
            markets.pop(url, None)
        for url in add:
            markets.setdefault(url, {'url': url})
        configured = list(markets.values())
        if add or remove:
            os.makedirs(kit_home, exist_ok=True)
            with open(os.path.join(kit_home, 'markets.json'), 'w', encoding='utf-8') as f:
                json.dump(configured, f, ensure_ascii=False, indent=2)
                f.write('\n')
            catalog_builder.build_bundle(kit_home, allow_network=False)
        print(json.dumps(configured, ensure_ascii=False, indent=2))
        return
    catalogs_dir = os.path.join(kit_home, 'catalogs')
    os.makedirs(catalogs_dir, exist_ok=True)

    if args.status:
        status = asar_patch.inspect_status(args.app, kit_home=kit_home, deep_verify=args.deep_verify)
        status['kitHome'] = kit_home
        status['catalogFiles'] = sorted(f for f in os.listdir(catalogs_dir) if f.lower().endswith(('.json',) + catalog_builder.TABLE_EXTENSIONS))
        status['expectedPlugins'] = watch.expected_plugins()
        status['missingPlugins'] = watch.missing_plugins(status, status['expectedPlugins'])
        status['watcherInstalled'] = os.path.isfile(watch.PLIST_PATH)
        status['cliInstalled'] = os.path.isfile(os.path.expanduser('~/.local/bin/lark-reinject'))
        print(json.dumps(status, ensure_ascii=False, indent=2))
        return

    if args.uninstall_watcher:
        print(json.dumps(watch.uninstall_watcher(), ensure_ascii=False, indent=2))
        return

    if args.uninstall:
        res = asar_patch.unpatch_asar(args.app, kit_home=kit_home, dry_run=args.dry_run)
        print('Uninstalled:', json.dumps(res, ensure_ascii=False))
        if not args.dry_run and not args.no_restart and res.get('removed'):
            restart_lark(args.app)
        return

    feature_src = sync_app_files(kit_home)

    if args.install_cli:
        wrapper = install_cli_wrapper(kit_home)
        print('Installed CLI helper:', wrapper)
        if not args.install_watcher:
            return

    if args.install_watcher:
        wrapper = install_cli_wrapper(kit_home)
        wres = watch.install_watcher(args.app, kit_home, auto_reinject=args.auto_reinject)
        print('Installed CLI helper:', wrapper)
        print('Installed optional watcher (%s): %s' % (wres['mode'], json.dumps(wres, ensure_ascii=False)))
        if not args.auto_reinject:
            print('Note: Background auto-reinject is disabled by default due to a known macOS Gatekeeper first-launch race.')
            print('After Lark updates, launch the updated Lark once normally, then re-run `lark-reinject` or ask your AI agent to re-inject.')
        return

    # Import optional user catalogs & favorites into kit_home (outside git repo)
    for src in args.add_catalog:
        if re.match(r'^https?://', src.strip(), re.I):
            url = catalog_builder.market_url(src)
            if not url:
                raise SystemExit('Remote catalog URL must be a valid HTTPS URL without credentials: ' + src)
            parsed = urllib.parse.urlsplit(url)
            slug = re.sub(r'[^A-Za-z0-9_-]+', '-', (parsed.hostname or 'remote')).strip('-')[:40] or 'remote'
            cat_id = '%s-%s' % (slug, hashlib.sha256(url.encode('utf-8')).hexdigest()[:8])
            cache_dir = os.path.join(catalogs_dir, '.cache')
            try:
                remote_data = catalog_builder.fetch_remote_json(cache_dir, cat_id, url, allow_network=not args.no_network)
            except Exception as exc:
                raise SystemExit('Failed to fetch remote catalog %s: %s' % (url, exc))
            if remote_data is None:
                raise SystemExit('Remote catalog not cached and network disabled: ' + url)
            stub = {'id': cat_id, 'remoteUrl': url}
            prepared = catalog_builder.prepare_catalog(stub, cat_id, remote_data=remote_data)
            if isinstance(prepared, dict) and not prepared.get('name'):
                stub['name'] = parsed.hostname or cat_id
                prepared = catalog_builder.prepare_catalog(stub, cat_id, remote_data=remote_data)
            if not catalog_builder.normalize_catalog(prepared, remote_data=remote_data):
                raise SystemExit('Remote catalog JSON contains no usable emojis: ' + url)
            dst_path = os.path.join(catalogs_dir, cat_id + '.json')
            with open(dst_path, 'w', encoding='utf-8') as f:
                json.dump(stub, f, ensure_ascii=False, indent=2)
                f.write('\n')
            print('Added remote catalog:', dst_path)
            continue
        src_path = os.path.expanduser(src)
        if not os.path.isfile(src_path):
            raise SystemExit('Catalog file not found: ' + src_path)
        if not src_path.lower().endswith(('.json',) + catalog_builder.TABLE_EXTENSIONS):
            raise SystemExit('Catalog file must be JSON, TSV, CSV or Markdown')
        if src_path.lower().endswith(catalog_builder.TABLE_EXTENSIONS):
            if not catalog_builder.normalize_catalog(catalog_builder.read_table_catalog(src_path)):
                raise SystemExit('Emoji table contains no usable inline keys: ' + src_path)
        dst_path = os.path.join(catalogs_dir, os.path.basename(src_path))
        _copy_if_distinct(src_path, dst_path)
        print('Added catalog:', dst_path)

    if args.import_favorites:
        src_fav = os.path.expanduser(args.import_favorites)
        if not os.path.isfile(src_fav):
            raise SystemExit('Favorites file not found: ' + src_fav)
        dst_fav = os.path.join(kit_home, 'favorites.json')
        shutil.copyfile(src_fav, dst_fav)
        print('Imported favorites seed:', dst_fav)

    # Build catalog + favorites gzip bundle
    bundle = catalog_builder.build_bundle(kit_home, allow_network=not args.no_network)
    print(
        'Built data bundle: %d favorites, %d catalog(s) (%s), raw %.1f KB -> gzip %.1f KB'
        % (
            bundle['favoritesCount'],
            len(bundle['catalogs']),
            ', '.join('%s:%d' % (c['id'], c['count']) for c in bundle['catalogs']) or 'none',
            bundle['rawBytes'] / 1024.0,
            bundle['gzBytes'] / 1024.0,
        )
    )
    if args.data_only:
        return

    # Clear macOS com.apple.quarantine BEFORE either plugin modifies lark-api.asar,
    # otherwise Gatekeeper will reject the modified sealed resource as "damaged".
    if not args.dry_run:
        qres = asar_patch.ensure_unquarantined(args.app, dry_run=False)
        if qres['cleared']:
            print(
                'Cleared macOS com.apple.quarantine on %s (%d path(s)) to prevent Gatekeeper "damaged app" error.'
                % (args.app, len(qres['presentBefore']))
            )

    # Optionally re-apply lark-emoji-kit FIRST so both plugins coexist cleanly
    if args.reapply_all and not args.dry_run:
        lek_patch = os.path.expanduser('~/.lark-emoji-kit/app/tools/patch.py')
        if os.path.isfile(lek_patch):
            print('Re-applying lark-emoji-kit first for clean coexistence...')
            res = subprocess.run([sys.executable, lek_patch, '--app', args.app], check=False)
            if res.returncode != 0:
                raise SystemExit(
                    'lark-emoji-kit re-injection failed (exit %d). Aborting before patching lark-inline-emoji.\n'
                    'Ensure this command is run in a local macOS terminal granted App Management permission in:\n'
                    '  System Settings -> Privacy & Security -> App Management' % res.returncode
                )

    result = asar_patch.patch_asar(
        args.app,
        feature_js_path=feature_src,
        data_js_path=bundle['jsPath'],
        kit_home=kit_home,
        dry_run=args.dry_run,
    )
    print('Patched Lark Desktop:', json.dumps(result, ensure_ascii=False))
    if not args.dry_run:
        install_cli_wrapper(kit_home)
        valid = asar_patch.codesign_ok(args.app)
        print('codesign --verify:', 'OK' if valid else ('UNKNOWN' if valid is None else 'FAILED'))
        remaining_q = asar_patch.find_quarantined_paths(args.app)
        print('quarantine check:', 'CLEAN' if not remaining_q else ('PRESENT (%s)' % ', '.join(remaining_q[:5])))
        if not args.no_restart:
            restart_lark(args.app)


if __name__ == '__main__':
    main()
