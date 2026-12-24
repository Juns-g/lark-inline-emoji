import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'src', 'inline-emoji.js'), 'utf8');

function loadPluginInSandbox(overrides = {}) {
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
    ...overrides,
    window: null,
  };
  sandbox.window = sandbox;
  sandbox.__LARK_INLINE_EMOJI_TEST__ = true;
  vm.runInNewContext(SOURCE, sandbox, { filename: 'src/inline-emoji.js' });
  return { utils: sandbox.__LARK_INLINE_EMOJI_UTILS__, sandbox, storage };
}

const plain = (value) => JSON.parse(JSON.stringify(value));
const inlinePack = {
  id: 'cats', name: 'Cats', kind: 'inline',
  groups: [{ id: 'thinking', name: 'Thinking', items: [{ key: '7000000000000000001', label: '思考猫' }] }],
};

test('smart import handles TSV, Markdown, quoted CSV, assignments and legacy keys', () => {
  const { utils } = loadPluginInSandbox();
  const result = plain(utils.parseEmojiImportInput([
    '名称\tkey\timageKey', '凝视\tDULLSTARE\temoji_dullstare.png',
    '| 名称 | Key | imageKey |', '| --- | --- | --- |', '| 思考猫 | 7000000000000000001 | v3_0000_x |',
    'WAVE,"Hello, cat",img_wave', 'ZAP=闪电|emoji_zap.png', 'DULLSTARE v2_sticker, SMILE',
  ].join('\n')));
  assert.deepEqual(result, { inlineItems: [
    { key: 'DULLSTARE', label: '凝视', imageKey: 'emoji_dullstare.png' },
    { key: '7000000000000000001', label: '思考猫', imageKey: 'v3_0000_x' },
    { key: 'WAVE', label: 'Hello, cat', imageKey: 'img_wave' },
    { key: 'ZAP', label: '闪电', imageKey: 'emoji_zap.png' },
    { key: 'SMILE', label: 'SMILE', imageKey: '' },
  ], imageKeys: ['v2_sticker'], catalog: null });
  assert.equal(utils.parseEmojiImportInput('label\tkey\nCAT\tWAVE').inlineItems[0].key, 'WAVE');
  assert.equal(utils.parseEmojiImportInput('key,label\nWAVE,Cat').inlineItems[0].label, 'Cat');
  assert.equal(utils.parseEmojiImportInput('名称 | key\n--- | ---\n凝视 | DULLSTARE').inlineItems[0].label, '凝视');
  const legacyKeys = utils.parseEmojiImportInput('DULLSTARE,wave,emoji_cat.png');
  assert.deepEqual(plain(legacyKeys.inlineItems.map((item) => item.key)), ['DULLSTARE', 'wave']);
  assert.deepEqual(plain(legacyKeys.imageKeys), ['emoji_cat.png']);
});

