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
  return { utils: sandbox.__LARK_INLINE_EMOJI_UTILS__, sandbox, storage, listeners };
}

const plain = (value) => JSON.parse(JSON.stringify(value));
const overlapArea = (a, b) => Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left)) *
  Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top));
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
  const node = {
    tagName: tag.toUpperCase(), attrs, textContent: text, children: [], events: {}, style: {}, value: '', parentNode: null,
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) || !!node.className?.split(' ').includes(c) },
    set innerHTML(value) {
      this.markup = value;
      this.children.forEach((child) => { child.parentNode = null; });
      this.children = [];
    },
    setAttribute(key, value) { this.attrs[key] = value; },
    removeAttribute(key) { delete this.attrs[key]; if (key === 'src') this.src = ''; },
    getAttribute(key) { return this.attrs[key] ?? null; },
    appendChild(child) { child.parentNode = this; this.children.push(child); },
    insertBefore(child) { child.parentNode = this; this.children.unshift(child); },
    replaceChild(next, prev) {
      const index = this.children.indexOf(prev);
      assert.notEqual(index, -1);
      prev.parentNode = null;
      next.parentNode = this;
      this.children[index] = next;
      return prev;
    },
    contains(target) { return this === target || this.children.some((child) => child.contains(target)); },
    addEventListener(type, handler) { this.events[type] = handler; },
    querySelector(selector) {
      const [first, rest] = selector.split(' ');
      const found = findNode(this, (n) => first.startsWith('.') ? n.className?.split(' ').includes(first.slice(1)) : n.tagName === first.toUpperCase());
      return rest && found ? found.querySelector(rest) : found;
    },
    click() { this.events.click?.(event); },
    scrollIntoView(options) { this.revealed = options; },
    setRangeText(value, start = 0, end = 0) { this.value = this.value.slice(0, start) + value + this.value.slice(end); },
  };
  return node;
}

