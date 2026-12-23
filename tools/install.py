#!/usr/bin/env python3
"""Installer & maintenance CLI for lark-inline-emoji (macOS Lark / Feishu Desktop).

Usage:
  python3 tools/install.py                         # Install/update plugin into Lark.app
  python3 tools/install.py --reapply-all           # Re-apply lark-emoji-kit (if present), then install lark-inline-emoji
  python3 tools/install.py --add-catalog path.json # Copy a local catalog JSON into ~/.lark-inline-emoji/catalogs/ & rebuild
  python3 tools/install.py --import-favorites f.json # Copy seed favorites JSON into ~/.lark-inline-emoji/favorites.json
  python3 tools/install.py --status                # Show installation & codesign status
  python3 tools/install.py --uninstall             # Remove only lark-inline-emoji (preserves other plugins)
"""
import argparse
import json
import os
import shutil
import subprocess
import sys

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.dirname(SCRIPT_DIR)
sys.path.insert(0, SCRIPT_DIR)

import asar_patch
import catalog_builder


def restart_lark(app):
    print('Restarting Lark Desktop...')
    subprocess.run(['osascript', '-e', 'tell application id "com.electron.lark" to quit'], capture_output=True)
    subprocess.run(['pkill', '-x', 'Feishu'], capture_output=True)
    subprocess.run(['pkill', '-x', 'Lark'], capture_output=True)
    subprocess.run(['open', '-a', app], check=False)


def main():
    ap = argparse.ArgumentParser(description='Install or manage lark-inline-emoji for Lark/Feishu Desktop.')
    ap.add_argument('--app', default='/Applications/Lark.app', help='Path to Lark.app (default: /Applications/Lark.app)')
    ap.add_argument('--kit-home', default=catalog_builder.default_kit_home(), help='Local data directory (default: ~/.lark-inline-emoji)')
    ap.add_argument('--add-catalog', action='append', default=[], help='Copy a catalog JSON file into <kit-home>/catalogs/')
    ap.add_argument('--import-favorites', default=None, help='Copy a favorites JSON file to <kit-home>/favorites.json')
    ap.add_argument('--reapply-all', action='store_true', help='If ~/.lark-emoji-kit is installed, re-apply it first so both plugins coexist cleanly')
    ap.add_argument('--no-network', action='store_true', help='Do not fetch remoteUrl catalogs during build (use local cache only)')
    ap.add_argument('--no-restart', action='store_true', help='Do not restart Lark Desktop after patching')
    ap.add_argument('--dry-run', action='store_true', help='Build payload and verify asar without writing to Lark.app')
    ap.add_argument('--status', action='store_true', help='Print current installation & signature status')
    ap.add_argument('--uninstall', action='store_true', help='Remove lark-inline-emoji from Lark.app (preserves other plugins)')
    args = ap.parse_args()

    kit_home = os.path.expanduser(args.kit_home)
    catalogs_dir = os.path.join(kit_home, 'catalogs')
    os.makedirs(catalogs_dir, exist_ok=True)

    if args.status:
        status = asar_patch.inspect_status(args.app, kit_home=kit_home)
        status['kitHome'] = kit_home
        status['catalogFiles'] = sorted(f for f in os.listdir(catalogs_dir) if f.endswith('.json'))
        print(json.dumps(status, ensure_ascii=False, indent=2))
        return

    if args.uninstall:
        res = asar_patch.unpatch_asar(args.app, kit_home=kit_home, dry_run=args.dry_run)
        print('Uninstalled:', json.dumps(res, ensure_ascii=False))
        if not args.dry_run and not args.no_restart and res.get('removed'):
            restart_lark(args.app)
        return

    # Import optional user catalogs & favorites into kit_home (outside git repo)
    for src in args.add_catalog:
        src_path = os.path.expanduser(src)
        if not os.path.isfile(src_path):
            raise SystemExit('Catalog file not found: ' + src_path)
        dst_path = os.path.join(catalogs_dir, os.path.basename(src_path))
        shutil.copyfile(src_path, dst_path)
        print('Added catalog:', dst_path)

    if args.import_favorites:
        src_fav = os.path.expanduser(args.import_favorites)
        if not os.path.isfile(src_fav):
            raise SystemExit('Favorites file not found: ' + src_fav)
        dst_fav = os.path.join(kit_home, 'favorites.json')
        shutil.copyfile(src_fav, dst_fav)
        print('Imported favorites seed:', dst_fav)

    # Sync plugin source to kit_home so users can re-run from anywhere
    app_dir = os.path.join(kit_home, 'app')
    os.makedirs(os.path.join(app_dir, 'src'), exist_ok=True)
    os.makedirs(os.path.join(app_dir, 'tools'), exist_ok=True)
    feature_src = os.path.join(REPO_ROOT, 'src', 'inline-emoji.js')
    shutil.copyfile(feature_src, os.path.join(app_dir, 'src', 'inline-emoji.js'))
    for tool_name in ('asar_patch.py', 'catalog_builder.py', 'install.py'):
        shutil.copyfile(os.path.join(SCRIPT_DIR, tool_name), os.path.join(app_dir, 'tools', tool_name))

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

    # Optionally re-apply lark-emoji-kit FIRST so both plugins coexist cleanly
    if args.reapply_all and not args.dry_run:
        lek_patch = os.path.expanduser('~/.lark-emoji-kit/app/tools/patch.py')
        if os.path.isfile(lek_patch):
            print('Re-applying lark-emoji-kit first for clean coexistence...')
            res = subprocess.run([sys.executable, lek_patch, '--app', args.app], check=False)
            if res.returncode != 0:
                print('Warning: lark-emoji-kit patch exited with code %d; continuing with lark-inline-emoji' % res.returncode)

    result = asar_patch.patch_asar(
        args.app,
        feature_js_path=feature_src,
        data_js_path=bundle['jsPath'],
        kit_home=kit_home,
        dry_run=args.dry_run,
    )
    print('Patched Lark Desktop:', json.dumps(result, ensure_ascii=False))
    if not args.dry_run:
        valid = asar_patch.codesign_ok(args.app)
        print('codesign --verify:', 'OK' if valid else ('UNKNOWN' if valid is None else 'FAILED'))
        if not args.no_restart:
            restart_lark(args.app)


if __name__ == '__main__':
    main()