test('JSON imports distinguish favorite exports, full catalogs and legacy sticker packs', () => {
  const { utils } = loadPluginInSandbox();
  const favs = utils.parseEmojiImportInput('{"items":[{"key":"WAVE","label":"Hi"},{"key":"v3_sticker"}]}');
  assert.equal(favs.inlineItems[0].label, 'Hi');
  assert.deepEqual(plain(favs.imageKeys), ['v3_sticker']);
  assert.equal(favs.catalog, null);
  assert.equal(utils.parseEmojiImportInput('[{"key":"WAVE"}]').inlineItems[0].key, 'WAVE');
  const cat = utils.parseEmojiImportInput(JSON.stringify(inlinePack));
  assert.equal(cat.catalog.groups[0].count, 1);
  assert.equal(cat.inlineItems[0].key, '7000000000000000001');
  const legacy = utils.parseEmojiImportInput(JSON.stringify({ emojiData: [{ setId: 'animals', emojis: [
    { text: '[Cat]', imageKey: 'v2_cat' }, { text: 'Dog', imageKey: 'emoji_dog.png' },
  ] }] }));
  assert.deepEqual(plain(legacy.inlineItems), []);
  assert.deepEqual(plain(legacy.imageKeys), ['v2_cat', 'emoji_dog.png']);
  assert.equal(legacy.catalog.kind, 'sticker-image');
  assert.equal(legacy.catalog.items[0].label, 'Cat');
  assert.match(legacy.catalog.cdnBase, /^https:\/\//);
  assert.match(legacy.catalog.reactionCdnBase, /^https:\/\//);
  assert.equal(utils.parseEmojiImportInput('{"items":broken}').inlineItems.length, 0);
});

test('registry resolves relative URLs, excludes unsafe targets and wraps standalone packs', () => {
  const { utils } = loadPluginInSandbox();
  const url = 'https://market.example.com/v1/registry.json';
  const result = utils.parseMarketRegistry({ v: 1, id: 'main', name: 'Main', packs: [
    { id: 'cats', name: 'Cats', kind: 'inline', scope: 'tenant', packUrl: '../packs/cats.json', coverUrl: '../cat.png' },
    { id: 'bad', name: 'Bad', packUrl: 'http://market.example.com/bad.json' },
    { id: 'js', name: 'Bad', packUrl: 'javascript:alert(1)' },
  ] }, url);
  assert.equal(result.packs.length, 1);
  assert.equal(result.packs[0].packUrl, 'https://market.example.com/packs/cats.json');
  assert.equal(result.packs[0].coverUrl, 'https://market.example.com/cat.png');
  assert.equal(result.packs[0].scope, 'tenant');
  assert.equal(utils.resolvePackUrl('file:///private/catalog.json', url), '');
  assert.equal(utils.resolvePackUrl('https://user:pass@market.example.com/x', url), '');
  assert.equal(utils.parseMarketRegistry({ v: 2, packs: [] }, url), null);
  assert.equal(utils.parseMarketRegistry(inlinePack, url).packs[0].catalog.items.length, 1);
  const legacy = { emojiData: [{ emojis: [{ imageKey: 'emoji_cat.png' }] }] };
  assert.equal(utils.parseMarketRegistry(legacy, url).packs[0].catalog.kind, 'sticker-image');
  assert.equal(utils.normalizeRemoteCatalog({ ...inlinePack, groups: [], items: [['WAVE', 'Hi', '', 0]] }).items[0].key, 'WAVE');
});

const publicMarket = 'https://cdn.jsdelivr.net/gh/Juns-g/lark-inline-emoji-market@main/registry.json';
const publicFallback = 'https://raw.githubusercontent.com/Juns-g/lark-inline-emoji-market/main/registry.json';
const marketUrl = 'https://market.example.com/v1/registry.json';
const packUrl = 'https://market.example.com/packs/cats.json';
const registry = { v: 1, id: 'main', name: 'Examples', packs: [
  { id: 'cats', name: 'Cats <b>literal</b>', description: 'Curious cats', tags: ['thinking'], kind: 'inline',
    version: '1', count: 1, scope: 'tenant', packUrl: '../packs/cats.json' },
] };

function fakeNode(tag, attrs = {}, text = '') {
  const classes = new Set();
  return {
    tagName: tag.toUpperCase(), attrs, textContent: text, children: [], events: {}, style: {}, value: '',
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
    set innerHTML(value) { this.markup = value; this.children = []; },
    setAttribute(key, value) { this.attrs[key] = value; },
    getAttribute(key) { return this.attrs[key] ?? null; },
    appendChild(child) { this.children.push(child); },
    addEventListener(type, handler) { this.events[type] = handler; },
    querySelector() { return null; },
    setRangeText(value, start = 0, end = 0) { this.value = this.value.slice(0, start) + value + this.value.slice(end); },
  };
}

function startPlugin(overrides = {}, template) {
  const ctx = loadPluginInSandbox({ setTimeout: () => 0, ...overrides });
  const doc = ctx.sandbox.document;
  doc.createElement = (tag) => tag === 'template' && template ? template : fakeNode(tag);
  doc.head = fakeNode('head');
  doc.body = fakeNode('body');
  doc.documentElement = fakeNode('html');
  doc.getElementById = (id) => findNode(doc.body, (node) => node.id === id) || findNode(doc.head, (node) => node.id === id);
  ctx.sandbox.__LARK_INLINE_EMOJI_START__();
  const api = ctx.sandbox.__LARK_INLINE_EMOJI__;
  api.open();
  return { ...ctx, api, panel: doc.body.children[0].children[1], toast: doc.body.children[0].children[3] };
}

function findNode(root, match) {
  if (match(root)) return root;
  for (const child of root.children) {
    const found = findNode(child, match);
    if (found) return found;
  }
}

const event = { preventDefault() {}, stopPropagation() {} };
const button = (panel, label) => findNode(panel, (node) => node.tagName === 'BUTTON' && node.textContent === label);
const click = (panel, label) => button(panel, label).events.click(event);
const flush = () => new Promise((resolve) => setImmediate(resolve));
const response = (url, data) => ({ ok: true, url, text: async () => JSON.stringify(data) });

test('clipboard HTML extracts all supported attributes and safely imports lines via the textarea', () => {
  const attrs = ['data-lark-emoji-key', 'data-emotion-key', 'data-emoji-key', 'data-emoji', 'data-emotion'];
  const html = attrs.map((attr, i) => `<img ${attr}="KEY${i}" alt="[Label ${i}]">`).join('');
  const fixture = attrs.map((attr, i) => fakeNode('img', { [attr]: 'KEY' + i, alt: '[Label ' + i + ']' }));
  fixture[0].attrs.src = 'native-resource://sdk/image?key=v3_cat#ignore';
  fixture[1].attrs.src = 'https://cdn.example.com/emoji_dog.png?v=1';
  fixture[2].attrs['aria-label'] = '[More | info]';
  fixture.push(fakeNode('span', { 'data-emoji': 'KEY0' }, '[duplicate]'));
  fixture.push(fakeNode('img', { 'data-emotion': 'v3_sticker' }));
  const template = fakeNode('template');
  template.content = { querySelectorAll(selector) {
    assert.equal(selector, attrs.map((attr) => `[${attr}]`).join(','));
    assert.equal(template.markup, html);
    return fixture;
  } };
  const { panel, api, utils } = startPlugin({}, template);
  assert.deepEqual(plain(utils.parseEmojiImportInput(html).inlineItems.map((item) => item.key)), ['KEY0', 'KEY1', 'KEY2', 'KEY3', 'KEY4']);
  click(panel, '+ 导入');
  const area = findNode(panel, (n) => n.tagName === 'TEXTAREA');
  area.events.paste({ ...event, clipboardData: { getData(type) { assert.equal(type, 'text/html'); return html; } } });
  assert.match(area.value, /KEY0="Label 0"\|v3_cat\nKEY1="Label 1"\|emoji_dog\.png/);
  assert.ok(findNode(panel, (node) => node.textContent.includes('已从剪贴板文档识别 5 个')));
  findNode(panel, (node) => node.tagName === 'FORM').events.submit(event);
  assert.equal(api.state.favorites.length, 5);
  assert.equal(api.state.favorites[2].label, 'More | info');
});

test('market browse uses public fallback, refresh and lazy preview; sends before install and restores installed packs offline', async () => {
  const requests = [];
  const commands = [];
  const shared = new Map([['lark_inline_emoji_markets_v1', JSON.stringify([{ url: marketUrl, name: 'Custom name' }])]]);
  const localStorage = { getItem: (k) => shared.get(k), setItem: (k, v) => shared.set(k, v), removeItem: (k) => shared.delete(k) };
  const ctx = startPlugin({ localStorage, __LARK_INLINE_EMOJI_MARKETS__: [{ url: marketUrl }, { url: 'http://market.example.com/unsafe' }],
    fetch: async (url, options) => {
      requests.push([url, options.cache]);
      assert.equal(options.credentials, 'omit');
      assert.equal(options.redirect, 'follow');
      if (url === publicMarket) throw new TypeError('Failed to fetch');
      if (url === publicFallback) return response(url, { v: 1, id: 'public', name: 'Public', packs: [] });
      return response(url, url === packUrl ? inlinePack : registry);
    } });
  const { api, panel } = ctx;
  assert.equal(requests.length, 0);
  assert.equal(api.state.markets.length, 2);
  assert.equal(api.state.markets[1].name, 'Custom name');
  click(panel, '市场');
  await flush();
  assert.deepEqual(requests.map(([url]) => url).sort(), [publicMarket, publicFallback, marketUrl].sort());
  click(panel, '刷新');
  await flush();
  assert.ok(requests.some(([url, cache]) => url === marketUrl && cache === 'reload'));
  const search = findNode(panel, (node) => node.className === 'lie-search');
  search.value = 'thinking';
  search.events.input();
  assert.ok(findNode(panel, (node) => node.textContent === registry.packs[0].name && !node.markup));
  click(panel, '预览/发送');
  assert.ok(findNode(panel, (node) => node.textContent === '正在加载词库…'));
  await flush();
  api.state.lastEditor = { execCommand: (...args) => commands.push(args) };
  findNode(panel, (node) => node.className === 'lie-pick').events.click(event);
  assert.deepEqual(plain(commands), [['emoji', { text: '[思考猫]', key: '7000000000000000001', larkEmojiKey: '7000000000000000001' }]]);
  assert.equal(api.state.catalogs.length, 0);
  click(panel, '☆');
  assert.equal(api.state.favorites.length, 1);
  await click(panel, '安装');
  assert.equal(api.state.catalogs[0]._marketInstalled, true);
  api.applyBundleData({ markets: [], catalogs: [
    { id: 'cats', name: 'Local wins', items: [['LOCAL', 'Local', '', 0]] },
  ] }, 'live:1', true);
  assert.equal(api.state.catalogs.length, 1);
  assert.equal(api.state.catalogs[0].name, 'Local wins');
  api.applyBundleData({ catalogs: [] }, 'live:2', true);
  click(panel, '← 返回市场');
  click(panel, '预览/发送');
  await flush();
  assert.equal(requests.filter(([url]) => url === packUrl).length, 1);
  const offline = startPlugin({ localStorage, fetch: () => { assert.fail('offline cache should avoid fetch'); } });
  await flush();
  assert.equal(offline.api.state.catalogs[0]._marketInstalled, true);
  click(offline.panel, '市场');
  await flush();
  await click(offline.panel, '已装');
  assert.equal(offline.api.state.catalogs.length, 0);
});

test('subscription validates HTTPS, rejects non-JSON and CORS errors, and saves/removes direct packs without restart', async () => {
  const visited = [];
  const copied = [];
  const { api, panel, toast, storage } = startPlugin({ navigator: { clipboard: { writeText: async (url) => copied.push(url) } },
    fetch: async (url) => {
      visited.push(url);
      if (url.endsWith('/blocked')) throw new TypeError('CORS');
      if (url.endsWith('/script')) return { ok: true, url, text: async () => 'window.codeWasExecuted = true' };
      if (url === publicMarket) return response(url, { v: 1, id: 'empty', name: 'Empty', packs: [] });
      return response(url, inlinePack);
    } });
  click(panel, '市场');
  await flush();
  click(panel, '+ 订阅链接');
  async function subscribe(url) {
    const field = findNode(panel, (node) => node.getAttribute('aria-label') === '市场或词库链接');
    field.value = url;
    field.events.input();
    await findNode(panel, (node) => node.tagName === 'FORM').events.submit(event);
  }
  await subscribe('http://market.example.com/catalog');
  assert.match(toast.textContent, /HTTPS/);
  assert.equal(visited.length, 1);
  await subscribe('https://market.example.com/script');
  assert.match(toast.textContent, /JSON/);
  await subscribe('https://market.example.com/blocked');
  assert.match(toast.textContent, /CORS/);
  assert.equal(storage.has('lark_inline_emoji_markets_v1'), false);
  await subscribe(packUrl);
  assert.equal(api.state.activeMarket, packUrl);
  assert.deepEqual(JSON.parse(storage.get('lark_inline_emoji_markets_v1')), [{ url: packUrl, name: 'Cats' }]);
  click(panel, '预览/发送');
  await flush();
  assert.equal(visited.filter((url) => url === packUrl).length, 1);
  click(panel, '← 返回市场');
  await findNode(panel, (node) => node.getAttribute('aria-label') === '复制 Cats 链接').events.click(event);
  assert.deepEqual(copied, [packUrl]);
  findNode(panel, (node) => node.getAttribute('aria-label') === '移除 Cats').events.click(event);
  assert.equal(api.state.markets.length, 1);
  assert.deepEqual(JSON.parse(storage.get('lark_inline_emoji_markets_v1')), []);
});

test('IndexedDB stores registries, packs and local imports; blocked storage falls back to memory', async () => {
  const stores = new Map();
  const db = {
    createObjectStore: (name) => stores.set(name, new Map()),
    transaction(name) {
      const data = stores.get(name);
      function request(result) { queueMicrotask(() => tx.oncomplete()); return { result }; }
      const tx = { objectStore: () => ({ get: (key) => request(data.get(key)), put: (value, key) => { data.set(key, value); return request(key); } }) };
      return tx;
    },
  };
  const indexedDB = { open(name, version) {
    assert.equal(name, 'lark-inline-emoji-cache-v1');
    assert.equal(version, 1);
    const req = { result: db };
    queueMicrotask(() => { if (!stores.size) req.onupgradeneeded(); req.onsuccess(); });
    return req;
  } };
  const unavailable = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  const ctx = startPlugin({ indexedDB, localStorage: unavailable, __LARK_INLINE_EMOJI_MARKETS__: [{ url: marketUrl }],
    fetch: async (url) => response(url, url === packUrl ? inlinePack : url === marketUrl ? registry : { v: 1, id: 'empty', name: 'Empty', packs: [] }) });
  click(ctx.panel, '市场');
  await flush();
  await click(ctx.panel, '安装');
  assert.equal(stores.get('packs').size, 3);
  assert.equal(stores.get('installed').get('catalogs')[0]._marketInstalled, true);
  const reopened = startPlugin({ indexedDB, localStorage: unavailable });
  await flush();
  assert.equal(reopened.api.state.catalogs[0].id, 'cats');
  const memory = startPlugin({ localStorage: unavailable, indexedDB: { open() { throw new Error('blocked'); } } });
  click(memory.panel, '+ 导入');
  const area = findNode(memory.panel, (node) => node.tagName === 'TEXTAREA');
  area.value = JSON.stringify(inlinePack);
  area.events.input();
  await click(memory.panel, '导入为本地词库');
  assert.equal(memory.api.state.catalogs[0]._marketInstalled, false);
  assert.equal(memory.api.state.view, 'catalog');
  await click(memory.panel, '卸载词库');
  assert.equal(memory.api.state.catalogs.length, 0);
});

test('legacy sticker preview keeps the four-column grid and copies PNG without installing', async () => {
  const url = 'https://market.example.com/stickers.json';
  const json = { emojiData: [{ setId: 'cats', emojis: [{ text: 'Cat', imageKey: 'v2_cat' }] },
    { setId: 'dogs', emojis: [{ text: 'Dog', imageKey: 'emoji_dog.png' }] }],
    cdnBase: 'https://cdn.example.com/stickers/', reactionCdnBase: 'https://cdn.example.com/reactions/' };
  const png = { type: 'image/png' };
  const clipboard = [];
  const ctx = startPlugin({ __LARK_INLINE_EMOJI_MARKETS__: [{ url }],
    ClipboardItem: function (items) { this.items = items; },
    navigator: { clipboard: { write: async (items) => clipboard.push(...items) } },
    fetch: async (input) => {
      if (input === url) return response(input, json);
      if (input === publicMarket) return response(input, { v: 1, id: 'empty', name: 'Empty', packs: [] });
      assert.equal(input, 'https://cdn.example.com/reactions/emoji_dog.png');
      return { ok: true, blob: async () => png };
    } });
  click(ctx.panel, '市场');
  await flush();
  click(ctx.panel, '预览/发送');
  await flush();
  assert.ok(findNode(ctx.panel, (node) => node.className === 'lie-grid lie-grid--stickers'));
  click(ctx.panel, 'Dog');
  findNode(ctx.panel, (node) => node.className === 'lie-sticker').events.click(event);
  await flush();
  assert.equal(clipboard[0].items['image/png'], png);
  assert.equal(ctx.api.state.catalogs.length, 0);
});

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

  const inlineMarketUrls = utils.resolveImageUrls(
    { key: '7000000000000000001', label: 'ThinkCat', imageKey: 'v3_0000_a' },
    { kind: 'inline', cdnBase: 'https://cdn.example.com/static/', reactionCdnBase: 'https://cdn.example.com/reaction/' }
  );
  assert.equal(inlineMarketUrls.primary, 'native-resource://sdk/image?key=v3_0000_a');
  assert.equal(inlineMarketUrls.fallback, 'https://cdn.example.com/static/v3_0000_a');

  const favFallbackUrls = utils.resolveImageUrls(
    { key: '7000000000000000001', label: 'ThinkCat', imageKey: 'v3_0000_a' },
    null
  );
  assert.equal(favFallbackUrls.fallback, 'https://s3-imfile.feishucdn.com/static-resource/v1/v3_0000_a');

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
  assert.equal(api.version, '0.3.2');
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

test('tenant market packs probe Feishu SDK permissions, fail closed without permission, and retry after transient errors', async () => {
  const gatedRegistry = {
    v: 1,
    id: 'mixed',
    name: 'Mixed Market',
    packs: [
      { id: 'pub', name: 'Public Pack', kind: 'inline', scope: 'public', count: 2, packUrl: 'packs/pub.json' },
      { id: 'ten-ok', name: 'Permitted Tenant Pack', kind: 'inline', scope: 'tenant', probeKeys: ['7000000000000000101'], count: 9, packUrl: 'packs/ten-ok.json' },
      { id: 'ten-no', name: 'Other Tenant Pack', kind: 'inline', scope: 'tenant', probeKeys: ['7000000000000000999'], count: 5, packUrl: 'packs/ten-no.json' },
    ],
  };
  const fetchMock = async (url) => response(url, gatedRegistry);

  // 1. Permitted tenant: LarkAPI.transport.callSdkApi returns permitted key -> unlocks ten-ok, hides ten-no
  const calls = [];
  const permitted = startPlugin({
    fetch: fetchMock,
    LarkAPI: {
      transport: {
        callSdkApi: async (cmd, payload) => {
          calls.push([cmd, payload]);
          return { data: { emojis: { '7000000000000000101': { imageKey: 'v3_ok', text: 'TenantCat' } } } };
        },
      },
    },
  });
  // Empty favorites CTA navigates straight to market
  click(permitted.panel, '去表情包市场挑表情');
  await flush();
  await flush();
  assert.equal(calls.length, 1);
  assert.match(calls[0][0], /^4140\|im\.v1\.GetEmojisRequest/);
  assert.deepEqual(plain(calls[0][1].triggerKeys), ['7000000000000000101', '7000000000000000999']);
  assert.ok(findNode(permitted.panel, (n) => n.textContent === 'Public Pack'));
  assert.ok(findNode(permitted.panel, (n) => n.textContent === 'Permitted Tenant Pack'));
  assert.ok(findNode(permitted.panel, (n) => n.textContent === '本租户可用'));
  assert.equal(findNode(permitted.panel, (n) => n.textContent === 'Other Tenant Pack'), undefined);

  // 2. External tenant (no matching keys) or absent LarkAPI -> hides both tenant packs, keeps public pack
  const external = startPlugin({
    fetch: fetchMock,
    LarkAPI: { transport: { callSdkApi: async () => ({ data: { emojis: {} } }) } },
  });
  click(external.panel, '市场');
  await flush();
  await flush();
  assert.ok(findNode(external.panel, (n) => n.textContent === 'Public Pack'));
  assert.equal(findNode(external.panel, (n) => n.textContent === 'Permitted Tenant Pack'), undefined);
  assert.equal(findNode(external.panel, (n) => n.textContent === 'Other Tenant Pack'), undefined);

  // 3. Transient SDK error must NOT permanently cache false -> refresh retries and unlocks
  let attempt = 0;
  const flaky = startPlugin({
    fetch: fetchMock,
    LarkAPI: {
      transport: {
        callSdkApi: async () => {
          attempt += 1;
          if (attempt === 1) throw new Error('sdk warming up');
          return { data: { emojis: { '7000000000000000101': { imageKey: 'v3_ok' } } } };
        },
      },
    },
  });
  click(flaky.panel, '市场');
  await flush();
  await flush();
  assert.equal(findNode(flaky.panel, (n) => n.textContent === 'Permitted Tenant Pack'), undefined);
  assert.equal(flaky.api.lastProbeError, 'sdk warming up');
  click(flaky.panel, '刷新');
  await flush();
  await flush();
  assert.ok(findNode(flaky.panel, (n) => n.textContent === 'Permitted Tenant Pack'));
});

test('extractEmojiFromElement and importHtml handle Feishu .larkw-emoji__wrapper sibling img DOM', () => {
  const { utils } = loadPluginInSandbox();
  assert.equal(typeof utils.extractEmojiFromElement, 'function');

  // Exact Feishu chat message DOM: <span id="key" class="larkw-emoji__wrapper"><img src=".../v3_..." /><span class="larkw-emoji__copy" data-lark-emoji-key="key">[WidePill]</span></span>
  const wrapper = fakeNode('span', { id: '7000000000000000099', class: 'larkw-emoji__wrapper' });
  const img = fakeNode('img', {
    class: 'larkw-emoji__img',
    alt: 'WidePill',
    src: 'https://s3-imfile.feishucdn.com/static-resource/v1/v3_0000_wide',
  });
  const copy = fakeNode('span', {
    class: 'larkw-emoji__copy',
    'data-lark-emoji-key': '7000000000000000099',
  }, '[WidePill]');
  img.parentElement = wrapper;
  copy.parentElement = wrapper;
  wrapper.children.push(img, copy);
  wrapper.querySelector = (sel) => (sel === 'img' ? img : sel === '[data-lark-emoji-key]' ? copy : null);
  img.closest = (sel) => (sel.includes('.larkw-emoji__wrapper') ? wrapper : null);
  copy.closest = (sel) => (sel.includes('[data-lark-emoji-key]') ? copy : sel.includes('.larkw-emoji__wrapper') ? wrapper : null);

  // Right-click directly on <img>
  const fromImg = utils.extractEmojiFromElement(img);
  assert.deepEqual(plain(fromImg), {
    key: '7000000000000000099',
    label: 'WidePill',
    imageKey: 'v3_0000_wide',
  });

  // Right-click on sibling .larkw-emoji__copy
  const fromCopy = utils.extractEmojiFromElement(copy);
  assert.deepEqual(plain(fromCopy), {
    key: '7000000000000000099',
    label: 'WidePill',
    imageKey: 'v3_0000_wide',
  });

  // Clipboard HTML paste where <img> is sibling of [data-lark-emoji-key]
  const template = fakeNode('template');
  template.content = { querySelectorAll: () => [copy] };
  const ctx = startPlugin({}, template);
  const pasted = ctx.utils.parseEmojiImportInput('', '<span class="larkw-emoji__wrapper"><img src="https://s3-imfile.feishucdn.com/static-resource/v1/v3_0000_wide"><span data-lark-emoji-key="7000000000000000099">[WidePill]</span></span>');
  assert.equal(pasted.inlineItems[0].imageKey, 'v3_0000_wide');
});

test('favorites missing imageKey auto-backfill via Feishu SDK GetEmojisRequest and persist', async () => {
  const calls = [];
  const seeded = JSON.stringify([{ key: '7000000000000000099', label: '7000000000000000099', imageKey: '', addedAt: 1 }]);
  const storage = new Map([['lark_inline_emoji_favorites_v1', seeded]]);
  const localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };
  const ctx = startPlugin({
    localStorage,
    LarkAPI: {
      transport: {
        callSdkApi: async (cmd, payload) => {
          calls.push([cmd, payload]);
          return {
            data: {
              emojis: {
                '7000000000000000099': {
                  key: '7000000000000000099',
                  imageKey: 'v3_0000_wide',
                  text: 'WidePill',
                },
              },
            },
          };
        },
      },
    },
  });
  await flush();
  await flush();
  assert.equal(calls.length, 1);
  assert.match(calls[0][0], /^4140\|im\.v1\.GetEmojisRequest/);
  assert.deepEqual(plain(calls[0][1].triggerKeys), ['7000000000000000099']);
  assert.equal(ctx.api.state.favorites[0].imageKey, 'v3_0000_wide');
  assert.equal(ctx.api.state.favorites[0].label, 'WidePill');
  const persisted = JSON.parse(storage.get('lark_inline_emoji_favorites_v1'));
  assert.equal(persisted[0].imageKey, 'v3_0000_wide');
  const imgNode = findNode(ctx.panel, (n) => n.tagName === 'IMG');
  assert.ok(imgNode, 'backfilled favorite should render <img> instead of .lie-fallback text');
  assert.equal(imgNode.src, 'native-resource://sdk/image?key=v3_0000_wide');
});

test('computeOverlayRect clamps overflowing native panel into viewport and openOverlay brings portal above lark-emoji-kit', () => {
  const { utils } = loadPluginInSandbox();
  assert.equal(typeof utils.computeOverlayRect, 'function');

  // Native panel pushed above viewport (top < 0) and overflowing right/bottom edges
  const clamped = utils.computeOverlayRect(
    { left: 980, top: -48, width: 380, height: 920 },
    null,
    { width: 1280, height: 800 }
  );
  assert.ok(clamped.top >= 8, `top must be >= 8, got ${clamped.top}`);
  assert.ok(clamped.left >= 8, `left must be >= 8, got ${clamped.left}`);
  assert.ok(clamped.left + clamped.width <= 1280 - 8, 'right edge must stay inside viewport');
  assert.ok(clamped.top + clamped.height <= 800 - 8, 'bottom edge must stay inside viewport');

  // Portal z-order: #lark-emoji-kit-portal appended AFTER #lark-inline-emoji-portal
  const ctx = loadPluginInSandbox({ setTimeout: () => 0, innerWidth: 1280, innerHeight: 800 });
  const doc = ctx.sandbox.document;
  function makeDomNode(tag) {
    const n = fakeNode(tag);
    n.parentNode = null;
    n.appendChild = function (child) {
      if (child.parentNode) {
        const idx = child.parentNode.children.indexOf(child);
        if (idx >= 0) child.parentNode.children.splice(idx, 1);
      }
      child.parentNode = this;
      this.children.push(child);
      return child;
    };
    Object.defineProperty(n, 'nextSibling', {
      get() {
        if (!this.parentNode) return null;
        const idx = this.parentNode.children.indexOf(this);
        return idx >= 0 && idx + 1 < this.parentNode.children.length ? this.parentNode.children[idx + 1] : null;
      },
    });
    n.contains = function (target) {
      if (this === target) return true;
      return this.children.some((c) => c.contains && c.contains(target));
    };
    return n;
  }
  doc.createElement = makeDomNode;
  doc.head = makeDomNode('head');
  doc.body = makeDomNode('body');
  doc.documentElement = makeDomNode('html');
  doc.getElementById = (id) => findNode(doc.body, (node) => node.id === id) || findNode(doc.head, (node) => node.id === id);
  ctx.sandbox.__LARK_INLINE_EMOJI_START__();
  const liePortal = doc.body.children.find((c) => c.id === 'lark-inline-emoji-portal');
  const lekPortal = makeDomNode('div');
  lekPortal.id = 'lark-emoji-kit-portal';
  doc.body.appendChild(lekPortal);
  assert.equal(doc.body.children[doc.body.children.length - 1].id, 'lark-emoji-kit-portal');

  ctx.sandbox.__LARK_INLINE_EMOJI__.open();
  assert.equal(doc.body.children[doc.body.children.length - 1], liePortal, 'opening overlay must bring #lark-inline-emoji-portal above #lark-emoji-kit-portal');

  // CSS allows wide aspect ratio emojis without fixed 34x34 squish
  const styleEl = findNode(doc.head, (n) => n.id === 'lark-inline-emoji-style');
  assert.match(styleEl.textContent, /\.lie-media img\{[^}]*width:auto;max-width:100%;object-fit:contain/);
});

test('broken image falls back from native-resource to CDN and finally to text span', () => {
  const storage = new Map([
    ['lark_inline_emoji_favorites_v1', JSON.stringify([{ key: '7000000000000000099', label: 'WidePill', imageKey: 'v3_0000_broken', addedAt: 1 }])],
  ]);
  const localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };
  const ctx = loadPluginInSandbox({ setTimeout: () => 0, localStorage });
  const doc = ctx.sandbox.document;
  function makeNode(tag) {
    const n = fakeNode(tag);
    n.parentNode = null;
    n.appendChild = function (c) { c.parentNode = this; this.children.push(c); return c; };
    n.replaceChild = function (next, prev) {
      const idx = this.children.indexOf(prev);
      if (idx >= 0) { next.parentNode = this; this.children[idx] = next; }
      return prev;
    };
    return n;
  }
  doc.createElement = makeNode;
  doc.head = makeNode('head');
  doc.body = makeNode('body');
  doc.documentElement = makeNode('html');
  doc.getElementById = (id) => findNode(doc.body, (node) => node.id === id) || findNode(doc.head, (node) => node.id === id);
  ctx.sandbox.__LARK_INLINE_EMOJI_START__();
  ctx.sandbox.__LARK_INLINE_EMOJI__.open();
  const panel = doc.body.children[0].children[1];
  const img = findNode(panel, (n) => n.tagName === 'IMG');
  assert.equal(img.src, 'native-resource://sdk/image?key=v3_0000_broken');
  // 1st error switches to CDN fallback
  img.onerror();
  assert.equal(img.src, 'https://s3-imfile.feishucdn.com/static-resource/v1/v3_0000_broken');
  // 2nd error replaces broken <img> with .lie-fallback text span
  img.onerror();
  assert.equal(findNode(panel, (n) => n.tagName === 'IMG'), undefined);
  const fb = findNode(panel, (n) => n.className === 'lie-fallback');
  assert.equal(fb.textContent, 'WidePill');
});
