import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'src', 'inline-emoji.js'), 'utf8');

function loadPluginInSandbox() {
  const storage = new Map();
  const listeners = new Map();
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    URL,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    document: {
      readyState: 'complete',
      documentElement: { classList: { contains: () => false }, getAttribute: () => null },
      body: { classList: { contains: () => false }, getAttribute: () => null, appendChild: () => {} },
      head: { appendChild: () => {} },
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: (type, fn) => listeners.set(type, fn),
    },
    window: null,
  };
  sandbox.window = sandbox;
  sandbox.__LARK_INLINE_EMOJI_TEST__ = true;
  vm.runInNewContext(SOURCE, sandbox, { filename: 'src/inline-emoji.js' });
  return { utils: sandbox.__LARK_INLINE_EMOJI_UTILS__, sandbox };
}

test('parseKeysInput separates inline keys (with optional =label) from v2/v3/img sticker keys', () => {
  const { utils } = loadPluginInSandbox();
  const res = utils.parseKeysInput(
    '7000000000000000001=ThinkCat, v2_00000000-0000-0000-0000-000000000001\nDULLSTARE v3_0000_b 7000000000000000001'
  );
  const plain = JSON.parse(JSON.stringify(res));
  assert.deepEqual(plain.imageKeys, [
    'v2_00000000-0000-0000-0000-000000000001',
    'v3_0000_b',
  ]);
  assert.deepEqual(plain.entries, [
    { key: '7000000000000000001', label: 'ThinkCat', imageKey: '' },
    { key: 'DULLSTARE', label: 'DULLSTARE', imageKey: '' },
  ]);
});

test('mergeFavorites deduplicates, preserves order, backfills metadata, and rejects sticker keys', () => {
  const { utils } = loadPluginInSandbox();
  const initial = [{ key: '7000000000000000001', label: '7000000000000000001', imageKey: '', addedAt: 1 }];
  const merged = utils.mergeFavorites(initial, [
    { key: '7000000000000000001', label: '[ThinkCat]', imageKey: 'v3_0000_a', addedAt: 2 },
    { key: '7000000000000000002', label: 'WaveCat', imageKey: 'v3_0000_b', addedAt: 3 },
    { key: 'v2_should_ignore', label: 'Sticker', imageKey: 'v2_should_ignore', addedAt: 4 },
  ]);
  assert.equal(merged.added, 1);
  assert.equal(merged.items.length, 2);
  assert.equal(merged.items[0].label, 'ThinkCat');
  assert.equal(merged.items[0].imageKey, 'v3_0000_a');
  assert.equal(merged.items[1].key, '7000000000000000002');
});

test('expandCatalog and filterCatalogItems decode compact tuples and filter by group and query', () => {
  const { utils } = loadPluginInSandbox();
  const cat = utils.expandCatalog({
    id: 'inline-pack',
    name: 'Inline Pack',
    kind: 'inline',
    groups: [
      { id: 'g1', name: 'Cats', count: 1 },
      { id: 'g2', name: 'Mood', count: 1 },
    ],
    items: [
      ['7000000000000000001', 'ThinkCat', 'v3_0000_a', 0],
      ['7000000000000000002', 'RedHot', 'v3_0000_b', 1],
    ],
  });
  assert.equal(cat.items.length, 2);
  assert.equal(cat.items[0].groupName, 'Cats');
  assert.equal(utils.filterCatalogItems(cat, 'g2', '').length, 1);
  assert.equal(utils.filterCatalogItems(cat, '', 'think')[0].key, '7000000000000000001');
});

test('resolveImageUrls uses native-resource://sdk/image and CDN fallback for sticker catalogs', () => {
  const { utils } = loadPluginInSandbox();
  const inlineUrls = utils.resolveImageUrls(
    { key: '7000000000000000001', label: 'ThinkCat', imageKey: 'v3_0000_a' },
    { kind: 'inline' }
  );
  assert.equal(inlineUrls.primary, 'native-resource://sdk/image?key=v3_0000_a');

  const stickerUrls = utils.resolveImageUrls(
    { label: 'CoolCat', imageKey: 'v2_0000_one' },
    {
      kind: 'sticker-image',
      cdnBase: 'https://cdn.example.com/static/',
      reactionCdnBase: 'https://cdn.example.com/reaction/',
    }
  );
  assert.equal(stickerUrls.primary, 'native-resource://sdk/image?key=v2_0000_one');
  assert.equal(stickerUrls.fallback, 'https://cdn.example.com/static/v2_0000_one');
});

test('live bundle data takes precedence over late embedded bundle without clobbering API handle', () => {
  const { sandbox: win } = loadPluginInSandbox();
  // Minimal DOM stubs for start()
  const makeEl = (tag) => ({
    tagName: String(tag || 'DIV').toUpperCase(),
    id: '',
    className: '',
    innerHTML: '',
    textContent: '',
    style: {},
    classList: {
      _s: new Set(),
      add(c) { this._s.add(c); },
      remove(c) { this._s.delete(c); },
      contains(c) { return this._s.has(c); },
    },
    appendChild() {},
    addEventListener() {},
    setAttribute() {},
    getAttribute() { return ''; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    contains() { return false; },
  });
  win.document.getElementById = () => null;
  win.document.createElement = makeEl;
  win.document.head = makeEl('head');
  win.document.body = makeEl('body');
  win.document.documentElement = makeEl('html');
  win.document.addEventListener = () => {};
  win.document.querySelector = () => null;
  win.document.querySelectorAll = () => [];
  win.addEventListener = () => {};
  win.localStorage = { _m: new Map(), getItem(k) { return this._m.get(k) || null; }, setItem(k, v) { this._m.set(k, String(v)); } };

  win.__LARK_INLINE_EMOJI_START__();
  const api = win.__LARK_INLINE_EMOJI__;
  assert.equal(api.version, '0.2.0');
  assert.equal(typeof api.open, 'function');
  assert.equal(typeof api.close, 'function');
  assert.equal(typeof api.insertInlineEmoji, 'function');

  // Apply live data with 2 catalogs
  api.applyBundleData({
    favorites: [{ key: '100', label: 'A', imageKey: 'v2_a' }],
    catalogs: [
      { id: 'c1', name: 'Inline', kind: 'inline', groups: [{ id: 'g1', name: 'G1', count: 1 }], items: [['100', 'A', 'v2_a', 0]] },
      { id: 'c2', name: 'Stickers', kind: 'sticker-image', cdnBase: 'https://cdn.example.com/', groups: [{ id: 'g2', name: 'G2', count: 1 }], items: [['v2_b', 'B', 0]] },
    ],
  }, 'live:1', true);
  assert.equal(api.liveLoaded, true);
  assert.equal(api.catalogsCount, 2);
  assert.equal(api.totalCatalogItems, 2);

  // Late embedded bundle (only 1 catalog) must NOT overwrite live catalogs
  api.applyBundleData({
    favorites: [{ key: '100', label: 'A', imageKey: 'v2_a' }],
    catalogs: [
      { id: 'c1', name: 'Inline', kind: 'inline', groups: [{ id: 'g1', name: 'G1', count: 1 }], items: [['100', 'A', 'v2_a', 0]] },
    ],
  }, 'embedded:late', false);
  assert.equal(api.catalogsCount, 2);
  assert.equal(api.totalCatalogItems, 2);
  assert.equal(typeof api.open, 'function');
});