function startPlugin(overrides = {}, template) {
  const ctx = loadPluginInSandbox({ setTimeout: () => 0, ...overrides });
  const doc = ctx.sandbox.document;
  doc.createElement = (tag) => {
    if (tag === 'template' && template) return template;
    const node = fakeNode(tag);
    node.focus = () => { doc.activeElement = node; node.events.focus?.(); };
    return node;
  };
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
  assert.equal(api.version, '0.4.1');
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

const FAV_KEY = 'lark_inline_emoji_favorites_v1';
const GROUP_KEY = 'lark_inline_emoji_groups_v1';
const RECENT_KEY = 'lark_inline_emoji_recent_v1';
const REMOTE_KEY = 'lark_inline_emoji_remote_preview_v1';
const collect = (node, match) => (match(node) ? [node] : []).concat(node.children.flatMap((child) => collect(child, match)));
const labels = (panel) => collect(panel, (n) => n.className === 'lie-label').map((n) => n.textContent);
const cells = (panel) => collect(panel, (n) => n.className === 'lie-cell');
const focused = (panel) => cells(panel).findIndex((n) => n.getAttribute('data-focused') === 'true');
const searchFor = (panel, value) => {
  const search = findNode(panel, (n) => n.className === 'lie-search');
  search.value = value;
  search.events.input();
};
const press = (ctx, key, options = {}) => {
  const result = { prevented: false, stopped: false };
  ctx.listeners.get('keydown')({ key, target: ctx.sandbox.document.activeElement,
    preventDefault() { result.prevented = true; }, stopPropagation() { result.stopped = true; }, ...options });
  assert.equal(result.prevented, result.stopped);
  return result.prevented;
};
function submitImport(panel, text, group = '') {
  click(panel, '+ 导入');
  const area = findNode(panel, (n) => n.tagName === 'TEXTAREA');
  area.value = text;
  area.events.input();
  findNode(panel, (n) => n.getAttribute('aria-label') === '目标分组').value = group;
  findNode(panel, (n) => n.className === 'lie-add-form lie-import-form').events.submit(event);
}

function submitGroupName(panel, name) {
  const form = findNode(panel, (n) => n.className === 'lie-add-form lie-group-form');
  const input = findNode(form, (n) => n.getAttribute('aria-label') === '分组名称');
  input.value = name;
  form.events.submit(event);
  return input;
}

const naiDirectory = [
  { name: '礼貌', items: [{ id: '7719483873306153521', name: '礼貌的开心', imageKey: 'v3_happy' }] },
  { name: 'ego meme', items: [{ id: '7719585957715923504', name: '已失去超能力', imageKey: 'v3_wide' }] },
];

test('favorite groups add, rename, assign, unassign, export, reload and delete without removing favorites', async () => {
  const old = [{ key: 'WAVE', label: '老收藏', addedAt: 17, imageKey: 'v3_wave', imageUrl: '' }];
  const shared = new Map([[FAV_KEY, JSON.stringify(old)]]);
  const localStorage = { getItem: (k) => shared.get(k), setItem: (k, v) => shared.set(k, v) };
  const copied = [];
  const ctx = startPlugin({ localStorage, navigator: { platform: 'MacIntel', clipboard: { writeText: async (v) => copied.push(v) } } });
  const { panel, api } = ctx;
  assert.deepEqual(plain(api.state.favorites), old);
  assert.deepEqual(JSON.parse(shared.get(FAV_KEY)), old);
  assert.equal(panel.style.width, '460px');
  function saveGroup(name) {
    const form = findNode(panel, (n) => n.className === 'lie-add-form lie-group-form');
    findNode(form, (n) => n.getAttribute('aria-label') === '分组名称').value = name;
    form.events.submit(event);
  }
  click(panel, '+ 新建分组');
  saveGroup('待改名');
  const id = api.state.favoriteGroupId;
  click(panel, '重命名');
  saveGroup('打工');
  assert.equal(api.state.favoriteGroupId, id);
  click(panel, '全部');
  click(panel, '管理');
  function membership(label, expected) {
    const select = findNode(panel, (n) => n.getAttribute('aria-label') === '调整「' + label + '」的分组');
    assert.ok(select.children.some((n) => n.textContent === expected));
    select.value = id;
    select.events.change();
  }
  membership('老收藏', '加入 打工');
  assert.ok(findNode(button(panel, '打工 (1)'), (n) => n.tagName === 'IMG'));
  membership('老收藏', '移出 打工');
  assert.equal(api.state.favorites.length, 1);
  membership('老收藏', '加入 打工');
  panel.querySelector('.lie-search').focus();
  assert.equal(press(ctx, '1', { metaKey: true }), true);
  assert.equal(api.state.favoriteGroupId, id);
  click(panel, '导出');
  await flush();
  assert.deepEqual(JSON.parse(copied[0]), { items: old, groups: [{ id, name: '打工', keys: ['WAVE'] }] });
  const reloaded = startPlugin({ localStorage });
  click(reloaded.panel, '打工 (1)');
  assert.deepEqual(labels(reloaded.panel), ['老收藏']);
  click(reloaded.panel, '删除分组');
  assert.deepEqual(JSON.parse(shared.get(GROUP_KEY)), []);
  assert.deepEqual(plain(reloaded.api.state.favorites), old);
  const restored = startPlugin();
  submitImport(restored.panel, copied[0]);
  assert.deepEqual(plain(restored.api.state.groups), [{ id, name: '打工', keys: ['WAVE'] }]);
  submitImport(restored.panel, 'SMILE=笑', '打工');
  assert.equal(restored.api.state.groups.length, 1);
  assert.deepEqual(plain(restored.api.state.groups[0].keys), ['WAVE', 'SMILE']);
  submitImport(restored.panel, '[{"key":"HI"}]', '新组');
  assert.deepEqual(labels(restored.panel), ['HI']);
  submitImport(restored.panel, '{"items":[{"key":"OK"}]}');
  assert.equal(restored.api.state.groups.some((g) => g.keys.includes('OK')), false);
});

test('bracketed group names survive create, rename, import and reload without conflating IDs', () => {
  const shared = new Map();
  const localStorage = { getItem: (key) => shared.get(key), setItem: (key, value) => shared.set(key, value) };
  const { api, panel } = startPlugin({ localStorage });
  for (const name of ['工作', '[工作]', '暂存']) {
    click(panel, '+ 新建分组');
    submitGroupName(panel, name);
  }
  const renamedId = api.state.favoriteGroupId;
  click(panel, '重命名');
  assert.doesNotThrow(() => submitGroupName(panel, '  [[工作]]  '));
  assert.equal(api.state.favoriteGroupId, renamedId);
  click(panel, '+ 新建分组');
  assert.doesNotThrow(() => submitGroupName(panel, '[[工作]]'));
  assert.equal(api.state.groups.length, 3);
  submitGroupName(panel, '临时');
  click(panel, '重命名');
  submitGroupName(panel, '长'.repeat(42));
  assert.equal(api.state.groups.at(-1).name, '长'.repeat(40));
  submitImport(panel, 'WAVE=挥手', ' [[工作]] ');
  const reloaded = startPlugin({ localStorage });
  assert.deepEqual(plain(reloaded.api.state.groups.map((g) => g.name)), ['工作', '[工作]', '[[工作]]', '长'.repeat(40)]);
  assert.deepEqual(plain(reloaded.api.state.groups[2]), { id: renamedId, name: '[[工作]]', keys: ['WAVE'] });
  const newest = startPlugin();
  click(newest.panel, '+ 新建分组');
  assert.doesNotThrow(() => submitGroupName(newest.panel, '[[工作]]'));
  assert.equal(newest.api.state.groups[0].name, '[[工作]]');
  const directory = ['工作', '[工作]', '[[工作]]'].map((name, i) => ({ name, items: [{ id: 'KEY' + i, name }] }));
  submitImport(newest.panel, JSON.stringify(directory));
  assert.deepEqual(plain(newest.api.state.groups.map((g) => [g.name, g.keys])),
    [['[[工作]]', ['KEY2']], ['工作', ['KEY0']], ['[工作]', ['KEY1']]]);
});

test('failed group writes leave create, rename, delete and assignment uncommitted and retain inputs', () => {
  const old = [{ id: 'keep', name: '保留', keys: [] }];
  const shared = new Map([[GROUP_KEY, JSON.stringify(old)], [FAV_KEY, JSON.stringify([{ key: 'WAVE', label: '挥手' }])]]);
  const localStorage = { getItem: (key) => shared.get(key), setItem(key, value) {
    if (key === GROUP_KEY) throw new Error('QuotaExceededError');
    shared.set(key, value);
  } };
  const { api, panel, toast } = startPlugin({ localStorage });
  const failed = () => {
    assert.equal(toast.textContent, '保存分组失败，请检查本地存储空间');
    assert.deepEqual(plain(api.state.groups), old);
    assert.deepEqual(JSON.parse(shared.get(GROUP_KEY)), old);
  };
  click(panel, '+ 新建分组');
  const draft = submitGroupName(panel, ' 新建草稿 ');
  failed();
  assert.equal(api.state.groupEdit.name, ' 新建草稿 ');
  assert.ok(panel.contains(draft));
  click(panel, '取消');
  click(panel, '保留 (0)');
  click(panel, '重命名');
  submitGroupName(panel, '重命名草稿');
  failed();
  assert.equal(api.state.groupEdit.name, '重命名草稿');
  click(panel, '取消');
  click(panel, '删除分组');
  failed();
  assert.equal(api.state.favoriteGroupId, 'keep');
  click(panel, '全部');
  click(panel, '管理');
  const membership = findNode(panel, (n) => n.className === 'lie-membership');
  membership.value = 'keep';
  membership.events.change();
  failed();
  assert.equal(membership.value, '');
  assert.equal(api.state.favorites[0].key, 'WAVE');
});

test('grouped imports retain original storage and retry the draft after either storage key rejects', () => {
  const groupedJson = '{"items":[{"key":"WAVE"}],"groups":[{"id":"work","name":"[[工作]]","keys":["WAVE"]}]}';
  for (const [failKey, input, target, hasGroups] of [
    [GROUP_KEY, 'WAVE=挥手', ' [[工作]] ', true],
    [FAV_KEY, groupedJson, '', true],
    [FAV_KEY, groupedJson, '', false],
  ]) {
    const oldGroups = hasGroups ? '[ { "id": "old", "name": "原分组", "keys": [] } ]' : null;
    const shared = new Map(oldGroups ? [[GROUP_KEY, oldGroups]] : []);
    let blocked = true;
    const localStorage = { getItem: (key) => shared.get(key) ?? null, removeItem: (key) => shared.delete(key), setItem(key, value) {
      if (blocked && key === failKey) throw new Error('QuotaExceededError');
      shared.set(key, value);
    } };
    const { api, panel, toast } = startPlugin({ localStorage });
    submitImport(panel, input, target);
    assert.equal(toast.textContent, '保存分组失败，请检查本地存储空间');
    assert.equal(api.state.addingOpen, true);
    assert.equal(api.state.importDraft, input);
    assert.equal(api.state.importGroupName, target);
    assert.deepEqual(plain(api.state.groups), JSON.parse(oldGroups) || []);
    assert.deepEqual(plain(api.state.favorites), []);
    assert.equal(shared.get(GROUP_KEY) ?? null, oldGroups);
    assert.equal(shared.has(FAV_KEY), false);
    api.renderPanel();
    const form = findNode(panel, (n) => n.className === 'lie-add-form lie-import-form');
    assert.equal(form.querySelector('textarea').value, input);
    assert.equal(findNode(form, (n) => n.getAttribute('aria-label') === '目标分组').value, target);
    blocked = false;
    form.events.submit(event);
    assert.equal(api.state.addingOpen, false);
    assert.equal(api.state.importDraft, '');
    assert.deepEqual(JSON.parse(shared.get(GROUP_KEY)).at(-1).keys, ['WAVE']);
    assert.equal(JSON.parse(shared.get(FAV_KEY))[0].key, 'WAVE');
  }
});

test('chat extraction keeps the fiber and installed-catalog fallbacks; grouped imports backfill through the SDK', async () => {
  const calls = [];
  const ctx = startPlugin({ LarkAPI: { transport: { callSdkApi: async (_cmd, payload) => {
    calls.push(plain(payload.triggerKeys));
    return { data: { emojiResources: { grouped: { key: 'GROUPED', image_key: 'v3_grouped', text: '归组成功' } } } };
  } } } });
  const wrapper = fakeNode('span');
  wrapper.closest = (selector) => selector === '.larkw-emoji__wrapper' ? wrapper : null;
  wrapper.__reactFiber$test = { memoizedProps: { code: 'FIBER', emoji: { imageKey: 'img_fiber', text: '[纤维表情]' } } };
  assert.deepEqual(plain(ctx.utils.extractEmojiFromElement(wrapper)), { key: 'FIBER', label: '纤维表情', imageKey: 'img_fiber' });
  assert.equal(ctx.utils.extractImageKeyFromSrc('native-resource://sdk/image?key=img_test_MIDDLE_WEBP'), 'img_test');
  delete wrapper.__reactFiber$test;
  wrapper.id = 'LOCAL';
  ctx.api.applyBundleData({ catalogs: [{ id: 'local', items: [['LOCAL', 'Local', 'v3_local', 0]] }] }, 'live', true);
  assert.equal(ctx.utils.extractEmojiFromElement(wrapper).imageKey, 'v3_local');

  submitImport(ctx.panel, 'GROUPED', 'SDK');
  await flush();
  assert.deepEqual(calls, [['GROUPED']]);
  assert.deepEqual(plain(ctx.api.state.groups[0].keys), ['GROUPED']);
  assert.deepEqual(labels(ctx.panel), ['归组成功']);
  assert.equal(findNode(ctx.panel, (n) => n.tagName === 'IMG').src, 'native-resource://sdk/image?key=v3_grouped');
});

test('Naiwa directory retains numeric IDs and group order, supports grouped favorites and local catalogs', async () => {
  const ctx = startPlugin({ navigator: { platform: 'MacIntel' } });
  const { panel, api, utils } = ctx;
  const json = JSON.stringify(naiDirectory);
  const parsed = utils.parseEmojiImportInput(json);
  assert.equal(parsed.catalog.kind, 'inline');
  assert.deepEqual(plain(parsed.inlineItems), naiDirectory.map(({ items: [item] }) => ({ key: item.id, label: item.name, imageKey: item.imageKey })));
  const remote = utils.normalizeRemoteCatalog(naiDirectory, 'https://market.example.com/naiwa.json');
  assert.deepEqual(plain(remote.groups.map((g) => g.name)), ['礼貌', 'ego meme']);
  assert.equal(remote.groups[1].count, 1);
  assert.equal(remote.items[1].key, naiDirectory[1].items[0].id);
  assert.equal(utils.parseMarketRegistry(naiDirectory, 'https://market.example.com/naiwa.json').packs[0].count, 2);
  submitImport(panel, json);
  assert.deepEqual(plain(api.state.groups.map((g) => g.name)), ['礼貌', 'ego meme']);
  click(panel, 'ego meme (1)');
  assert.deepEqual(labels(panel), ['已失去超能力']);
  click(panel, '全部');
  searchFor(panel, 'lm');
  assert.deepEqual(labels(panel), ['礼貌的开心']);
  click(panel, 'ego meme (1)');
  assert.deepEqual(labels(panel), []);
  searchFor(panel, '');
  click(panel, '+ 导入');
  const area = findNode(panel, (n) => n.tagName === 'TEXTAREA');
  area.value = json;
  area.events.input();
  await click(panel, '导入为本地词库');
  assert.equal(api.state.view, 'catalog');
  assert.equal(api.state.catalogs[0].items.length, 2);
  assert.deepEqual(labels(panel), ['礼貌的开心', '已失去超能力']);
  panel.querySelector('.lie-search').focus();
  assert.equal(press(ctx, '2', { metaKey: true }), true);
  assert.deepEqual(labels(panel), ['已失去超能力']);
  searchFor(panel, '4');
  assert.deepEqual(labels(panel), ['已失去超能力']);
});

test('recent records only successful inserts, deduplicates to front, caps at 60, persists and clears', async () => {
  const shared = new Map();
  const localStorage = { getItem: (k) => shared.get(k), setItem: (k, v) => shared.set(k, v) };
  const ctx = startPlugin({ localStorage });
  const { api, panel } = ctx;
  assert.equal(api.insertInlineEmoji({ key: 'FAILED' }), false);
  api.state.lastEditor = { execCommand: () => false };
  assert.equal(api.insertInlineEmoji({ key: 'FAILED' }), false);
  api.state.lastEditor = { execCommand: () => { throw new Error('failed'); } };
  assert.equal(api.insertInlineEmoji({ key: 'FAILED' }), false);
  assert.equal(shared.has(RECENT_KEY), false);
  const insert = (i) => api.insertInlineEmoji({ key: 'KEY' + i, label: i === 6 ? '开心' : 'Label ' + i, groupName: i === 6 ? '暖暖' : '' });
  const commands = [];
  api.state.lastEditor = { execCommand: (...args) => commands.push(args) };
  for (let i = 0; i < 65; i++) assert.equal(insert(i), true);
  assert.equal(insert(6), true);
  assert.equal(commands.length, 66);
  assert.equal(api.state.recent.length, 60);
  assert.deepEqual(plain(api.state.recent.slice(0, 3).map((item) => item.key)), ['KEY6', 'KEY64', 'KEY63']);
  assert.equal(api.state.recent.some((item) => item.key === 'KEY4'), false);
  assert.equal(new Set(api.state.recent.map((item) => item.key)).size, 60);
  click(panel, '最近');
  searchFor(panel, 'kx');
  assert.deepEqual(labels(panel), ['开心']);
  const reloaded = startPlugin({ localStorage });
  click(reloaded.panel, '最近');
  searchFor(reloaded.panel, 'nuannuan');
  assert.deepEqual(labels(reloaded.panel), ['开心']);
  click(reloaded.panel, '清空最近');
  assert.deepEqual(JSON.parse(shared.get(RECENT_KEY)), []);
  assert.deepEqual(labels(reloaded.panel), []);
});

test('Chinese, full pinyin, initials, ID and group-name matching are shared by search views', () => {
  const { utils } = loadPluginInSandbox();
  const item = { label: '已失去超能力', key: '7719585957715923504', groupName: '打工喵' };
  for (const q of ['已失去', 'yishiqu', 'ysq', 'DAGONG', 'dg', '5923504', 'dǎ gōng', '']) assert.equal(utils.matchEmojiQuery(item, q), true, q);
  for (const [label, queries] of [['奶娃', ['naiwa', 'nw']], ['开心', ['kaixin', 'kx']], ['礼貌', ['limao', 'lm']], ['彳亍', ['chichu', 'cc']]]) {
    for (const q of queries) assert.equal(utils.matchEmojiQuery({ label }, q), true, `${label} / ${q}`);
  }
  assert.equal(utils.matchEmojiQuery(item, 'naiva'), false);
  assert.equal(utils.matchEmojiQuery(item, '已超能力'), false);
});

test('All catalogs searches across sources, groups, favorites and stickers, without duplicate inline results', () => {
  const ctx = startPlugin();
  const { panel, api } = ctx;
  submitImport(panel, 'ONLY=不在词库\nWAVE=老收藏名', '奶娃');
  api.applyBundleData({ catalogs: [
    { id: 'a', name: '第一册', groups: [{ id: 'g1', name: '礼貌' }, { id: 'g2', name: '开心' }],
      items: [['WAVE', '新词库名', 'v3_a', 0], ['HI', '开心的猫', 'v3_b', 1]] },
    { id: 'b', name: '第二册', groups: [{ id: 'g1', name: 'Ego Meme' }],
      items: [['HI', '开心的猫', 'v3_b', 0], ['BYE', '已失去超能力', 'v3_c', 0]] },
    { id: 's', name: '贴纸', kind: 'sticker-image', groups: [{ id: 's1', name: '贴纸' }], items: [['v3_s', '开心贴纸', 0]] },
  ] }, 'live:1', true);
  click(panel, '已装词库');
  searchFor(panel, 'ysq');
  assert.deepEqual(labels(panel), []);
  click(panel, '全部词库');
  assert.deepEqual(labels(panel), ['已失去超能力']);
  searchFor(panel, 'kx');
  assert.deepEqual(labels(panel), ['开心的猫', '开心贴纸']);
  assert.ok(findNode(panel, (n) => n.className === 'lie-grid lie-grid--stickers'));
  searchFor(panel, 'nw');
  assert.deepEqual(labels(panel).sort(), ['不在词库', '老收藏名']);
  searchFor(panel, 'lm');
  assert.deepEqual(labels(panel), ['新词库名']);
});

test('Mac keyboard flow selects in five-column steps, paginates, inserts without closing, handles IME and group/import hotkeys', () => {
  const ctx = startPlugin({ navigator: { platform: 'MacIntel' } });
  const { panel, api } = ctx;
  const groups = Array.from({ length: 9 }, (_, i) => ({ id: 'g' + (i + 1), name: '组' + (i + 1) }));
  const commands = [];
  api.applyBundleData({ catalogs: [{ id: 'keytest', name: '快捷键', groups,
    items: Array.from({ length: 67 }, (_, i) => ['KEY' + i, 'Label ' + i, '', i >= 65 ? 8 : 0]) }] }, 'live', true);
  const doc = ctx.sandbox.document;
  const chat = fakeNode('div', { contenteditable: 'true' });
  const editor = { execCommand: (cmd, payload) => commands.push([cmd, payload.key]), selection: { focus() { doc.activeElement = chat; } } };
  api.state.lastEditor = editor;
  click(panel, '已装词库');
  panel.querySelector('.lie-search').focus();
  assert.equal(focused(panel), 0);
  assert.equal(press(ctx, 'ArrowRight'), true);
  assert.equal(press(ctx, 'ArrowDown'), true);
  assert.equal(focused(panel), 6);
  assert.equal(cells(panel)[6].revealed.block, 'nearest');
  assert.equal(press(ctx, 'ArrowLeft'), true);
  assert.equal(focused(panel), 5);
  assert.equal(press(ctx, 'ArrowUp'), true);
  assert.equal(focused(panel), 0);
  assert.equal(press(ctx, 'Enter', { isComposing: true }), false);
  assert.equal(press(ctx, 'Enter', { keyCode: 229 }), false);
  assert.equal(press(ctx, 'Enter'), true);
  assert.equal(press(ctx, 'Enter'), true);
  assert.deepEqual(commands, [['emoji', 'KEY0'], ['emoji', 'KEY0']]);
  assert.equal(api.state.open, true);
  assert.equal(press(ctx, 'd', { metaKey: true }), true);
  assert.equal(api.state.favorites[0].key, 'KEY0');
  assert.equal(press(ctx, 'D', { metaKey: true }), true);
  assert.equal(api.state.favorites.length, 0);
  assert.equal(press(ctx, 'R', { metaKey: true }), true);
  assert.equal(press(ctx, '9', { ctrlKey: true }), false);
  assert.equal(press(ctx, '9', { metaKey: true }), true);
  assert.deepEqual(labels(panel), ['Label 65', 'Label 66']);
  assert.equal(press(ctx, '1', { metaKey: true }), true);
  for (let i = 0; i < 12; i++) assert.equal(press(ctx, 'ArrowDown'), true);
  assert.equal(focused(panel), 60);
  assert.equal(cells(panel).length, 65);
  assert.equal(press(ctx, 'Enter'), true);
  assert.deepEqual(commands.at(-1), ['emoji', 'KEY60']);
  assert.equal(press(ctx, 'i', { metaKey: true }), true);
  assert.equal(api.state.view, 'favorites');
  assert.equal(api.state.addingOpen, true);
  assert.equal(ctx.sandbox.document.activeElement.tagName, 'TEXTAREA');
  assert.equal(press(ctx, 'Enter'), false);
  assert.equal(press(ctx, 'i', { metaKey: true }), true);
  assert.equal(api.state.addingOpen, false);
  assert.equal(press(ctx, 'i', { metaKey: true }), true);
  assert.equal(api.state.addingOpen, true);
  assert.equal(press(ctx, 'Escape'), true);
  assert.equal(api.state.open, true);
  assert.equal(api.state.addingOpen, false);
  assert.equal(press(ctx, 'Escape'), true);
  assert.equal(api.state.open, false);
  assert.equal(press(ctx, 'Enter'), false);
});

test('pressing Enter repeatedly in Recent preserves selection after the item moves to the top', () => {
  const ctx = startPlugin();
  const sent = [];
  ctx.api.state.lastEditor = { execCommand: (_cmd, payload) => sent.push(payload.key) };
  ctx.api.insertInlineEmoji({ key: 'A' });
  ctx.api.insertInlineEmoji({ key: 'B' });
  click(ctx.panel, '最近');
  ctx.panel.querySelector('.lie-search').focus();
  assert.equal(press(ctx, 'ArrowRight'), true);
  assert.equal(press(ctx, 'Enter'), true);
  assert.equal(focused(ctx.panel), 0);
  assert.equal(press(ctx, 'Enter'), true);
  assert.deepEqual(sent, ['A', 'B', 'A', 'A']);
});

test('FAB keeps chat focus and native keys; Alt+Shift+E starts keyboard navigation inside the panel', () => {
  const ctx = startPlugin({ navigator: { platform: 'MacIntel' } });
  const { panel, api, sandbox, toast } = ctx;
  submitImport(panel, 'WAVE=挥手\nSMILE=微笑', '工作');
  click(panel, '全部');
  const sent = [];
  api.state.lastEditor = { execCommand: (_cmd, payload) => sent.push(payload.key) };
  api.close();
  const doc = sandbox.document;
  const chat = fakeNode('div', { contenteditable: 'true' });
  doc.activeElement = chat;
  doc.body.children[0].children[0].click();
  assert.equal(api.state.open, true);
  assert.equal(doc.activeElement, chat);
  assert.equal(panel.getAttribute('tabindex'), '-1');
  const previousToast = toast.textContent;
  for (const key of ['Enter', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']) assert.equal(press(ctx, key), false, key);
  for (const key of ['i', 'd', 'r', '1', '9']) assert.equal(press(ctx, key, { metaKey: true }), false, key);
  assert.deepEqual(sent, []);
  assert.equal(focused(panel), 0);
  assert.equal(api.state.addingOpen, false);
  assert.equal(api.state.favoriteGroupId, '');
  assert.equal(toast.textContent, previousToast);
  assert.equal(press(ctx, 'Escape'), true);
  assert.equal(doc.activeElement, chat);
  assert.equal(api.state.open, false);
  assert.equal(press(ctx, 'e', { altKey: true, shiftKey: true, code: 'KeyE' }), true);
  assert.equal(doc.activeElement, panel.querySelector('.lie-search'));
  assert.equal(press(ctx, 'ArrowRight'), true);
  assert.equal(press(ctx, 'Enter'), true);
  assert.deepEqual(sent, ['SMILE']);
  doc.activeElement = chat;
  assert.equal(press(ctx, 'ArrowLeft', { target: panel.querySelector('.lie-search') }), true);
  panel.querySelector('.lie-search').focus();
  assert.equal(press(ctx, 'i', { metaKey: true, target: doc.body }), true);
  assert.equal(doc.activeElement.tagName, 'TEXTAREA');
  doc.activeElement = chat;
  assert.equal(press(ctx, 'Escape'), true);
  assert.equal(api.state.open, false);
  assert.equal(doc.activeElement, chat);
});

test('global keydown ignores composing and keyCode 229 before toggle, Escape and panel hotkeys', () => {
  const ctx = startPlugin({ navigator: { platform: 'MacIntel' } });
  const { api, panel } = ctx;
  api.close();
  const toggle = { altKey: true, shiftKey: true, code: 'KeyE' };
  for (const ime of [{ isComposing: true }, { keyCode: 229 }]) {
    assert.equal(press(ctx, 'e', { ...toggle, ...ime }), false);
    assert.equal(api.state.open, false);
  }
  assert.equal(press(ctx, 'e', toggle), true);
  const search = panel.querySelector('.lie-search');
  for (const ime of [{ isComposing: true }, { keyCode: 229 }]) {
    assert.equal(press(ctx, 'e', { ...toggle, ...ime }), false);
    assert.equal(press(ctx, 'Escape', ime), false);
    assert.equal(press(ctx, 'i', { metaKey: true, ...ime }), false);
    assert.equal(api.state.open, true);
    assert.equal(api.state.addingOpen, false);
    assert.equal(ctx.sandbox.document.activeElement, search);
  }
  assert.equal(press(ctx, 'e', toggle), true);
  assert.equal(api.state.open, false);
});

test('panel contextmenu toggles favorite, stops propagation and does not show the chat capsule', () => {
  const ctx = startPlugin();
  const { panel, api, toast } = ctx;
  api.applyBundleData({ catalogs: [{ ...inlinePack, items: [['7000000000000000001', '思考猫', '', 0]] }] }, 'live', true);
  api.open('catalog');
  const pick = cells(panel)[0].children[0];
  const capsule = ctx.sandbox.document.body.children[0].children[2];
  pick.closest = () => { assert.fail('chat contextmenu must ignore panel nodes'); };
  ctx.listeners.get('contextmenu')({ target: pick });
  const rightClick = () => {
    let prevented = 0;
    let stopped = 0;
    cells(panel)[0].events.contextmenu({ preventDefault() { prevented++; }, stopPropagation() { stopped++; } });
    assert.deepEqual([prevented, stopped], [1, 1]);
  };
  rightClick();
  assert.equal(api.state.favorites[0].label, '思考猫');
  assert.match(toast.textContent, /已收藏/);
  rightClick();
  assert.equal(api.state.favorites.length, 0);
  assert.match(toast.textContent, /已取消收藏/);
  assert.equal(capsule.classList.contains('lie-show'), false);
});

test('computeQuickSaveRect places the pill on four menu sides without overlap and clamps fallbacks', () => {
  const { sandbox } = loadPluginInSandbox({ innerWidth: 1280, innerHeight: 800 });
  const hooks = sandbox.__testHooks;
  assert.equal(typeof hooks.computeQuickSaveRect, 'function');
  assert.equal(typeof hooks.findNativeContextMenu, 'function');
  const calc = (x, y, pw, ph, vw, vh, menu) => plain(hooks.computeQuickSaveRect(x, y, pw, ph, vw, vh, menu));

  const up = { left: 420, top: 300, width: 200, height: 220 };
  const upRect = calc(500, 330, 160, 30, 1280, 800, up);
  assert.deepEqual(upRect, { left: 420, top: 262, width: 160, height: 30 });
  assert.equal(overlapArea(upRect, up), 0);

  const down = { left: 420, top: 20, width: 200, height: 120 };
  const downRect = calc(500, 50, 160, 30, 1280, 800, down);
  assert.deepEqual(downRect, { left: 420, top: 148, width: 160, height: 30 });
  assert.equal(overlapArea(downRect, down), 0);

  const right = { left: 100, top: 20, width: 180, height: 340 };
  const rightRect = calc(200, 200, 160, 30, 600, 400, right);
  assert.deepEqual(rightRect, { left: 288, top: 185, width: 160, height: 30 });
  assert.equal(overlapArea(rightRect, right), 0);

  const left = { left: 400, top: 20, width: 160, height: 340 };
  const leftRect = calc(460, 200, 160, 30, 600, 400, left);
  assert.deepEqual(leftRect, { left: 232, top: 185, width: 160, height: 30 });
  assert.equal(overlapArea(leftRect, left), 0);

  const narrow = calc(150, 150, 120, 30, 400, 300, { left: 80, top: 30, width: 200, height: 240 });
  assert.deepEqual(narrow, { left: 272, top: 135, width: 120, height: 30 });
  assert.ok(narrow.left >= 8 && narrow.top >= 8 && narrow.left + narrow.width <= 392 && narrow.top + narrow.height <= 292);

  assert.deepEqual(calc(500, 400, 160, 30, 1280, 800, null), { left: 512, top: 358, width: 160, height: 30 });
  assert.deepEqual(calc(5, 20, 160, 30, 1280, 800), { left: 17, top: 32, width: 160, height: 30 });
  assert.deepEqual(calc(1275, 790, 160, 30, 1280, 800), { left: 1112, top: 748, width: 160, height: 30 });
  assert.deepEqual(calc(500, 50, 160, 30, 1280, 800, { left: 1250, top: 8, width: 200, height: 100 }), { left: 1112, top: 116, width: 160, height: 30 });
  assert.deepEqual(calc(50, 50, 100, 30, 300, 300, { left: 10, top: 10, width: 260, height: 260 }), { left: 10, top: 262, width: 100, height: 30 });
});

test('findNativeContextMenu ignores masks and hidden nodes and prefers nearby outer menu containers', () => {
  const { sandbox } = loadPluginInSandbox({ innerWidth: 1280, innerHeight: 800 });
  const doc = sandbox.document;
  const hooks = sandbox.__testHooks;
  let candidates = [];
  let selectorSeen = '';
  doc.querySelectorAll = (selector) => { selectorSeen = selector; return candidates; };
  sandbox.getComputedStyle = (el) => el.computed || {};
  const makeMenu = (className, rect, options = {}) => {
    const node = fakeNode('div', options.attrs || {});
    node.className = className;
    node.getBoundingClientRect = () => rect;
    Object.assign(node.style, options.style || {});
    if (options.computed) node.computed = options.computed;
    if (options.parent) node.parentNode = options.parent;
    return node;
  };
  const portal = fakeNode('div');
  portal.id = 'lark-inline-emoji-portal';
  candidates = [
    makeMenu('ud__context-menu__mask', { left: 100, top: 100, width: 220, height: 160 }),
    makeMenu('ud__context-menu__overlay', { left: 0, top: 0, width: 1200, height: 780 }),
    makeMenu('ud__dropdown__menu', { left: 100, top: 100, width: 220, height: 160 }, { style: { display: 'none' } }),
    makeMenu('ud__dropdown__menu', { left: 100, top: 100, width: 220, height: 160 }, { style: { visibility: 'hidden' } }),
    makeMenu('message-menu', { left: 100, top: 100, width: 220, height: 160 }, { computed: { opacity: '0' } }),
    makeMenu('ud__menu ud__menu-hidden', { left: 100, top: 100, width: 220, height: 160 }),
    makeMenu('ud__context-menu__wrap', { left: 100, top: 100, width: 59, height: 160 }),
    makeMenu('messenger__context-menu', { left: 100, top: 100, width: 220, height: 160 }, { parent: portal }),
  ];
  assert.equal(hooks.findNativeContextMenu(110, 110), null);
  for (const selector of [
    '.messenger__context-menu', '.ud__context-menu__wrap', '.ud__context-menu__overlay',
    '.message-action-menu', '.message-menu', '.ud__dropdown__menu',
    '.ud__menu:not(.ud__menu-hidden)', '[role="menu"]',
  ]) assert.ok(selectorSeen.includes(selector), `missing selector ${selector}`);

  const wrap = makeMenu('ud__context-menu__wrap', { left: 100, top: 100, width: 220, height: 160 });
  const messenger = makeMenu('messenger__context-menu', { left: 100, top: 100, width: 220, height: 160 });
  const role = makeMenu('', { left: 100, top: 100, width: 220, height: 160 }, { attrs: { role: 'menu' } });
  for (const node of [wrap, messenger, role]) {
    candidates = [node];
    assert.equal(hooks.findNativeContextMenu(110, 110), node);
  }

  const outer = makeMenu('ud__context-menu__wrap', { left: 80, top: 80, width: 260, height: 300 });
  const inner = makeMenu('ud__dropdown__menu', { left: 82, top: 82, width: 256, height: 296 });
  candidates = [inner, outer];
  assert.equal(hooks.findNativeContextMenu(110, 110), outer);

  const near = makeMenu('ud__context-menu__wrap', { left: 90, top: 90, width: 100, height: 80 });
  const far = makeMenu('messenger__context-menu', { left: 500, top: 500, width: 400, height: 300 });
  candidates = [far, near];
  assert.equal(hooks.findNativeContextMenu(110, 110), near);

  const unrelatedRole = makeMenu('', { left: 500, top: 400, width: 200, height: 160 }, { attrs: { role: 'menu' } });
  candidates = [unrelatedRole];
  assert.equal(hooks.findNativeContextMenu(110, 110), null);
});

test('quick-save pill follows async native menu, repositions without overlap and closes with its lifecycle', () => {
  const timers = new Map();
  let timerSeq = 0;
  const fakeSetTimeout = (fn, ms) => { const id = ++timerSeq; timers.set(id, { fn, ms }); return id; };
  const clearTimer = (id) => { timers.delete(id); };
  const observers = [];
  class FakeMutationObserver {
    constructor(callback) { this.callback = callback; this.disconnected = false; observers.push(this); }
    observe(target, options) { this.target = target; this.options = options; }
    disconnect() { this.disconnected = true; }
  }
  const ctx = startPlugin({
    innerWidth: 1280, innerHeight: 800, setTimeout: fakeSetTimeout, clearTimeout: clearTimer,
    MutationObserver: FakeMutationObserver,
  });
  ctx.api.close();
  timers.clear();
  const doc = ctx.sandbox.document;
  const portal = doc.body.children[0];
  const quickSaveEl = portal.children[2];
  let menus = [];
  doc.querySelectorAll = () => menus;
  const quickDelays = () => [...timers.values()].map((t) => t.ms).filter((ms) => [35, 100, 220, 4500].includes(ms)).sort((a, b) => a - b);
  const emoji = fakeNode('span', { 'data-lark-emoji-key': 'WAVE', title: '宽幅表情' });
  emoji.closest = (selector) => selector === '[data-lark-emoji-key]' ? emoji : null;
  const openQuickSave = () => ctx.listeners.get('contextmenu')({ target: emoji, clientX: 840, clientY: 360 });
  const menu = fakeNode('div');
  menu.className = 'messenger__context-menu';
  menu.getBoundingClientRect = () => ({ left: 800, top: 200, width: 220, height: 220 });
  menu.closest = (selector) => selector.includes('messenger__context-menu') ? menu : null;

  openQuickSave();
  assert.equal(quickSaveEl.classList.contains('lie-show'), true);
  const [starEl, textEl] = quickSaveEl.children;
  assert.equal(quickSaveEl.children.length, 2);
  assert.equal(starEl.className, 'lie-fab-star');
  assert.equal(textEl.className, 'lie-quick-save-text');
  assert.equal(starEl.textContent, '★');
  assert.equal(textEl.textContent, '收藏「宽幅表情」');
  assert.equal(quickSaveEl.getAttribute('data-saved'), 'false');
  assert.equal(quickSaveEl.style.left, '852px');
  assert.equal(quickSaveEl.style.top, '318px');
  assert.deepEqual(quickDelays(), [35, 100, 220, 4500]);
  assert.equal(observers[observers.length - 1].disconnected, false);
  quickSaveEl.events.click(event);
  assert.equal(ctx.api.state.favorites.length, 1);
  assert.equal(quickSaveEl.classList.contains('lie-show'), false);
  assert.deepEqual(quickDelays(), []);
  assert.equal(observers[observers.length - 1].disconnected, true);
  timers.clear();

  menus = [];
  openQuickSave();
  assert.equal(quickSaveEl.children[0], starEl);
  assert.equal(quickSaveEl.children[1], textEl);
  assert.equal(starEl.textContent, '✓');
  assert.equal(textEl.textContent, '已收藏「宽幅表情」');
  assert.equal(quickSaveEl.getAttribute('data-saved'), 'true');
  const observer = observers[observers.length - 1];
  assert.equal(observer.options.childList, true);
  assert.equal(observer.options.subtree, true);
  menus = [menu];
  [...timers.values()].find((t) => t.ms === 35).fn();
  assert.equal(quickSaveEl.style.left, '800px');
  assert.equal(quickSaveEl.style.top, '162px');
  const menuRect = menu.getBoundingClientRect();
  const pillRect = { left: 800, top: 162, width: 160, height: 30 };
  assert.equal(overlapArea(pillRect, menuRect), 0);

  menus = [];
  observer.callback([{ target: quickSaveEl }]);
  assert.equal(quickSaveEl.classList.contains('lie-show'), true);
  observer.callback([{ target: doc.body }]);
  assert.equal(quickSaveEl.classList.contains('lie-show'), false);
  assert.equal(observer.disconnected, true);
  assert.deepEqual(quickDelays(), []);

  menus = [menu];
  openQuickSave();
  ctx.listeners.get('scroll')({ target: quickSaveEl });
  assert.equal(quickSaveEl.classList.contains('lie-show'), true);
  ctx.listeners.get('scroll')({ target: menu });
  assert.equal(quickSaveEl.classList.contains('lie-show'), true);
  ctx.listeners.get('scroll')({ target: doc.body });
  assert.equal(quickSaveEl.classList.contains('lie-show'), false);
  assert.equal(observers[observers.length - 1].disconnected, true);
  assert.deepEqual(quickDelays(), []);

  menus = [menu];
  openQuickSave();
  ctx.listeners.get('keydown')({ key: 'Escape', keyCode: 27, defaultPrevented: false, target: quickSaveEl, preventDefault() {}, stopPropagation() {} });
  assert.equal(quickSaveEl.classList.contains('lie-show'), false);
  assert.equal(observers[observers.length - 1].disconnected, true);
  assert.deepEqual(quickDelays(), []);

  const styleEl = findNode(doc.head, (n) => n.id === 'lark-inline-emoji-style');
  const quickCss = styleEl.textContent.match(/\.lie-quick-save\{[^}]*\}/)[0];
  for (const decl of ['height:30px', 'padding:0 12px', 'border-radius:8px', 'max-width:220px', 'white-space:nowrap', 'overflow:hidden', 'text-overflow:ellipsis', 'box-shadow:var(--lie-quick-shadow)']) {
    assert.ok(quickCss.includes(decl), `missing CSS ${decl}`);
  }
  assert.match(styleEl.textContent, /--lie-quick-shadow:0 2px 8px/);
  assert.match(styleEl.textContent, /\.lie-quick-save-text\{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;\}/);
  assert.match(styleEl.textContent, /\.lie-quick-save\[data-saved="true"\] \.lie-fab-star\{color:var\(--lie-green\);\}/);
});

test('preview fails after native and CDN, retries only failed images, and offline switch persists across reload', () => {
  const shared = new Map();
  const localStorage = { getItem: (k) => shared.get(k), setItem: (k, v) => shared.set(k, v) };
  const ctx = startPlugin({ localStorage, navigator: { platform: 'Linux x86_64' } });
  const { panel, api, toast } = ctx;
  submitImport(panel, 'WAVE=宽幅|v3_wide\nCAT=猫|v3_cat');
  panel.querySelector('.lie-search').focus();
  let [wide, cat] = collect(panel, (n) => n.tagName === 'IMG');
  const imgSource = 'native-resource://sdk/image?key=v3_wide';
  assert.equal(wide.src, imgSource);
  wide.onerror();
  assert.equal(wide.src, 'https://s3-imfile.feishucdn.com/static-resource/v1/v3_wide');
  wide.onerror();
  assert.equal(wide.getAttribute('data-failed'), 'true');
  const fallback = () => findNode(panel, (n) => n.className === 'lie-fallback' && n.getAttribute('data-failed') === 'true');
  assert.equal(fallback().textContent, '宽幅');
  assert.deepEqual(collect(panel, (n) => n.tagName === 'IMG'), [cat]);
  assert.equal(press(ctx, 'r', { ctrlKey: true }), true);
  assert.equal(wide.src, imgSource);
  assert.equal(wide.getAttribute('data-failed'), 'false');
  assert.equal(fallback(), undefined);
  assert.ok(panel.contains(wide));
  assert.equal(cat.src, 'native-resource://sdk/image?key=v3_cat');
  wide.onerror();
  assert.match(wide.src, /v3_wide\?_lie_retry=\d+-1$/);
  wide.onerror();
  click(panel, '···');
  click(panel, '重试失败预览 (Ctrl+R)');
  assert.match(toast.textContent, /重试 1 张/);
  wide.onerror();
  assert.match(wide.src, /v3_wide\?_lie_retry=\d+-2$/);
  const setting = findNode(panel, (n) => n.type === 'checkbox');
  setting.checked = false;
  setting.events.change();
  assert.equal(JSON.parse(shared.get(REMOTE_KEY)), false);
  [wide, cat] = collect(panel, (n) => n.tagName === 'IMG');
  wide.onerror();
  assert.equal(wide.getAttribute('data-failed'), 'true');
  assert.equal(fallback().textContent, '宽幅');
  assert.equal(wide.src, imgSource);
  assert.equal(press(ctx, 'r', { ctrlKey: true }), true);
  assert.equal(wide.getAttribute('data-failed'), 'false');
  assert.equal(wide.src, imgSource);
  assert.ok(panel.contains(wide));
  assert.deepEqual(plain(api.resolveImageUrls({ imageUrl: 'https://site.example/remote.png' })), { primary: '', fallback: '' });
  assert.deepEqual(plain(api.resolveImageUrls({ imageUrl: 'https://site.example/remote.png', imageKey: 'v3_cat' })),
    { primary: 'native-resource://sdk/image?key=v3_cat', fallback: '' });
  const reloaded = startPlugin({ localStorage });
  assert.equal(reloaded.api.state.remotePreview, false);
});

test('market list and preview read pinyin and IDs, preserve lazy pack fetches, and Esc returns before closing', async () => {
  const url = 'https://market.example.com/packs/ego.json';
  const requests = [];
  const pack = { id: 'ego', name: '礼貌', kind: 'inline', groups: [
    { id: 'regular', name: 'ego', items: [{ key: 'A', label: '已失去' }] },
    { id: 'wide', name: 'ego meme', items: [{ key: 'B', label: '已失去超能力' }] },
  ] };
  const ctx = startPlugin({ navigator: { platform: 'Linux x86_64' }, fetch: async (input) => {
    requests.push(input);
    return response(input, input === url ? pack : { v: 1, id: 'main', name: 'Market', packs: [
      { id: pack.id, name: '礼貌鸟', description: '欢迎', kind: 'inline', packUrl: url, coverUrl: 'https://cdn.example.com/cover.png' },
    ] });
  } });
  const { panel, api } = ctx;
  click(panel, '市场');
  await flush();
  assert.deepEqual(requests, [publicMarket]);
  searchFor(panel, 'lm');
  assert.ok(button(panel, '预览/发送'));
  searchFor(panel, 'ego');
  assert.ok(button(panel, '预览/发送'));
  click(panel, '···');
  const setting = findNode(panel, (n) => n.type === 'checkbox');
  setting.checked = false;
  setting.events.change();
  assert.equal(collect(panel, (n) => n.tagName === 'IMG').length, 0);
  click(panel, '···');
  click(panel, '预览/发送');
  await flush();
  assert.deepEqual(requests, [publicMarket, url]);
  searchFor(panel, 'ysq');
  assert.deepEqual(labels(panel), ['已失去', '已失去超能力']);
  panel.querySelector('.lie-search').focus();
  assert.equal(press(ctx, '2', { ctrlKey: true }), true);
  assert.deepEqual(labels(panel), ['已失去超能力']);
  assert.equal(press(ctx, 'Escape'), true);
  assert.equal(api.state.marketPreview, null);
  assert.equal(api.state.open, true);
  assert.ok(button(panel, '预览/发送'));
  assert.equal(press(ctx, 'Escape'), true);
  assert.equal(api.state.open, false);
});

test('keyboard traverses the four-column sticker grid and Enter copies PNG', async () => {
  const clipboard = [];
  const fetched = [];
  const ctx = startPlugin({
    navigator: { platform: 'Linux x86_64', clipboard: { write: async (items) => clipboard.push(...items) } },
    ClipboardItem: function (items) { this.items = items; },
    fetch: async (url) => { fetched.push(url); return { ok: true, blob: async () => ({ type: 'image/png' }) }; },
  });
  ctx.api.applyBundleData({ catalogs: [{ id: 'stickers', name: 'Stickers', kind: 'sticker-image',
    cdnBase: 'https://cdn.example.com/', groups: [{ id: 'g1', name: '贴纸组' }],
    items: Array.from({ length: 6 }, (_, i) => ['v3_sticker' + i, 'Sticker ' + i, 0]) }] }, 'live', true);
  click(ctx.panel, '已装词库');
  ctx.panel.querySelector('.lie-search').focus();
  assert.equal(press(ctx, 'ArrowDown'), true);
  assert.equal(focused(ctx.panel), 4);
  assert.equal(press(ctx, 'Enter'), true);
  await flush();
  assert.deepEqual(fetched, ['https://cdn.example.com/v3_sticker4']);
  assert.equal(clipboard.length, 1);
  assert.equal(ctx.api.state.recent.length, 0);
  assert.match(findNode(ctx.panel, (n) => n.className === 'lie-shortcuts').textContent, /↵ 复制.*Ctrl\+R/);
});

test('disabled automatic preview does not request a URL-only sticker, but a deliberate copy fetches its PNG', async () => {
  const url = 'https://cdn.example.com/url-only.png?original=1';
  const fetches = [];
  const clipboard = [];
  const png = { type: 'image/png' };
  const ctx = startPlugin({
    localStorage: { getItem: (key) => key === REMOTE_KEY ? 'false' : null },
    fetch: async (src) => { fetches.push(src); return { ok: true, blob: async () => png }; },
    ClipboardItem: function (items) { this.items = items; },
    navigator: { clipboard: { write: async (items) => clipboard.push(...items) } },
  });
  const item = { label: '远程贴纸', imageUrl: url };
  ctx.api.applyBundleData({ catalogs: [{ id: 'stickers', name: 'Stickers', kind: 'sticker-image', items: [item] }] }, 'live', true);
  click(ctx.panel, '已装词库');
  await flush();
  assert.equal(collect(ctx.panel, (n) => n.tagName === 'IMG').length, 0);
  assert.deepEqual(fetches, []);
  assert.deepEqual(plain(ctx.api.resolveImageUrls(item)), { primary: '', fallback: '' });
  findNode(ctx.panel, (n) => n.className === 'lie-sticker').click();
  await flush();
  assert.deepEqual(fetches, [url]);
  assert.equal(clipboard[0].items['image/png'], png);
});

test('long group names truncate idempotently without trailing-space collision on reload', () => {
  const ctx = startPlugin();
  const base39 = '长'.repeat(39);
  click(ctx.panel, '+ 新建分组');
  const form1 = findNode(ctx.panel, (n) => n.tagName === 'FORM');
  const input1 = findNode(form1, (n) => n.tagName === 'INPUT');
  input1.value = base39;
  form1.events.submit(event);
  assert.equal(ctx.api.state.groups.length, 1);

  click(ctx.panel, '+ 新建分组');
  const form2 = findNode(ctx.panel, (n) => n.tagName === 'FORM');
  const input2 = findNode(form2, (n) => n.tagName === 'INPUT');
  input2.value = base39 + ' 第二组';
  form2.events.submit(event);
  assert.equal(ctx.api.state.groups.length, 1);
  assert.match(ctx.toast.textContent, /已有同名分组/);
});

test('background SDK backfill preserves import textarea focus so Enter does not insert into chat', async () => {
  let resolveSdk;
  const inserted = [];
  const ctx = startPlugin({
    LarkAPI: {
      transport: {
        callSdkApi: () => new Promise((resolve) => { resolveSdk = resolve; }),
      },
    },
  });
  ctx.api.state.lastEditor = { execCommand: (cmd, payload) => inserted.push({ cmd, payload }) };
  ctx.api.applyBundleData({ favorites: [{ key: '7001', label: '测试表情' }] }, 'seed-bf', false);
  ctx.api.open('favorites');
  await flush();
  click(ctx.panel, '+ 导入');
  const textarea = findNode(ctx.panel, (n) => n.tagName === 'TEXTAREA');
  textarea.focus();
  assert.equal(ctx.sandbox.document.activeElement, textarea);

  assert.equal(typeof resolveSdk, 'function');
  resolveSdk({ emojis: { '7001': { imageKey: 'v3_0000_bf' } } });
  await flush();
  const afterTextarea = findNode(ctx.panel, (n) => n.tagName === 'TEXTAREA');
  assert.equal(ctx.sandbox.document.activeElement, afterTextarea);
  assert.equal(press(ctx, 'Enter', {}, afterTextarea), false);
  assert.equal(inserted.length, 0);
});

test('toggleFavorite rolls back and reports error when localStorage quota fails', () => {
  const ctx = startPlugin({
    localStorage: {
      getItem: () => null,
      setItem: () => { throw new Error('QuotaExceededError'); },
      removeItem: () => {},
    },
  });
  ctx.api.applyBundleData({ catalogs: [{
    id: 'cats', name: 'Cats', kind: 'inline',
    groups: [{ id: 'thinking', name: 'Thinking', count: 1 }],
    items: [['7000000000000000001', '思考猫', 'v3_cat', 0]],
  }] }, 'live-q', true);
  click(ctx.panel, '已装词库');
  const cell = findNode(ctx.panel, (n) => n.className === 'lie-cell');
  cell.events.contextmenu(event);
  assert.equal(ctx.api.state.favorites.length, 0);
  assert.match(ctx.toast.textContent, /保存收藏失败/);
});
