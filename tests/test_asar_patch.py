import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'tools'))

import asar_patch
import catalog_builder
import market_builder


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

    def run_installer(self, *args):
        return subprocess.run([sys.executable, os.path.join(ROOT, 'tools', 'install.py'),
                               '--kit-home', self.kit_home, *args], capture_output=True, text=True, check=True)

    def test_market_cli_validates_deduplicates_and_updates_live_data_without_patching(self):
        home = Path(self.kit_home)
        url = 'https://market.example.com/registry.json'
        self.assertEqual(json.loads(self.run_installer('--list-markets').stdout), [])
        self.assertFalse((home / 'live-data.json').exists())
        (home / 'markets.json').write_text(json.dumps([{'url': url, 'name': 'Example'}, {'url': 'http://market.example.com/'}]))
        self.assertEqual(json.loads(self.run_installer('--add-market', url.replace('.com', '.com:443')).stdout),
                         [{'url': url, 'name': 'Example'}])
        self.assertEqual(json.loads((home / 'live-data.json').read_text())['markets'], [{'url': url, 'name': 'Example'}])
        self.assertIn('window.__LARK_INLINE_EMOJI_MARKETS__=[{"url":"' + url, (home / 'build/catalog-data.js').read_text())
        stamp = (home / 'live-data.stamp').read_text()
        with self.assertRaises(subprocess.CalledProcessError) as failure:
            self.run_installer('--add-market', 'https://example:secret@market.example.com/registry.json')
        self.assertIn('valid HTTPS URLs', failure.exception.stderr)
        self.assertEqual((home / 'live-data.stamp').read_text(), stamp)
        self.assertEqual(json.loads(self.run_installer('--remove-market', url, '--list-markets').stdout), [])
        self.assertEqual(json.loads((home / 'live-data.json').read_text())['markets'], [])
        self.assertNotEqual((home / 'live-data.stamp').read_text(), stamp)

    def test_installer_imports_exported_tables_and_syncs_static_builder(self):
        app, _ = make_fake_lark_app(self.tmp)
        base = Path(self.tmp)
        files = {
            'sample.tsv': '名称\tkey\timageKey\n凝视\tDULLSTARE\temoji_dullstare.png\n',
            'sample-csv.csv': 'key,label,imageKey\nWAVE,"Hi, Cat",v3_cat\n',
            'sample-md.md': '| 思考猫 | 7000000000000000001 | img_cat |\n| --- | --- | --- |\n',
        }
        args = ['--app', app, '--no-network', '--dry-run']
        for name, content in files.items():
            (base / name).write_text(content, encoding='utf-8-sig')
            args += ['--add-catalog', str(base / name)]
        self.run_installer(*args)
        home = Path(self.kit_home)
        cats = json.loads((home / 'live-data.json').read_text())['catalogs']
        self.assertEqual({cat['id']: cat['items'] for cat in cats}, {
            'sample': [['DULLSTARE', '凝视', 'emoji_dullstare.png', 0]],
            'sample-csv': [['WAVE', 'Hi, Cat', 'v3_cat', 0]],
            'sample-md': [['7000000000000000001', '思考猫', 'img_cat', 0]],
        })
        self.assertTrue((home / 'app/tools/market_builder.py').is_file())

    def test_static_market_shards_preserve_groups_reindex_and_use_cached_legacy_data(self):
        base = Path(self.tmp)
        inputs = base / 'input'
        inputs.mkdir()
        output = base / 'out'
        inline = {'id': 'cats', 'name': 'Cats', 'kind': 'inline', 'tags': ['cute'], 'description': 'Example',
                  'coverUrl': 'https://cdn.example.com/cat.png', 'groups': [
                      {'id': group, 'name': group, 'items': [{'key': group + str(i)} for i in range(count)]}
                      for group, count in [('a', 2), ('b', 2), ('c', 4)]
                  ]}
        (inputs / 'inline.json').write_text(json.dumps(inline))
        legacy = {'emojiData': [{'setId': 'animals', 'emojis': [{'text': '[Cat]', 'imageKey': 'v3_cat'},
                                                                {'text': 'Dog', 'imageKey': 'emoji_dog.png'}]}]}
        (inputs / 'legacy.json').write_text(json.dumps(legacy))
        (inputs / 'remote.json').write_text(json.dumps({'id': 'remote', 'name': 'Cached remote',
                                                       'remoteUrl': 'https://cdn.example.com/stickers.json'}))
        (inputs / '.cache').mkdir()
        (inputs / '.cache/remote.json').write_text(json.dumps(legacy))
        (inputs / 'table.tsv').write_text('Key\t名称\nDULLSTARE\t凝视\n', encoding='utf-8')
        command = [sys.executable, str(Path(ROOT) / 'tools/market_builder.py'), '--input-dir', str(inputs),
                   '--out-dir', str(output), '--market-id', 'example', '--market-name', 'Example Market',
                   '--description', 'Description', '--scope', 'tenant', '--max-pack-items', '3', '--no-network']
        run = subprocess.run(command, capture_output=True, text=True, check=True)
        self.assertIn('Built 7 pack(s)', run.stdout)
        registry = json.loads((output / 'registry.json').read_text())
        self.assertEqual((registry['v'], registry['id'], registry['name'], registry['description']),
                         (1, 'example', 'Example Market', 'Description'))
        packs = registry['packs']
        self.assertEqual([p['id'] for p in packs], ['cats-p1', 'cats-p2', 'cats-p3', 'cats-p4', 'legacy', 'remote', 'table'])
        self.assertEqual([p['count'] for p in packs], [2, 2, 3, 1, 2, 2, 1])
        self.assertEqual(packs[0]['tags'], ['cute'])
        self.assertEqual(packs[0]['coverUrl'], inline['coverUrl'])
        data = [json.loads((output / p['packUrl']).read_text()) for p in packs]
        self.assertEqual([it[0] for p in data[:4] for it in p['items']], ['a0', 'a1', 'b0', 'b1', 'c0', 'c1', 'c2', 'c3'])
        self.assertEqual(data[3]['groups'], [{'id': 'c', 'name': 'c', 'count': 1}])
        self.assertTrue(all(it[-1] == 0 for p in data[:4] for it in p['items']))
        self.assertEqual(data[4]['kind'], 'sticker-image')
        self.assertEqual(data[5]['items'], [['v3_cat', 'Cat', 0], ['emoji_dog.png', 'Dog', 0]])
        self.assertEqual(data[6]['items'], [['DULLSTARE', '凝视', '', 0]])
        self.assertTrue(all(p['scope'] == 'tenant' and p['version'] for p in packs))
        self.assertEqual(packs[0]['probeKeys'], ['a0'])
        self.assertEqual(packs[6]['probeKeys'], ['DULLSTARE'])
        self.assertNotIn('probeKeys', packs[4])
        self.assertIn('Access-Control-Allow-Origin: *', (output / '_headers').read_text())

    def test_market_builder_rejects_duplicate_ids_and_missing_offline_source(self):
        input_dir = Path(self.tmp) / 'input'
        input_dir.mkdir()
        output = Path(self.tmp) / 'out'
        remote = input_dir / 'remote.json'
        remote.write_text('{"id":"remote","name":"Remote","remoteUrl":"https://cdn.example.com/missing.json"}')
        with mock.patch.object(catalog_builder.urllib.request, 'build_opener') as opener:
            with self.assertRaisesRegex(ValueError, 'remote.json: no usable catalog'):
                market_builder.build_market(input_dir, output, 'example', 'Example', allow_network=False)
            opener.assert_not_called()
        for name in ('inline', 'remote'):
            (input_dir / (name + '.json')).write_text('{"id":"same","name":"Pack","items":[["WAVE","Wave","",0]]}')
        with self.assertRaisesRegex(ValueError, 'Duplicate pack ID: same'):
            market_builder.build_market(input_dir, output, 'example', 'Example')
        self.assertFalse(output.exists())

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
        # Safety default: notify-only (no --auto-reinject or --run write trigger)
        self.assertNotIn('--auto-reinject', plist['ProgramArguments'])
        self.assertNotIn('--run', plist['ProgramArguments'])

        opt_in_plist = watch.build_launch_agent_plist(
            '/Applications/Lark.app', self.kit_home, python_exe='/usr/bin/python3', auto_reinject=True
        )
        self.assertIn('--auto-reinject', opt_in_plist['ProgramArguments'])

        bin_dir = os.path.join(self.tmp, 'bin')
        wrapper = install.install_cli_wrapper(self.kit_home, bin_dir=bin_dir)
        self.assertTrue(os.path.isfile(wrapper))
        self.assertTrue(os.access(wrapper, os.X_OK))
        with open(wrapper, 'r', encoding='utf-8') as f:
            body = f.read()
        self.assertIn('--reapply-all', body)
        self.assertIn('--check-quiet', body)
        self.assertIn('--uninstall-watcher', body)
        self.assertIn('--data-only', body)
        self.assertIn('--add-market', body)

    def test_watcher_legacy_run_flag_does_not_auto_reinject_without_opt_in(self):
        import watch
        app, _ = make_fake_lark_app(self.tmp, b'console.log("fresh-update");\n')
        called = []
        with mock.patch.object(watch, 'check_and_recover', side_effect=lambda *a, **kw: (called.append(kw), {'ok': False})[1]), \
             mock.patch.object(sys, 'argv', ['watch.py', '--app', app, '--kit-home', self.kit_home, '--run', '--no-notify']):
            watch.main()
        self.assertEqual(len(called), 1)
        self.assertFalse(called[0]['auto_reinject'])

        called.clear()
        with mock.patch.object(watch, 'check_and_recover', side_effect=lambda *a, **kw: (called.append(kw), {'ok': False})[1]), \
             mock.patch.object(sys, 'argv', ['watch.py', '--app', app, '--kit-home', self.kit_home, '--auto-reinject', '--no-notify']):
            watch.main()
        self.assertEqual(len(called), 1)
        self.assertTrue(called[0]['auto_reinject'])

    def test_installer_adds_remote_catalog_url_with_data_only(self):
        import install
        app, asar_path = make_fake_lark_app(self.tmp, b'console.log("clean");\n')
        with open(asar_path, 'rb') as f:
            before_bytes = f.read()
        remote_payload = {
            'emojiData': [
                {'setId': 'set1', 'emojis': [{'text': 'Wave', 'imageKey': 'v2_abc123g'}]}
            ]
        }

        def fake_fetch(cache_dir, cat_id, url, allow_network=True):
            os.makedirs(cache_dir, exist_ok=True)
            with open(os.path.join(cache_dir, cat_id + '.json'), 'w', encoding='utf-8') as fp:
                json.dump(remote_payload, fp)
            return remote_payload

        with mock.patch.object(catalog_builder, 'fetch_remote_json', side_effect=fake_fetch), \
             mock.patch.object(sys, 'argv', ['install.py', '--app', app, '--kit-home', self.kit_home,
                                             '--data-only', '--add-catalog', 'https://stickers.example.com/api/emojis']):
            install.main()

        with open(asar_path, 'rb') as f:
            self.assertEqual(f.read(), before_bytes)
        with open(os.path.join(self.kit_home, 'live-data.json'), 'r', encoding='utf-8') as f:
            live = json.load(f)
        self.assertEqual(len(live['catalogs']), 1)
        self.assertEqual(live['catalogs'][0]['kind'], 'sticker-image')
        self.assertEqual(live['catalogs'][0]['items'][0][0], 'v2_abc123g')

        with mock.patch.object(sys, 'argv', ['install.py', '--app', app, '--kit-home', self.kit_home,
                                             '--data-only', '--add-catalog', 'http://insecure.example.com/emojis.json']):
            with self.assertRaises(SystemExit):
                install.main()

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
        self.assertFalse(st['sealedResourcesModified'])
        self.assertFalse(st['gatekeeperSafe'])

        # Patched app without quarantine keeps shallow codesign valid, but MUST NOT claim gatekeeperSafe=True
        asar_patch.patch_asar(app, self.feature_js, kit_home=self.kit_home)
        with mock.patch.object(asar_patch, 'has_xattr', return_value=False), \
             mock.patch.object(asar_patch, 'codesign_ok', return_value=True):
            st_patched = asar_patch.inspect_status(app, kit_home=self.kit_home)
        self.assertTrue(st_patched['patched'])
        self.assertTrue(st_patched['codesignValid'])
        self.assertTrue(st_patched['sealedResourcesModified'])
        self.assertFalse(st_patched['quarantinePresent'])
        self.assertFalse(st_patched['gatekeeperSafe'])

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
