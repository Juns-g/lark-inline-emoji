import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'tools'))

import asar_patch
import catalog_builder


def make_fake_lark_app(base_dir, initial_js=b'console.log("pristine");\n'):
    app = os.path.join(base_dir, 'Lark.app')
    wc = os.path.join(app, 'Contents/Frameworks/Lark Framework.framework/Versions/147.0.0.1/Resources/webcontent')
    macos = os.path.join(app, 'Contents/MacOS')
    os.makedirs(wc, exist_ok=True)
    os.makedirs(macos, exist_ok=True)
    with open(os.path.join(macos, 'Feishu'), 'wb') as f:
        f.write(b'fake-binary-content')
    with open(os.path.join(app, 'Contents/Info.plist'), 'wb') as f:
        f.write(
            b'<?xml version="1.0" encoding="UTF-8"?>\n'
            b'<plist version="1.0"><dict>'
            b'<key>CFBundleExecutable</key><string>Feishu</string>'
            b'<key>CFBundleVersion</key><string>100</string>'
            b'</dict></plist>\n'
        )
    header = {
        'files': {
            'lark-api-injected.js': {
                'size': len(initial_js),
                'offset': '0',
                'integrity': asar_patch.integrity_of(initial_js),
            }
        }
    }
    entries = asar_patch.collect_entries(header)
    raw, _ = asar_patch.build_asar(header, entries, {('lark-api-injected.js',): initial_js})
    asar_path = os.path.join(wc, 'lark-api.asar')
    with open(asar_path, 'wb') as f:
        f.write(raw)
    return app, asar_path


class AsarPatchTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='lie-test-')
        self.kit_home = os.path.join(self.tmp, 'kit')
        os.makedirs(self.kit_home, exist_ok=True)
        self.feature_js = os.path.join(ROOT, 'src', 'inline-emoji.js')

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_patch_and_uninstall_preserve_coexisting_plugin_and_info_plist(self):
        lek_block = b'\n;\n/* LARK_EMOJI_KIT_START */\nconsole.log("lek");\n/* LARK_EMOJI_KIT_END */\n'
        pristine = b'console.log("pristine");\n' + lek_block
        app, asar_path = make_fake_lark_app(self.tmp, pristine)
        plist_path = os.path.join(app, 'Contents/Info.plist')
        with open(plist_path, 'rb') as f:
            plist_before = f.read()

        # Patch incrementally on top of lark-emoji-kit
        res1 = asar_patch.patch_asar(app, self.feature_js, kit_home=self.kit_home)
        self.assertEqual(res1['coexistingPlugins'], ['lark-emoji-kit'])
        self.assertFalse(res1['infoPlistTouched'])
        with open(plist_path, 'rb') as f:
            self.assertEqual(f.read(), plist_before)

        # Re-patching is idempotent (exactly 1 start marker, lark-emoji-kit intact)
        res2 = asar_patch.patch_asar(app, self.feature_js, kit_home=self.kit_home)
        _, _, files = asar_patch.read_asar(asar_path)
        injected = files[('lark-api-injected.js',)]
        self.assertEqual(injected.count(asar_patch.MARKER_START), 1)
        self.assertEqual(injected.count(b'/* LARK_EMOJI_KIT_START */'), 1)
        self.assertEqual(res2['size'], res1['size'])

        # Uninstall strips ONLY lark-inline-emoji, keeping lark-emoji-kit intact
        un = asar_patch.unpatch_asar(app, kit_home=self.kit_home)
        self.assertTrue(un['removed'])
        self.assertEqual(un['coexistingPlugins'], ['lark-emoji-kit'])
        _, _, files_after = asar_patch.read_asar(asar_path)
        cleaned = files_after[('lark-api-injected.js',)]
        self.assertNotIn(asar_patch.MARKER_START, cleaned)
        self.assertIn(b'/* LARK_EMOJI_KIT_START */', cleaned)
        self.assertEqual(cleaned, pristine)
        with open(plist_path, 'rb') as f:
            self.assertEqual(f.read(), plist_before)

    def test_pristine_backup_created_when_no_other_markers(self):
        app, _ = make_fake_lark_app(self.tmp, b'console.log("clean");\n')
        asar_patch.patch_asar(app, self.feature_js, kit_home=self.kit_home)
        st = asar_patch.inspect_status(app, kit_home=self.kit_home)
        self.assertTrue(st['patched'])
        self.assertTrue(st['backupExists'])
        self.assertEqual(st['coexistingPlugins'], [])

    def test_catalog_builder_normalizes_inline_and_sticker_and_remote_payload(self):
        cats_dir = os.path.join(self.kit_home, 'catalogs')
        os.makedirs(cats_dir, exist_ok=True)
        with open(os.path.join(cats_dir, 'inline.json'), 'w', encoding='utf-8') as f:
            json.dump({
                'id': 'sample-inline',
                'name': 'Sample Inline',
                'kind': 'inline',
                'order': 1,
                'groups': [{
                    'id': 'g1',
                    'name': 'Cats',
                    'items': [
                        {'key': '7000000000000000001', 'label': '[ThinkCat]', 'imageKey': 'v3_0000_a'},
                        {'key': 'v2_should_be_skipped_as_sticker', 'label': 'Bad'},
                    ],
                }],
            }, f)
        with open(os.path.join(cats_dir, 'stickers.json'), 'w', encoding='utf-8') as f:
            json.dump({
                'id': 'sample-stickers',
                'name': 'Sample Stickers',
                'kind': 'sticker-image',
                'order': 2,
                'cdnBase': 'https://cdn.example.com/static/',
                'reactionCdnBase': 'https://cdn.example.com/reaction/',
                'groups': [{
                    'id': 's1',
                    'name': 'Memes',
                    'items': [
                        {'label': 'CoolCat', 'imageKey': 'v2_0000_one'},
                        {'label': 'Dull', 'imageKey': 'emoji_dullstare.png'},
                    ],
                }],
            }, f)
        with open(os.path.join(self.kit_home, 'favorites.json'), 'w', encoding='utf-8') as f:
            json.dump({
                'items': [
                    {'key': '7000000000000000001', 'label': 'ThinkCat', 'imageKey': 'v3_0000_a'},
                    {'key': 'v2_reject_sticker', 'label': 'Nope'},
                ]
            }, f)

        info = catalog_builder.build_bundle(self.kit_home, allow_network=False)
        self.assertEqual(info['favoritesCount'], 1)
        self.assertEqual(len(info['catalogs']), 2)
        self.assertEqual(info['catalogs'][0]['count'], 1)
        self.assertEqual(info['catalogs'][1]['count'], 2)
        self.assertTrue(os.path.isfile(info['jsPath']))
        with open(info['jsPath'], encoding='utf-8') as f:
            js = f.read()
        self.assertIn('window.__LARK_INLINE_EMOJI_DATA_GZ__=', js)

        # Remote emojiData normalization
        rem = catalog_builder.normalize_catalog(
            {
                'id': 'remote-pack',
                'name': 'Remote',
                'kind': 'sticker-image',
                'cdnBase': 'https://cdn.example.com/static/',
            },
            remote_data={
                'emojiData': [
                    {
                        'setId': 'set-abc',
                        'emojis': [
                            {'text': 'VeryLongStickerPackNameHere', 'imageKey': 'v2_0000_x'},
                            {'text': 'Second', 'imageKey': 'v2_0000_y'},
                        ],
                    }
                ]
            },
        )
        self.assertIsNotNone(rem)
        self.assertEqual(len(rem['items']), 2)
        self.assertTrue(rem['groups'][0]['name'].endswith('…'))


if __name__ == '__main__':
    unittest.main()


class WatcherAndCliTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='lie-watch-test-')
        self.kit_home = os.path.join(self.tmp, 'kit')
        os.makedirs(self.kit_home, exist_ok=True)
        self.feature_js = os.path.join(ROOT, 'src', 'inline-emoji.js')

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_watcher_detects_missing_plugins_and_dedupes_notification(self):
        import watch
        app, _ = make_fake_lark_app(self.tmp, b'console.log("fresh-update");\n')
        fake_lek = os.path.join(self.tmp, 'fake-lek')
        os.makedirs(os.path.join(fake_lek, 'app/tools'), exist_ok=True)
        with open(os.path.join(fake_lek, 'app/tools/patch.py'), 'w', encoding='utf-8') as f:
            f.write('# fake\n')

        # First check with auto_reinject=False detects BOTH missing plugins and notifies once
        r1 = watch.check_and_recover(app, self.kit_home, lek_home=fake_lek, notify=True, auto_reinject=False)
        self.assertFalse(r1['ok'])
        self.assertEqual(r1['missing'], ['lark-emoji-kit', 'lark-inline-emoji'])
        self.assertTrue(r1['notified'])

        # Second check on the SAME Lark build does NOT spam notifications
        r2 = watch.check_and_recover(app, self.kit_home, lek_home=fake_lek, notify=True, auto_reinject=False)
        self.assertFalse(r2['ok'])
        self.assertFalse(r2['notified'])

        # After patching, watcher reports ok=True and clears notification state
        asar_patch.patch_asar(app, self.feature_js, kit_home=self.kit_home)
        r3 = watch.check_and_recover(app, self.kit_home, lek_home=os.path.join(self.tmp, 'no-lek'), notify=False, auto_reinject=False)
        self.assertTrue(r3['ok'])
        self.assertEqual(r3['missing'], [])

    def test_watcher_plist_structure_and_cli_wrapper(self):
        import install
        import watch
        plist = watch.build_launch_agent_plist('/Applications/Lark.app', self.kit_home, python_exe='/usr/bin/python3')
        self.assertEqual(plist['Label'], watch.WATCHER_LABEL)
        self.assertEqual(plist['StartInterval'], 300)
        self.assertEqual(len(plist['WatchPaths']), 2)

        bin_dir = os.path.join(self.tmp, 'bin')
        wrapper = install.install_cli_wrapper(self.kit_home, bin_dir=bin_dir)
        self.assertTrue(os.path.isfile(wrapper))
        self.assertTrue(os.access(wrapper, os.X_OK))
        with open(wrapper, 'r', encoding='utf-8') as f:
            body = f.read()
        self.assertIn('--reapply-all', body)
        self.assertIn('--check-quiet', body)

    def test_copy_if_distinct_handles_in_place_install_run(self):
        import install
        f = os.path.join(self.tmp, 'same.txt')
        with open(f, 'w', encoding='utf-8') as fp:
            fp.write('ok')
        # Must not raise shutil.SameFileError when running from kit_home/app
        install._copy_if_distinct(f, f)

    def test_discover_authorized_python_picks_existing_tcc_python3(self):
        import watch
        fake_py = os.path.join(self.tmp, 'python3.11')
        with open(fake_py, 'w', encoding='utf-8') as f:
            f.write('#!/bin/sh\n')
        os.chmod(fake_py, 0o755)
        picked = watch.discover_authorized_python(
            tcc_lines=['/nonexistent/python3.11', 'com.example.app', fake_py],
            fallback='/usr/bin/python3',
        )
        self.assertEqual(picked, fake_py)
        fb = watch.discover_authorized_python(
            tcc_lines=['/nonexistent/python3.11', 'com.example.app'],
            fallback='/usr/bin/python3',
        )
        self.assertEqual(fb, '/usr/bin/python3')

    def test_catalog_builder_bounds_embedded_payload_while_preserving_full_live_json(self):
        cat_dir = os.path.join(self.kit_home, 'catalogs')
        os.makedirs(cat_dir, exist_ok=True)
        with open(os.path.join(cat_dir, 'small-inline.json'), 'w', encoding='utf-8') as f:
            json.dump({
                'id': 'small-inline',
                'name': 'Small Inline',
                'kind': 'inline',
                'order': 10,
                'groups': [{'id': 'g1', 'name': 'G1', 'items': [{'key': '100', 'label': 'Smile', 'imageKey': 'v2_a'}]}],
            }, f)
        big_items = [{'imageKey': 'v2_img_%05d_%s' % (i, hex(i * 2654435761 & 0xffffffff)), 'label': 'Sticker %d %s' % (i, hex(i * 1597334677 & 0xffffffff))} for i in range(1500)]
        with open(os.path.join(cat_dir, 'huge-stickers.json'), 'w', encoding='utf-8') as f:
            json.dump({
                'id': 'huge-stickers',
                'name': 'Huge Stickers',
                'kind': 'sticker-image',
                'order': 20,
                'cdnBase': 'https://cdn.example.com/static/',
                'groups': [{'id': 'big', 'name': 'Big', 'items': big_items}],
            }, f)
        info = catalog_builder.build_bundle(self.kit_home, allow_network=False, max_embed_b64_bytes=4096)
        self.assertEqual(info['embeddedCatalogs'], ['small-inline'])
        self.assertLessEqual(info['embeddedB64Bytes'], 4096)
        with open(info['liveJson'], 'r', encoding='utf-8') as f:
            live = json.load(f)
        self.assertEqual([c['id'] for c in live['catalogs']], ['small-inline', 'huge-stickers'])
        self.assertEqual(len(live['catalogs'][1]['items']), 1500)

    def test_asar_patch_enforces_size_guardrail_and_strips_embedded_fallback(self):
        app, asar_path = make_fake_lark_app(self.tmp, b'/* base */' + (b'x' * 50000))
        data_js = os.path.join(self.tmp, 'catalog-data.js')
        with open(data_js, 'w', encoding='utf-8') as f:
            f.write(
                'window.__LARK_INLINE_EMOJI_DATA_GZ__="' + ('A' * 30000) + '";\n'
                'window.__LARK_INLINE_EMOJI_LIVE_URL__="file:///tmp/live.json";\n'
                'window.__LARK_INLINE_EMOJI_STAMP_URL__="file:///tmp/live.stamp";\n'
            )
        tiny_feat = os.path.join(self.tmp, 'tiny.js')
        with open(tiny_feat, 'w', encoding='utf-8') as f:
            f.write('console.log("ok");\n')
        # With tight limit (60000), patch_asar auto-strips DATA_GZ while preserving LIVE_URL
        res = asar_patch.patch_asar(app, tiny_feat, data_js_path=data_js, kit_home=self.kit_home, max_injected_bytes=60000)
        self.assertTrue(res['strippedEmbeddedData'])
        self.assertLessEqual(res['injectedJsBytes'], 60000)
        _, _, files = asar_patch.read_asar(asar_path)
        js = files[('lark-api-injected.js',)].decode('utf-8')
        self.assertNotIn('__LARK_INLINE_EMOJI_DATA_GZ__', js)
        self.assertIn('__LARK_INLINE_EMOJI_LIVE_URL__', js)

        # If base + feature STILL exceeds limit, patch_asar refuses to write broken asar
        with self.assertRaises(SystemExit):
            asar_patch.patch_asar(app, tiny_feat, data_js_path=data_js, kit_home=self.kit_home, max_injected_bytes=10000)

    def test_watcher_treats_oversized_asar_as_needing_reinject(self):
        import watch
        missing = watch.missing_plugins(
            {'patched': True, 'oversized': True, 'coexistingPlugins': ['lark-emoji-kit']},
            ['lark-emoji-kit', 'lark-inline-emoji'],
        )
        self.assertEqual(missing, ['lark-inline-emoji'])

    def test_watcher_flags_patched_quarantined_app_for_repair(self):
        import watch
        missing = watch.missing_plugins(
            {'patched': True, 'oversized': False, 'quarantinePresent': True, 'coexistingPlugins': []},
            ['lark-inline-emoji'],
        )
        self.assertEqual(missing, ['lark-inline-emoji'])

    def test_patch_clears_quarantine_before_modifying_asar(self):
        app, asar_path = make_fake_lark_app(self.tmp, b'console.log("clean");\n')
        quarantined = {app, os.path.join(app, 'Contents/MacOS/Feishu')}
        events = []

        def fake_has_xattr(path, attr=asar_patch.QUARANTINE_XATTR):
            return path in quarantined

        def fake_xattr_del(args):
            events.append(('xattr', list(args)))
            if args[0] == '-drs':
                quarantined.clear()
            return subprocess.CompletedProcess(['xattr'] + list(args), 0, '', '')

        real_atomic_write = asar_patch._atomic_write_file

        def spy_atomic_write(path, data):
            events.append(('write', os.path.basename(path)))
            self.assertEqual(quarantined, set(), 'quarantine must be cleared BEFORE writing asar')
            return real_atomic_write(path, data)

        with mock.patch.object(asar_patch, 'has_xattr', side_effect=fake_has_xattr), \
             mock.patch.object(asar_patch, '_run_xattr_delete', side_effect=fake_xattr_del), \
             mock.patch.object(asar_patch, '_atomic_write_file', side_effect=spy_atomic_write):
            res = asar_patch.patch_asar(app, self.feature_js, kit_home=self.kit_home)

        self.assertTrue(res['quarantineCleared'])
        self.assertEqual(res['quarantineRemaining'], [])
        self.assertIn('.', res['quarantinePresentBefore'])
        self.assertEqual(events[0][0], 'xattr')
        self.assertEqual(events[0][1][:2], ['-drs', asar_patch.QUARANTINE_XATTR])
        self.assertEqual(events[1], ('write', 'lark-api.asar'))

    def test_patch_refuses_to_modify_asar_if_quarantine_cannot_be_cleared(self):
        app, asar_path = make_fake_lark_app(self.tmp, b'console.log("clean");\n')
        with open(asar_path, 'rb') as f:
            before_bytes = f.read()

        def fake_has_xattr(path, attr=asar_patch.QUARANTINE_XATTR):
            return path == app

        def fake_xattr_fail(args):
            return subprocess.CompletedProcess(['xattr'] + list(args), 1, '', 'Operation not permitted')

        with mock.patch.object(asar_patch, 'has_xattr', side_effect=fake_has_xattr), \
             mock.patch.object(asar_patch, '_run_xattr_delete', side_effect=fake_xattr_fail):
            with self.assertRaises(SystemExit) as ctx:
                asar_patch.patch_asar(app, self.feature_js, kit_home=self.kit_home)

        msg = str(ctx.exception)
        self.assertIn('com.apple.quarantine', msg)
        self.assertIn('xattr -dr com.apple.quarantine', msg)
        # Critical invariant: lark-api.asar MUST remain untouched when quarantine cannot be cleared
        with open(asar_path, 'rb') as f:
            self.assertEqual(f.read(), before_bytes)

    def test_patch_succeeds_if_xattr_drs_exits_nonzero_on_unrelated_file_but_clears_key_paths(self):
        app, _ = make_fake_lark_app(self.tmp, b'console.log("clean");\n')
        quarantined = {app}

        def fake_has_xattr(path, attr=asar_patch.QUARANTINE_XATTR):
            return path in quarantined

        def fake_xattr_partial(args):
            quarantined.clear()
            return subprocess.CompletedProcess(['xattr'] + list(args), 1, '', 'Permission denied on unrelated ro file')

        with mock.patch.object(asar_patch, 'has_xattr', side_effect=fake_has_xattr), \
             mock.patch.object(asar_patch, '_run_xattr_delete', side_effect=fake_xattr_partial):
            res = asar_patch.patch_asar(app, self.feature_js, kit_home=self.kit_home)

        self.assertTrue(res['quarantineCleared'])
        self.assertEqual(res['quarantineRemaining'], [])

    def test_unpatch_restores_byte_for_byte_pristine_backup_when_no_coexisting_plugins(self):
        app, asar_path = make_fake_lark_app(self.tmp, b'console.log("clean");\n')
        with open(asar_path, 'rb') as f:
            orig_bytes = f.read()

        asar_patch.patch_asar(app, self.feature_js, kit_home=self.kit_home)
        un = asar_patch.unpatch_asar(app, kit_home=self.kit_home)
        self.assertTrue(un['removed'])
        self.assertTrue(un['restoredFromBackup'])
        with open(asar_path, 'rb') as f:
            self.assertEqual(f.read(), orig_bytes)

    def test_status_reports_quarantine_and_gatekeeper_safety(self):
        app, _ = make_fake_lark_app(self.tmp, b'console.log("clean");\n')
        with mock.patch.object(asar_patch, 'has_xattr', side_effect=lambda p, attr=asar_patch.QUARANTINE_XATTR: p == app), \
             mock.patch.object(asar_patch, 'codesign_ok', return_value=True):
            st = asar_patch.inspect_status(app, kit_home=self.kit_home)
        self.assertTrue(st['quarantinePresent'])
        self.assertEqual(st['quarantinePaths'], ['.'])
        self.assertFalse(st['gatekeeperSafe'])

    @unittest.skipUnless(sys.platform == 'darwin', 'macOS xattr integration test')
    def test_real_macos_xattr_quarantine_detection_and_clear(self):
        app, asar_path = make_fake_lark_app(self.tmp, b'console.log("clean");\n')
        dangling = os.path.join(app, 'Contents/dangling-link')
        os.symlink('/nonexistent/target', dangling)
        exe = os.path.join(app, 'Contents/MacOS/Feishu')
        qval = '0081;69e9f93c;Chrome;11111111-1111-1111-1111-111111111111'
        subprocess.run(['xattr', '-w', asar_patch.QUARANTINE_XATTR, qval, app], check=True)
        subprocess.run(['xattr', '-w', asar_patch.QUARANTINE_XATTR, qval, exe], check=True)
        subprocess.run(['xattr', '-ws', asar_patch.QUARANTINE_XATTR, qval, dangling], check=True)

        st_before = asar_patch.inspect_status(app, kit_home=self.kit_home)
        self.assertTrue(st_before['quarantinePresent'])
        self.assertIn('.', st_before['quarantinePaths'])
        self.assertIn('Contents/MacOS/Feishu', st_before['quarantinePaths'])
        self.assertFalse(st_before['gatekeeperSafe'])

        res = asar_patch.patch_asar(app, self.feature_js, kit_home=self.kit_home)
        self.assertTrue(res['quarantineCleared'])
        self.assertEqual(res['quarantineRemaining'], [])
        self.assertEqual(asar_patch.find_quarantined_paths(app), [])
        self.assertTrue(os.path.isfile(asar_path))
