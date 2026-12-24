// lark-inline-emoji — Personal inline emoji favorites & local material library
// for Lark / Feishu Desktop (runs in preload/main JS world without mutating
// React-managed DOM nodes).
;(function () {
  'use strict';
  try {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    var TEST_MODE = Boolean(window.__LARK_INLINE_EMOJI_TEST__);
    if (!TEST_MODE) {
      try {
        if (window.top !== window) return;
      } catch (e) {
        return;
      }
      try {
        var pagePath = decodeURIComponent((window.location && window.location.pathname) || '');
        if (pagePath.indexOf('/webcontent/messenger/') === -1) return;
      } catch (e) {
        return;
      }
      if (window.__LARK_INLINE_EMOJI__) return;
    }

    var STYLE_ID = 'lark-inline-emoji-style';
    var PORTAL_ID = 'lark-inline-emoji-portal';
    var FAV_LS_KEY = 'lark_inline_emoji_favorites_v1';
    var SEED_DIGEST_KEY = 'lark_inline_emoji_seed_digest_v1';
    var IMAGE_ASSET_KEY = /^(?:v[23]_|img_)|\.(?:png|jpe?g|gif|webp)$/i;
    var REACTION_FILENAME = /\.(?:png|jpe?g|gif|webp)$/i;
    var PAGE_SIZE = 60;
    var LIVE_POLL_MS = 8000;
    var SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
    var SAFE_IMAGE_KEY = /^[A-Za-z0-9_.-]{1,256}$/;
    var INLINE_KEY = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
    var TABLE_KEY = /^(?:\d{5,}|(?!\d+$)[A-Za-z0-9][A-Za-z0-9_-]{1,63})$/;
    var CDN_BASE = 'https://s3-imfile.feishucdn.com/static-resource/v1/';
    var REACTION_BASE = 'https://sf3-cn.feishucdn.com/obj/lark-reaction-cn/';
    var BUILTIN_MARKET = {
      id: 'public-default', name: '公开表情市场', builtin: true,
      url: 'https://cdn.jsdelivr.net/gh/Juns-g/lark-inline-emoji-market@main/registry.json',
      fallbackUrl: 'https://raw.githubusercontent.com/Juns-g/lark-inline-emoji-market/main/registry.json',
    };
    var MARKET_STORAGE_KEY = 'lark_inline_emoji_markets_v1';
    var MARKET_CACHE_NAME = 'lark-inline-emoji-cache-v1';

    // ---------- Pure helpers (exported for unit tests) ----------
    function cleanLabel(raw) {
      var s = String(raw || '').trim();
      if (s.length > 2 && s.charAt(0) === '[' && s.charAt(s.length - 1) === ']') {
        s = s.slice(1, -1).trim();
      }
      return s;
    }

    function parseKeysInput(raw) {
      var entries = [];
      var imageKeys = [];
      var seen = Object.create(null);
      var tokens = String(raw || '').split(/[\s,，;；\n]+/);
      for (var i = 0; i < tokens.length; i++) {
        var tok = tokens[i].trim();
        if (!tok) continue;
        var eq = tok.indexOf('=');
        var key = (eq > 0 ? tok.slice(0, eq) : tok).trim();
        var label = eq > 0 ? cleanLabel(tok.slice(eq + 1)) : '';
        if (!key || key.length > 128 || seen[key]) continue;
        seen[key] = true;
        if (IMAGE_ASSET_KEY.test(key)) {
          imageKeys.push(key);
        } else {
          entries.push({ key: key, label: label || key, imageKey: '' });
        }
      }
      return { entries: entries, imageKeys: imageKeys };
    }

    function normalizeFavorite(item) {
      if (!item || typeof item !== 'object') return null;
      var key = String(item.key || item.id || '').trim();
      if (!key || key.length > 128 || IMAGE_ASSET_KEY.test(key)) return null;
      var label = cleanLabel(item.label || item.text || '') || key;
      var imageKey = String(item.imageKey || '').trim();
      var imageUrl = String(item.imageUrl || '').trim();
      var addedAt = typeof item.addedAt === 'number' && isFinite(item.addedAt) ? item.addedAt : Date.now();
      return {
        key: key,
        label: label,
        imageKey: imageKey,
        imageUrl: imageUrl,
        addedAt: addedAt,
      };
    }

    function mergeFavorites(existing, incoming) {
      var byKey = Object.create(null);
      var order = [];
      var added = 0;
      var list = Array.isArray(existing) ? existing : [];
      for (var i = 0; i < list.length; i++) {
        var norm = normalizeFavorite(list[i]);
        if (!norm || byKey[norm.key]) continue;
        byKey[norm.key] = norm;
        order.push(norm.key);
      }
      var inc = Array.isArray(incoming) ? incoming : [];
      for (var j = 0; j < inc.length; j++) {
        var item = normalizeFavorite(inc[j]);
        if (!item) continue;
        var prev = byKey[item.key];
        if (!prev) {
          byKey[item.key] = item;
          order.push(item.key);
          added++;
        } else {
          // Backfill missing label / imageKey without reordering
          if ((!prev.label || prev.label === prev.key) && item.label && item.label !== item.key) {
            prev.label = item.label;
          }
          if (!prev.imageKey && item.imageKey) prev.imageKey = item.imageKey;
          if (!prev.imageUrl && item.imageUrl) prev.imageUrl = item.imageUrl;
        }
      }
      var out = [];
      for (var k = 0; k < order.length; k++) out.push(byKey[order[k]]);
      return { items: out, added: added };
    }

    function resolveImageUrls(item, catalog) {
      var primary = '';
      var fallback = '';
      if (item.imageUrl) {
        primary = item.imageUrl;
      } else if (item.imageKey) {
        primary = 'native-resource://sdk/image?key=' + encodeURIComponent(item.imageKey);
      }
      if (item.imageKey) {
        var isReactionFile = REACTION_FILENAME.test(item.imageKey);
        var base = catalog
          ? (isReactionFile ? catalog.reactionCdnBase : catalog.cdnBase)
          : (isReactionFile ? REACTION_BASE : (/^(?:v[23]_|img_)/i.test(item.imageKey) ? CDN_BASE : ''));
        if (base) {
          var cdn = base + encodeURIComponent(item.imageKey);
          if (!primary) primary = cdn;
          else if (!fallback && cdn !== primary) fallback = cdn;
        }
      }
      return { primary: primary, fallback: fallback };
    }

    function expandCatalog(raw) {
      if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items)) return null;
      var kind = raw.kind === 'sticker-image' ? 'sticker-image' : 'inline';
      var groups = Array.isArray(raw.groups) ? raw.groups : [];
      var items = [];
      for (var i = 0; i < raw.items.length; i++) {
        var row = raw.items[i];
        if (Array.isArray(row)) {
          if (kind === 'inline') {
            var gIdx = typeof row[3] === 'number' ? row[3] : 0;
            var grp = groups[gIdx] || { id: 'g-1', name: '' };
            items.push({
              key: String(row[0] || ''),
              label: String(row[1] || row[0] || ''),
              imageKey: String(row[2] || ''),
              groupId: grp.id || 'g-1',
              groupName: grp.name || '',
            });
          } else {
            var sgIdx = typeof row[2] === 'number' ? row[2] : 0;
            var sgrp = groups[sgIdx] || { id: 'g-1', name: '' };
            items.push({
              imageKey: String(row[0] || ''),
              label: String(row[1] || row[0] || ''),
              groupId: sgrp.id || 'g-1',
              groupName: sgrp.name || '',
            });
          }
        } else if (row && typeof row === 'object') {
          items.push({
            key: row.key ? String(row.key) : undefined,
            label: String(row.label || row.key || row.imageKey || ''),
            imageKey: String(row.imageKey || ''),
            imageUrl: row.imageUrl ? String(row.imageUrl) : undefined,
            groupId: String(row.groupId || (groups[0] && groups[0].id) || 'g-1'),
            groupName: String(row.groupName || (groups[0] && groups[0].name) || ''),
          });
        }
      }
      return {
        id: String(raw.id || ''),
        name: String(raw.name || raw.id || ''),
        kind: kind,
        order: typeof raw.order === 'number' ? raw.order : 100,
        cdnBase: raw.cdnBase || '',
        reactionCdnBase: raw.reactionCdnBase || '',
        groups: groups,
        items: items,
      };
    }

    function filterCatalogItems(catalog, groupId, query) {
      if (!catalog || !Array.isArray(catalog.items)) return [];
      var q = String(query || '').trim().toLowerCase();
      var out = [];
      for (var i = 0; i < catalog.items.length; i++) {
        var it = catalog.items[i];
        if (groupId && it.groupId !== groupId) continue;
        if (q) {
          var hay = ((it.label || '') + ' ' + (it.key || '') + ' ' + (it.groupName || '')).toLowerCase();
          if (hay.indexOf(q) === -1) continue;
        }
        out.push(it);
      }
      return out;
    }

    function resolvePackUrl(value, base) {
      if (typeof value !== 'string' || !value.trim() || (!base && !/^https:\/\//i.test(value.trim()))) return '';
      try {
        var url = new URL(value.trim(), base);
        if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
      } catch (e) {}
      return '';
    }

    function legacyId(seed) {
      var hash = 2166136261;
      for (var i = 0; i < seed.length; i++) hash = Math.imul(hash ^ seed.charCodeAt(i), 16777619);
      return 'legacy-' + (hash >>> 0).toString(16);
    }

    function normalizeRemoteCatalog(raw, sourceUrl) {
      if (!raw || typeof raw !== 'object') return null;
      var legacy = Array.isArray(raw.emojiData);
      var id = String(raw.id || (legacy && legacyId(sourceUrl || JSON.stringify(raw))) || '');
      var name = cleanLabel(raw.name) || (legacy ? '贴纸词库' : '');
      if (!SAFE_ID.test(id) || !name || (!legacy && raw.kind && !['inline', 'sticker-image'].includes(raw.kind))) return null;
      var kind = legacy || raw.kind === 'sticker-image' ? 'sticker-image' : 'inline';
      var groups = legacy ? raw.emojiData.map(function (set, index) {
        if (!set || !Array.isArray(set.emojis)) return null;
        var first = set.emojis.find(function (it) { return it && typeof it.text === 'string' && it.text.trim(); });
        return { id: set.setId, name: first ? cleanLabel(first.text).slice(0, 16) : '分组 ' + (index + 1), items: set.emojis };
      }) : (Array.isArray(raw.groups) ? raw.groups : []);
      var seen = new Set();
      var byGroup = new Map();
      var items = [];
      var outputGroups = [];
      function add(row, group, index) {
        if (!row || typeof row !== 'object') return;
        var inline = kind === 'inline';
        var tuple = Array.isArray(row);
        var key = inline ? String((tuple ? row[0] : row.key || row.id || row.emojiKey) || '').trim() : '';
        var imageKey = String((tuple ? row[inline ? 2 : 0] : row.imageKey || (!inline && row.key)) || '').trim();
        if (!SAFE_IMAGE_KEY.test(imageKey)) imageKey = '';
        var imageUrl = resolvePackUrl(row.imageUrl, sourceUrl);
        if (inline && (!INLINE_KEY.test(key) || IMAGE_ASSET_KEY.test(key))) return;
        var identity = inline ? key : imageKey || imageUrl;
        if (!identity || seen.has(identity)) return;
        seen.add(identity);
        var gid = String((group && group.id) || row.groupId || 'g-' + (index + 1));
        var gname = cleanLabel((group && group.name) || row.groupName) || '分组 ' + (index + 1);
        if (!byGroup.has(gid)) {
          var meta = { id: gid, name: gname, count: 0 };
          byGroup.set(gid, meta);
          outputGroups.push(meta);
        }
        var outputGroup = byGroup.get(gid);
        outputGroup.count++;
        var item = { label: cleanLabel(tuple ? row[1] : row.label || row.text) || identity, imageKey: imageKey,
          groupId: gid, groupName: outputGroup.name };
        if (key) item.key = key;
        if (imageUrl) item.imageUrl = imageUrl;
        items.push(item);
      }
      groups.forEach(function (group, i) {
        if (group && Array.isArray(group.items)) group.items.forEach(function (row) { add(row, group, i); });
      });
      if (Array.isArray(raw.items)) raw.items.forEach(function (row) {
        var i = Array.isArray(row) ? Number(row[kind === 'inline' ? 3 : 2]) || 0 : 0;
        var group = Array.isArray(row) ? groups[i] : (row && row.groupId ? groups.find(function (g) {
          return g && String(g.id) === String(row.groupId);
        }) : groups[0]);
        add(row, group, i);
      });
      if (!items.length) return null;
      function base(value, fallback) {
        var url = resolvePackUrl(value || fallback, sourceUrl);
        return url && (url.endsWith('/') ? url : url + '/');
      }
      return { id: id, name: name, kind: kind, groups: outputGroups, items: items,
        _marketMedia: Boolean(sourceUrl),
        order: typeof raw.order === 'number' ? raw.order : 100,
        cdnBase: base(raw.cdnBase, legacy ? CDN_BASE : ''),
        reactionCdnBase: base(raw.reactionCdnBase, legacy ? REACTION_BASE : '') };
    }

    function parseMarketRegistry(raw, registryUrl) {
      if (!raw || !resolvePackUrl(registryUrl)) return null;
      if (Array.isArray(raw.packs)) {
        if (raw.v !== 1 || !SAFE_ID.test(raw.id || '') || typeof raw.name !== 'string' || !raw.name.trim()) return null;
        var seen = new Set();
        var packs = raw.packs.reduce(function (out, p) {
          if (!p || typeof p.id !== 'string' || !SAFE_ID.test(p.id) || typeof p.name !== 'string' || !p.name.trim() || seen.has(p.id)) return out;
          var url = resolvePackUrl(p.packUrl || p.url, registryUrl);
          if (!url || (p.kind && !['inline', 'sticker-image'].includes(p.kind))) return out;
          seen.add(p.id);
          var probeKeys = Array.isArray(p.probeKeys)
            ? p.probeKeys.map(function (k) { return String(k || '').trim(); })
              .filter(function (k) { return INLINE_KEY.test(k) && !IMAGE_ASSET_KEY.test(k); }).slice(0, 8)
            : [];
          out.push({ id: p.id, name: p.name, description: cleanLabel(p.description), scope: p.scope,
            probeKeys: probeKeys,
            kind: p.kind || 'inline', count: Number.isSafeInteger(p.count) && p.count >= 0 ? p.count : null,
            tags: Array.isArray(p.tags) ? p.tags.filter(function (tag) { return typeof tag === 'string'; }) : [],
            coverUrl: resolvePackUrl(p.coverUrl, registryUrl), version: String(p.version || ''), packUrl: url });
          return out;
        }, []);
        if (raw.packs.length && !packs.length) return null;
        return { id: raw.id, name: raw.name, description: cleanLabel(raw.description), updatedAt: raw.updatedAt, packs: packs };
      }
      var cat = normalizeRemoteCatalog(raw, registryUrl);
      if (!cat) return null;
      var desc = cleanLabel(raw.description);
      var singleProbes = Array.isArray(raw.probeKeys)
        ? raw.probeKeys.map(function (k) { return String(k || '').trim(); })
          .filter(function (k) { return INLINE_KEY.test(k) && !IMAGE_ASSET_KEY.test(k); }).slice(0, 8)
        : [];
      return { id: cat.id, name: cat.name, description: desc, packs: [{ id: cat.id, name: cat.name, description: desc,
        kind: cat.kind, scope: raw.scope, probeKeys: singleProbes, count: cat.items.length,
        coverUrl: resolvePackUrl(raw.coverUrl, registryUrl),
        tags: Array.isArray(raw.tags) ? raw.tags.filter(function (tag) { return typeof tag === 'string'; }) : [],
        version: String(raw.version || ''), packUrl: registryUrl, catalog: cat }] };
    }

    var IMPORT_ATTRS = ['data-lark-emoji-key', 'data-emotion-key', 'data-emoji-key', 'data-emoji', 'data-emotion'];

    function extractImageKeyFromSrc(src) {
      var s = String(src || '').trim();
      if (!s) return '';
      var m = s.match(/[?&]key=([^&#]+)/);
      if (m) {
        var decoded = '';
        try { decoded = decodeURIComponent(m[1]); } catch (e) { decoded = m[1]; }
        decoded = decoded.replace(/_MIDDLE_WEBP|_MIDDLE$/i, '');
        if (SAFE_IMAGE_KEY.test(decoded)) return decoded;
      }
      var m2 = s.match(/(?:^|\/)((?:v[23]|img)_[A-Za-z0-9_-]{4,})(?=[?#./]|$)/i);
      if (m2) {
        var k2 = m2[1].replace(/_MIDDLE_WEBP|_MIDDLE$/i, '');
        if (SAFE_IMAGE_KEY.test(k2)) return k2;
      }
      var m3 = s.match(/(?:^|\/)(emoji_[\w.-]+\.png)(?=[?#]|$)/i);
      if (m3 && SAFE_IMAGE_KEY.test(m3[1])) return m3[1];
      return '';
    }

    function importHtml(html) {
      var template = document.createElement('template');
      // Template contents are inert; never attach clipboard nodes to the page.
      if (!template.content) return [];
      template.innerHTML = html;
      return Array.from(template.content.querySelectorAll(IMPORT_ATTRS.map(function (a) { return '[' + a + ']'; }).join(',')))
        .map(function (el) {
          var key = IMPORT_ATTRS.map(function (a) { return (el.getAttribute(a) || '').trim(); }).find(function (v) {
            return INLINE_KEY.test(v) && !IMAGE_ASSET_KEY.test(v);
          });
          var img = el.tagName === 'IMG'
            ? el
            : (el.querySelector('img') || (el.parentElement && el.parentElement.querySelector('img')));
          var src = (img && img.getAttribute('src')) || '';
          var imageKey = extractImageKeyFromSrc(src);
          var label = el.getAttribute('title') || el.getAttribute('aria-label') || el.getAttribute('alt') ||
          (img && (img.getAttribute('title') || img.getAttribute('aria-label') || img.getAttribute('alt'))) || el.textContent;
          return { key: key, label: label, imageKey: imageKey };
        }).filter(function (it) { return it.key; });
    }

    function tableCells(line, delimiter) {
      if (delimiter === '|') return line.replace(/^\||\|$/g, '').split('|');
      var cells = [''];
      var quoted = false;
      for (var i = 0; i < line.length; i++) {
        var ch = line[i];
        var cell = cells.length - 1;
        if (ch === '"' && (quoted || !cells[cell].trim())) {
          if (quoted && line[i + 1] === '"') { cells[cell] += ch; i++; }
          else quoted = !quoted;
        } else if (ch === delimiter && !quoted) cells.push('');
        else cells[cell] += ch;
      }
      return cells;
    }

    function parseEmojiImportInput(text, html) {
      var result = { inlineItems: [], imageKeys: [], catalog: null };
      var byKey = new Map();
      var images = new Set();
      function record(key, label, imageKey, source) {
        key = String(key || '').trim();
        imageKey = String(imageKey || '').trim();
        if (IMAGE_ASSET_KEY.test(key)) { if (SAFE_IMAGE_KEY.test(key)) images.add(key); return; }
        if (!key) { if (SAFE_IMAGE_KEY.test(imageKey)) images.add(imageKey); return; }
        if (key.length > 128) return;
        var it = byKey.get(key);
        label = cleanLabel(label) || key;
        if (!it) {
          it = { key: key, label: label, imageKey: '' };
          byKey.set(key, it);
          result.inlineItems.push(it);
        }
        if (it.label === key) it.label = label;
        if (!it.imageKey && SAFE_IMAGE_KEY.test(imageKey)) it.imageKey = imageKey;
        if (source) {
          var url = resolvePackUrl(source.imageUrl);
          if (url) it.imageUrl = url;
          if (typeof source.addedAt === 'number') it.addedAt = source.addedAt;
        }
      }
      function add(it) { record(it.key || it.id || it.emojiKey, it.label || it.text, it.imageKey, it); }
      var raw = String(text || '').trim();
      var isHtml = /^</.test(raw);
      var fromHtml = (html || isHtml) && typeof document.createElement === 'function' ? importHtml(html || raw) : [];
      if (fromHtml.length) fromHtml.forEach(add);
      else if (!isHtml && /^[\[{]/.test(raw)) {
        var data;
        try { data = JSON.parse(raw); } catch (e) { return result; }
        result.catalog = normalizeRemoteCatalog(data);
        var rows = result.catalog ? result.catalog.items : (Array.isArray(data) ? data : data && data.items);
        if (Array.isArray(rows)) rows.forEach(function (it) { if (it && typeof it === 'object') add(it); });
      } else if (!isHtml) {
        var headers = {};
        var markdown = /^\s*\|?\s*:?-{3,}:?\s*\|\s*:?-{3,}:?[\s|:\-]*$/m.test(raw);
        raw.split(/\r?\n/).forEach(function (line) {
          line = line.trim();
          if (!line) return;
          var eq = line.match(/^([^\s,，;；=]+)=(.+)$/);
          var assignment = eq && eq[2].match(/^("(?:[^"\\]|\\.)*"|[^\s,，;；|]+)(?:\|([A-Za-z0-9_.-]{1,256}))?$/);
          if (assignment) {
            var label = assignment[1];
            if (label[0] === '"') { try { label = JSON.parse(label); } catch (e) {} }
            record(eq[1], label, assignment[2]);
            return;
          }
          var delimiter = line.includes('\t') ? '\t' : (markdown && line.includes('|')) || /^\|.*\|$/.test(line) ? '|' : line.includes(',') ? ',' : '';
          var cells = delimiter ? tableCells(line, delimiter).map(function (cell) { return cell.trim(); }) : [];
          if (cells.length && cells.every(function (cell) { return /^:?-{3,}:?$/.test(cell); })) return;
          var h = cells.map(function (cell) {
            if (/^(?:key|emojikey|表情键|表情key)$/i.test(cell)) return 'key';
            if (/^(?:label|name|名称|表情名称)$/i.test(cell)) return 'label';
            if (/^(?:imagekey|图片key|图片键)$/i.test(cell)) return 'image';
            return '';
          });
          if (h.filter(Boolean).length >= 2) { headers[delimiter] = h; return; }
          var image = cells.findIndex(function (cell) { return SAFE_IMAGE_KEY.test(cell) && IMAGE_ASSET_KEY.test(cell); });
          var keyIndices = cells.map(function (cell, i) { return TABLE_KEY.test(cell) && !IMAGE_ASSET_KEY.test(cell) ? i : -1; })
            .filter(function (i) { return i >= 0; });
          var header = headers[delimiter];
          var k = header && header.includes('key') ? header.indexOf('key') : keyIndices.find(function (i) { return /^\d{5,}$/.test(cells[i]); });
          if (k == null) k = keyIndices.find(function (i) { return /^[A-Z][A-Z0-9_-]*$/.test(cells[i]); });
          if (k == null) k = keyIndices[keyIndices.length - 1];
          var table = delimiter && (delimiter !== ',' || header || (cells.length === 3 && image >= 0 && cells.some(function (cell, i) {
            return i !== image && i !== k && (!TABLE_KEY.test(cell) || line.includes('"'));
          })) ||
            (cells.length === 2 && (line.includes('"') || (k != null && cells.some(function (cell, i) {
              return i !== k && i !== image && /[^\x00-\x7f]/.test(cell) && !cell.includes('=');
            })))));
          if (table) {
            if (header && header.includes('image')) image = header.indexOf('image');
            var l = header && header.includes('label') ? header.indexOf('label') : cells.findIndex(function (cell, i) {
              return cell && i !== k && i !== image;
            });
            record(keyIndices.includes(k) ? cells[k] : '', cells[l], cells[image]);
            return;
          }
          var parsed = parseKeysInput(line);
          parsed.entries.forEach(function (it) {
            var parts = it.label.split('|');
            record(it.key, parts[0], parts[1]);
          });
          parsed.imageKeys.forEach(function (imageKey) { record(imageKey); });
        });
      }
      result.imageKeys = Array.from(images);
      return result;
    }

    // ---------- State ----------
    var state = {
      favorites: [],
      catalogs: [],
      localCatalogs: [],
      installedCatalogs: [],
      markets: [],
      activeMarket: '',
      marketForm: false,
      marketInput: '',
      marketMessage: '',
      marketPreview: null,
      marketQuery: '',
      importDraft: '',
      importHint: '',
      open: false,
      view: 'favorites',
      userSelectedTab: false,
      editing: false,
      addingOpen: false,
      query: '',
      activeCatalogId: '',
      activeGroupId: '',
      shownLimit: PAGE_SIZE,
      dark: false,
      lastPanel: null,
      lastEditor: null,
      lastPanelHooks: null,
      liveStampSeen: '',
      liveInFlight: false,
      liveApplied: false,
      lastLiveError: '',
      lastProbeError: '',
    };

    // ---------- Market persistence, SDK permission probe, and lazy fetch ----------
    var EMOJI_PROBE_CMD = '4140|im.v1.GetEmojisRequest|im.v1.GetEmojisResponse|1|GET_EMOJIS';
    var REGISTRY_CACHE_TTL_MS = 10 * 60 * 1000;
    var probeCache = Object.create(null);
    var probePending = new Set();
    var backfillAttempted = new Set();
    var backfillPending = new Set();
    var configuredMarkets = [];
    var subscriptions = [];
    var registries = new Map();
    var registryRequests = new Map();
    var packRequests = new Map();
    var memoryCache = new Map();
    var dbPromise;
    var installedReady;
    var installedWrites = Promise.resolve();
    var marketBusy = false;
    var installing = new Set();

    function readStorage(key) {
      try { return JSON.parse(window.localStorage.getItem(key)); } catch (e) { return null; }
    }

    function writeStorage(key, value) {
      try { window.localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
    }

    function marketDatabase() {
      if (!dbPromise) dbPromise = new Promise(function (resolve) {
        try {
          var request = window.indexedDB.open(MARKET_CACHE_NAME, 1);
          var blocked = false;
          request.onupgradeneeded = function () {
            request.result.createObjectStore('packs');
            request.result.createObjectStore('installed');
          };
          request.onsuccess = function () {
            var db = request.result;
            if (blocked) db.close();
            else {
              db.onversionchange = function () { db.close(); dbPromise = null; };
              resolve(db);
            }
          };
          request.onerror = function () { resolve(null); };
          request.onblocked = function () { blocked = true; resolve(null); };
        } catch (e) { resolve(null); }
      });
      return dbPromise;
    }

    async function marketStorage(store, key, value) {
      var write = arguments.length === 3;
      var fallbackKey = MARKET_CACHE_NAME + ':' + store + ':' + key;
      if (memoryCache.has(fallbackKey) && !write) return memoryCache.get(fallbackKey);
      var fallback = write ? null : readStorage(fallbackKey);
      if (fallback != null) return fallback;
      var db = await marketDatabase();
      if (db) {
        try {
          var found = await new Promise(function (resolve, reject) {
            var tx = db.transaction(store, write ? 'readwrite' : 'readonly');
            var objectStore = tx.objectStore(store);
            var request = write ? objectStore.put(value, key) : objectStore.get(key);
            tx.onabort = tx.onerror = function () { reject(tx.error); };
            tx.oncomplete = function () { resolve(request.result); };
          });
          if (write || found !== undefined) {
            if (write) {
              memoryCache.delete(fallbackKey);
              try { window.localStorage.removeItem(fallbackKey); } catch (e) {}
            }
            return write ? value : found;
          }
        } catch (e) {}
      }
      if (!write) return null;
      memoryCache.set(fallbackKey, value);
      writeStorage(fallbackKey, value);
      return value;
    }

    function mergeInstalledCatalogs() {
      var catalogs = new Map();
      state.localCatalogs.concat(state.installedCatalogs).forEach(function (cat) {
        if (!catalogs.has(cat.id)) catalogs.set(cat.id, cat);
      });
      if (state.view === 'catalog' && !catalogs.has(state.activeCatalogId)) state.activeGroupId = '';
      state.catalogs = Array.from(catalogs.values());
      syncDebugHandle();
    }

    function setInstalledCatalog(id, cat, marketInstalled) {
      var operation = installedWrites.then(async function () {
        await installedReady;
        var next = state.installedCatalogs.filter(function (it) { return it.id !== id; });
        if (cat) next.push(Object.assign({}, cat, { _marketInstalled: marketInstalled }));
        await marketStorage('installed', 'catalogs', next);
        state.installedCatalogs = next;
        mergeInstalledCatalogs();
        if (state.open && state.view !== 'favorites') renderPanel();
      });
      installedWrites = operation.catch(function () {});
      return operation;
    }

    function syncMarketSources() {
      var sources = new Map([[BUILTIN_MARKET.url, BUILTIN_MARKET]]);
      configuredMarkets.concat(subscriptions).forEach(function (entry) {
        var url = entry && resolvePackUrl(entry.url);
        if (!url || url === BUILTIN_MARKET.url) return;
        if (entry.removed) sources.delete(url);
        else sources.set(url, { url: url, name: cleanLabel(entry.name) || (sources.get(url) || {}).name || '' });
      });
      state.markets = Array.from(sources.values());
      if (!sources.has(state.activeMarket)) state.activeMarket = '';
      if (state.open && state.view === 'market') refreshMarkets(false);
    }

    async function fetchMarketJson(url, force) {
      if (!resolvePackUrl(url)) throw new Error('仅支持 HTTPS 链接');
      var response;
      try {
        response = await fetch(url, { cache: force ? 'reload' : 'default', credentials: 'omit',
          redirect: 'follow', referrerPolicy: 'no-referrer' });
      } catch (e) { throw new Error('请求失败，请检查网络或跨域 (CORS)'); }
      if (response.url && !resolvePackUrl(response.url)) throw new Error('仅支持 HTTPS 链接');
      if (!response.ok) throw new Error('请求失败 (HTTP ' + response.status + ')');
      var text = await response.text();
      try { return { data: JSON.parse(text), url: response.url || url }; }
      catch (e) { throw new Error('链接没有返回有效 JSON'); }
    }

    async function fetchRegistry(source, force) {
      var urls = [source.url, source.fallbackUrl].filter(Boolean);
      var lastError;
      for (var i = 0; i < urls.length; i++) {
        try {
          var response = await fetchMarketJson(urls[i], force);
          var registry = parseMarketRegistry(response.data, response.url);
          if (!registry) throw new Error('JSON 不是有效的市场索引或词库');
          registry.fetchedAt = Date.now();
          await marketStorage('packs', 'registry:' + source.url, registry);
          return registry;
        } catch (e) { lastError = e; }
      }
      throw lastError;
    }

    function renderMarketIfOpen() {
      if (state.open && state.view === 'market') renderPanel();
    }

    function getSdkCall() {
      try {
        var api = window.LarkAPI;
        if (api && api.transport && typeof api.transport.callSdkApi === 'function') {
          return api.transport.callSdkApi.bind(api.transport);
        }
      } catch (e) {}
      return null;
    }

    function collectProbeKeys(registry) {
      var out = [];
      if (!registry || !Array.isArray(registry.packs)) return out;
      registry.packs.forEach(function (pack) {
        if (pack && pack.scope === 'tenant' && Array.isArray(pack.probeKeys)) {
          pack.probeKeys.forEach(function (k) {
            if (k && probeCache[k] === undefined && !probePending.has(k) && out.indexOf(k) === -1) out.push(k);
          });
        }
      });
      return out;
    }

    function probeEmojiKeys(keys) {
      var batch = (keys || []).filter(function (k) {
        return k && probeCache[k] === undefined && !probePending.has(k);
      });
      if (!batch.length) return Promise.resolve();
      var callSdk = getSdkCall();
      if (!callSdk) {
        batch.forEach(function (k) { probeCache[k] = false; });
        return Promise.resolve();
      }
      batch.forEach(function (k) { probePending.add(k); });
      return Promise.resolve().then(function () {
        return callSdk(EMOJI_PROBE_CMD, { triggerKeys: batch }, { parentContextId: '', collectTrace: false });
      }).then(function (res) {
        var payload = (res && res.data && typeof res.data === 'object') ? res.data : res;
        var emojisMap = (payload && (payload.emojis || payload.emojiResources)) || {};
        batch.forEach(function (k) {
          var entry = emojisMap && Object.prototype.hasOwnProperty.call(emojisMap, k) ? emojisMap[k] : null;
          probeCache[k] = Boolean(entry && typeof entry === 'object' && !entry.isDeleted &&
            (entry.imageKey || entry.text || Object.keys(entry).length > 0));
        });
        state.lastProbeError = '';
      }).catch(function (err) {
        state.lastProbeError = err && err.message ? err.message : String(err || 'probe failed');
      }).finally(function () {
        batch.forEach(function (k) { probePending.delete(k); });
        syncDebugHandle();
        renderMarketIfOpen();
      });
    }

    function isPackPermitted(pack) {
      if (!pack || pack.scope !== 'tenant' || !Array.isArray(pack.probeKeys) || !pack.probeKeys.length) return true;
      return pack.probeKeys.some(function (k) { return probeCache[k] === true; });
    }

    function findImageKeyInCatalogs(key) {
      for (var i = 0; i < state.catalogs.length; i++) {
        var cat = state.catalogs[i];
        if (!cat || cat.kind !== 'inline' || !Array.isArray(cat.items)) continue;
        for (var j = 0; j < cat.items.length; j++) {
          if (cat.items[j].key === key && cat.items[j].imageKey) return cat.items[j].imageKey;
        }
      }
      return '';
    }

    function backfillFavoritesMetadata(onlyKeys) {
      var filterSet = Array.isArray(onlyKeys) ? new Set(onlyKeys) : null;
      var syncChanged = false;
      var needSdk = [];
      for (var i = 0; i < state.favorites.length; i++) {
        var fav = state.favorites[i];
        if (!fav || !fav.key) continue;
        if (filterSet && !filterSet.has(fav.key)) continue;
        if (fav.imageKey || fav.imageUrl) continue;
        var localKey = findImageKeyInCatalogs(fav.key);
        if (localKey && SAFE_IMAGE_KEY.test(localKey)) {
          fav.imageKey = localKey;
          syncChanged = true;
          continue;
        }
        if (!backfillAttempted.has(fav.key) && !backfillPending.has(fav.key) && needSdk.indexOf(fav.key) === -1) {
          needSdk.push(fav.key);
        }
      }
      if (syncChanged) {
        saveFavoritesToStorage();
        syncDebugHandle();
        if (state.open && state.view === 'favorites') renderPanel();
      }
      if (!needSdk.length) return Promise.resolve();
      var callSdk = getSdkCall();
      if (!callSdk) return Promise.resolve();
      needSdk.forEach(function (k) { backfillPending.add(k); });
      return Promise.resolve().then(function () {
        return callSdk(EMOJI_PROBE_CMD, { triggerKeys: needSdk }, { parentContextId: '', collectTrace: false });
      }).then(function (res) {
        var payload = (res && res.data && typeof res.data === 'object') ? res.data : res;
        var emojisMap = (payload && (payload.emojis || payload.emojiResources)) || {};
        var byEntryKey = Object.create(null);
        var byLowerKey = Object.create(null);
        Object.keys(emojisMap).forEach(function (ek) {
          var val = emojisMap[ek];
          if (val && typeof val === 'object') {
            byLowerKey[ek.toLowerCase()] = val;
            if (val.key) {
              byEntryKey[val.key] = val;
              byLowerKey[String(val.key).toLowerCase()] = val;
            }
          }
        });
        var changed = false;
        needSdk.forEach(function (k) {
          backfillAttempted.add(k);
          var entry = Object.prototype.hasOwnProperty.call(emojisMap, k)
            ? emojisMap[k]
            : (byEntryKey[k] || byLowerKey[k.toLowerCase()]);
          if (!entry || typeof entry !== 'object' || entry.isDeleted) return;
          var imgKey = String(entry.imageKey || entry.image_key || '').trim();
          var label = cleanLabel(entry.text || entry.i18nText || '');
          for (var f = 0; f < state.favorites.length; f++) {
            var item = state.favorites[f];
            if (item.key !== k) continue;
            if (!item.imageKey && imgKey && SAFE_IMAGE_KEY.test(imgKey)) {
              item.imageKey = imgKey;
              changed = true;
            }
            if ((!item.label || item.label === item.key) && label) {
              item.label = label;
              changed = true;
            }
          }
        });
        if (changed) {
          saveFavoritesToStorage();
          syncDebugHandle();
          if (state.open && state.view === 'favorites') renderPanel();
        }
      }).catch(function () {
        // Transient SDK error: keep keys eligible for retry on next panel open
      }).finally(function () {
        needSdk.forEach(function (k) { backfillPending.delete(k); });
      });
    }

    function refreshMarkets(force) {
      if (force) {
        Object.keys(probeCache).forEach(function (k) { delete probeCache[k]; });
      }
      state.markets.forEach(function (source) {
        if ((!force && registries.has(source.url)) || registryRequests.has(source.url)) {
          var existing = registries.get(source.url);
          if (existing && existing.registry) probeEmojiKeys(collectProbeKeys(existing.registry));
          return;
        }
        var cacheKey = 'registry:' + source.url;
        var request = (async function () {
          var cached = null;
          try {
            cached = !force ? await marketStorage('packs', cacheKey) : null;
            if (cached) {
              registries.set(source.url, { registry: cached });
              probeEmojiKeys(collectProbeKeys(cached));
              renderMarketIfOpen();
              var freshEnough = typeof cached.fetchedAt === 'number' && (Date.now() - cached.fetchedAt) < REGISTRY_CACHE_TTL_MS;
              if (freshEnough) return;
            }
            var live = await fetchRegistry(source, force);
            registries.set(source.url, { registry: live });
            probeEmojiKeys(collectProbeKeys(live));
          } catch (e) {
            var previous = registries.get(source.url);
            var registry = (previous && previous.registry) || cached || await marketStorage('packs', cacheKey);
            registries.set(source.url, { registry: registry, error: cached ? '' : e.message });
            if (registry) probeEmojiKeys(collectProbeKeys(registry));
          }
        })();
        registryRequests.set(source.url, request);
        request.finally(function () {
          registryRequests.delete(source.url);
          renderMarketIfOpen();
        });
      });
    }

    async function loadMarketPack(pack) {
      if (pack.catalog) return pack.catalog;
      var key = 'pack:' + JSON.stringify([pack.packUrl, pack.id, pack.kind, pack.version]);
      if (!packRequests.has(key)) {
        var request = (async function () {
          var cached = await marketStorage('packs', key);
          if (cached) return cached;
          var data = await fetchMarketJson(pack.packUrl, true);
          var cat = normalizeRemoteCatalog(data.data, data.url);
          if (!cat || cat.kind !== pack.kind || (!Array.isArray(data.data.emojiData) && cat.id !== pack.id)) {
            throw new Error('词库内容与市场索引不匹配');
          }
          cat.id = pack.id;
          return marketStorage('packs', key, cat);
        })();
        packRequests.set(key, request);
      }
      try { return await packRequests.get(key); }
      finally { packRequests.delete(key); }
    }

    function loadFavoritesFromStorage() {
      try {
        var raw = window.localStorage.getItem(FAV_LS_KEY);
        if (!raw) return [];
        var parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return mergeFavorites([], parsed).items;
      } catch (e) {
        return [];
      }
    }

    function saveFavoritesToStorage() {
      try {
        window.localStorage.setItem(FAV_LS_KEY, JSON.stringify(state.favorites));
      } catch (e) {}
    }

    function favoriteKeySet() {
      var set = Object.create(null);
      for (var i = 0; i < state.favorites.length; i++) set[state.favorites[i].key] = true;
      return set;
    }

    // ---------- Styles ----------
    var CSS = [
      '#' + PORTAL_ID + '{',
      '  --lie-bg:#ffffff;',
      '  --lie-surface:#f5f6f7;',
      '  --lie-border:rgba(31,35,41,0.12);',
      '  --lie-divider:rgba(31,35,41,0.08);',
      '  --lie-text:#1f2329;',
      '  --lie-muted:#646a73;',
      '  --lie-placeholder:#8f959e;',
      '  --lie-hover:rgba(31,35,41,0.07);',
      '  --lie-pressed:rgba(31,35,41,0.12);',
      '  --lie-selected:rgba(51,112,255,0.12);',
      '  --lie-primary:#3370ff;',
      '  --lie-primary-fg:#ffffff;',
      '  --lie-yellow:#f5a623;',
      '  --lie-green:#2ea121;',
      '  --lie-danger:#d93025;',
      '  --lie-shadow:0 8px 28px rgba(31,35,41,0.16),0 0 1px rgba(31,35,41,0.12);',
      '  position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none;',
      '  font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB",sans-serif;',
      '  color:var(--lie-text);',
      '}',
      '#' + PORTAL_ID + '[data-theme="dark"]{',
      '  --lie-bg:#242529;',
      '  --lie-surface:#2e3036;',
      '  --lie-border:rgba(255,255,255,0.12);',
      '  --lie-divider:rgba(255,255,255,0.08);',
      '  --lie-text:#ebebec;',
      '  --lie-muted:#a6a8ad;',
      '  --lie-placeholder:#757880;',
      '  --lie-hover:rgba(255,255,255,0.09);',
      '  --lie-pressed:rgba(255,255,255,0.14);',
      '  --lie-selected:rgba(110,160,255,0.22);',
      '  --lie-primary:#6ea0ff;',
      '  --lie-primary-fg:#ffffff;',
      '  --lie-yellow:#ffc60a;',
      '  --lie-green:#36b34a;',
      '  --lie-danger:#ff7b72;',
      '  --lie-shadow:0 10px 32px rgba(0,0,0,0.46),0 0 1px rgba(255,255,255,0.14);',
      '}',
      '#' + PORTAL_ID + ' *{box-sizing:border-box;}',
      '#' + PORTAL_ID + ' .lie-fab{',
      '  position:fixed;display:none;align-items:center;gap:5px;height:28px;padding:0 10px;',
      '  border-radius:999px;border:1px solid var(--lie-border);background:var(--lie-bg);',
      '  color:var(--lie-text);font-size:12px;font-weight:500;cursor:pointer;pointer-events:auto;',
      '  box-shadow:var(--lie-shadow);transition:transform .12s,background-color .15s;',
      '}',
      '#' + PORTAL_ID + ' .lie-fab.lie-show{display:inline-flex;}',
      '#' + PORTAL_ID + ' .lie-fab:hover{background:var(--lie-surface);transform:translateY(-1px);}',
      '#' + PORTAL_ID + ' .lie-fab-star{color:var(--lie-yellow);font-size:13px;line-height:1;}',
      '#' + PORTAL_ID + ' .lie-panel{',
      '  position:fixed;display:none;flex-direction:column;border-radius:10px;',
      '  background:var(--lie-bg);border:1px solid var(--lie-border);box-shadow:var(--lie-shadow);',
      '  overflow:hidden;pointer-events:auto;color:var(--lie-text);',
      '}',
      '#' + PORTAL_ID + ' .lie-panel.lie-open{display:flex;}',
      '#' + PORTAL_ID + ' .lie-topbar{',
      '  display:flex;align-items:center;justify-content:space-between;gap:6px;',
      '  padding:8px 12px 6px;border-bottom:1px solid var(--lie-divider);flex:0 0 auto;',
      '}',
      '#' + PORTAL_ID + ' .lie-tabs{display:flex;align-items:center;gap:4px;min-width:0;}',
      '#' + PORTAL_ID + ' .lie-tab{',
      '  display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 8px;border:0;',
      '  border-radius:6px;background:transparent;color:var(--lie-muted);font-size:12px;',
      '  cursor:pointer;white-space:nowrap;',
      '}',
      '#' + PORTAL_ID + ' .lie-tab:hover{background:var(--lie-hover);color:var(--lie-text);}',
      '#' + PORTAL_ID + ' .lie-tab[data-active="true"]{background:var(--lie-selected);color:var(--lie-primary);font-weight:500;}',
      '#' + PORTAL_ID + ' .lie-actions{display:flex;align-items:center;gap:2px;flex:0 0 auto;}',
      '#' + PORTAL_ID + ' .lie-btn{',
      '  display:inline-flex;align-items:center;justify-content:center;gap:3px;height:24px;',
      '  padding:0 7px;border:0;border-radius:5px;background:transparent;color:var(--lie-muted);',
      '  font-size:12px;cursor:pointer;white-space:nowrap;',
      '}',
      '#' + PORTAL_ID + ' .lie-btn:hover{background:var(--lie-hover);color:var(--lie-text);}',
      '#' + PORTAL_ID + ' .lie-btn[data-done="true"]{color:var(--lie-primary);font-weight:500;}',
      '#' + PORTAL_ID + ' .lie-search-wrap{padding:6px 12px 4px;flex:0 0 auto;}',
      '#' + PORTAL_ID + ' .lie-search{',
      '  width:100%;height:30px;padding:0 10px;border-radius:6px;border:1px solid var(--lie-border);',
      '  background:var(--lie-surface);color:var(--lie-text);font-size:12px;outline:none;',
      '}',
      '#' + PORTAL_ID + ' .lie-search:focus{border-color:var(--lie-primary);}',
      '#' + PORTAL_ID + ' .lie-search::placeholder{color:var(--lie-placeholder);}',
      '#' + PORTAL_ID + ' .lie-add-form{',
      '  display:flex;align-items:center;gap:6px;padding:4px 12px 6px;flex:0 0 auto;',
      '}',
      '#' + PORTAL_ID + ' .lie-add-input{',
      '  flex:1;min-width:0;height:28px;padding:0 8px;border-radius:6px;border:1px solid var(--lie-border);',
      '  background:transparent;color:var(--lie-text);font-size:12px;outline:none;',
      '}',
      '#' + PORTAL_ID + ' .lie-add-input:focus{border-color:var(--lie-primary);}',
      '#' + PORTAL_ID + ' textarea.lie-add-input{min-height:98px;line-height:1.5;resize:vertical;padding:7px 9px;}',
      '#' + PORTAL_ID + ' .lie-hint.lie-import-hint{padding:2px 12px 6px;white-space:normal;color:var(--lie-green);}',
      '#' + PORTAL_ID + ' .lie-hint.lie-error{color:var(--lie-danger);white-space:normal;padding:4px 4px 6px;}',
      '#' + PORTAL_ID + ' .lie-add-submit{',
      '  height:28px;padding:0 10px;border:0;border-radius:6px;background:var(--lie-primary);',
      '  color:var(--lie-primary-fg);font-size:12px;cursor:pointer;flex:0 0 auto;',
      '}',
      '#' + PORTAL_ID + ' .lie-sources{',
      '  display:flex;align-items:center;gap:4px;padding:4px 12px 4px;overflow-x:auto;',
      '  scrollbar-width:none;flex:0 0 auto;',
      '}',
      '#' + PORTAL_ID + ' .lie-sources::-webkit-scrollbar{display:none;}',
      '#' + PORTAL_ID + ' .lie-source{',
      '  display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 8px;border:0;',
      '  border-radius:6px;background:transparent;color:var(--lie-muted);font-size:12px;',
      '  cursor:pointer;white-space:nowrap;flex:0 0 auto;',
      '}',
      '#' + PORTAL_ID + ' .lie-source:hover{background:var(--lie-hover);color:var(--lie-text);}',
      '#' + PORTAL_ID + ' .lie-source[data-active="true"]{background:var(--lie-selected);color:var(--lie-primary);font-weight:500;}',
      '#' + PORTAL_ID + ' .lie-source-count{font-size:11px;opacity:.88;}',
      '#' + PORTAL_ID + ' .lie-groups{',
      '  display:flex;align-items:center;gap:4px;margin:0 12px;padding:2px 0 6px;overflow-x:auto;',
      '  border-bottom:1px solid var(--lie-divider);scrollbar-width:none;flex:0 0 auto;',
      '}',
      '#' + PORTAL_ID + ' .lie-groups::-webkit-scrollbar{display:none;}',
      '#' + PORTAL_ID + ' .lie-groups[data-fade="right"]{-webkit-mask-image:linear-gradient(to right,#000 0,#000 calc(100% - 22px),transparent 100%);mask-image:linear-gradient(to right,#000 0,#000 calc(100% - 22px),transparent 100%);}',
      '#' + PORTAL_ID + ' .lie-groups[data-fade="left"]{-webkit-mask-image:linear-gradient(to right,transparent 0,#000 22px,#000 100%);mask-image:linear-gradient(to right,transparent 0,#000 22px,#000 100%);}',
      '#' + PORTAL_ID + ' .lie-groups[data-fade="both"]{-webkit-mask-image:linear-gradient(to right,transparent 0,#000 20px,#000 calc(100% - 20px),transparent 100%);mask-image:linear-gradient(to right,transparent 0,#000 20px,#000 calc(100% - 20px),transparent 100%);}',
      '#' + PORTAL_ID + ' .lie-group{',
      '  height:22px;line-height:22px;padding:0 8px;border:0;border-radius:999px;background:transparent;',
      '  color:var(--lie-muted);font-size:11px;cursor:pointer;white-space:nowrap;flex:0 0 auto;',
      '}',
      '#' + PORTAL_ID + ' .lie-group:hover{background:var(--lie-hover);color:var(--lie-text);}',
      '#' + PORTAL_ID + ' .lie-group[data-active="true"]{background:var(--lie-selected);color:var(--lie-primary);font-weight:500;}',
      '#' + PORTAL_ID + ' .lie-meta{',
      '  display:flex;align-items:center;justify-content:space-between;gap:8px;',
      '  padding:4px 12px 2px;flex:0 0 auto;',
      '}',
      '#' + PORTAL_ID + ' .lie-hint{font-size:11px;color:var(--lie-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '#' + PORTAL_ID + ' .lie-batch{',
      '  height:20px;padding:0 6px;border:0;border-radius:4px;background:transparent;',
      '  color:var(--lie-primary);font-size:11px;cursor:pointer;white-space:nowrap;flex:0 0 auto;',
      '}',
      '#' + PORTAL_ID + ' .lie-batch:hover{background:var(--lie-hover);}',
      '#' + PORTAL_ID + ' .lie-scroll{flex:1;min-height:0;overflow-y:auto;padding:4px 12px 14px;}',
      '#' + PORTAL_ID + ' .lie-grid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:6px;align-content:start;}',
      '#' + PORTAL_ID + ' .lie-grid--stickers{grid-template-columns:repeat(4,minmax(0,1fr));}',
      '#' + PORTAL_ID + ' .lie-cell{position:relative;display:flex;min-width:0;}',
      '#' + PORTAL_ID + ' .lie-pick{',
      '  width:100%;height:68px;padding:8px 5px 4px;border:0;border-radius:8px;background:transparent;',
      '  color:var(--lie-text);cursor:pointer;display:flex;flex-direction:column;align-items:center;',
      '  justify-content:center;gap:4px;min-width:0;transition:background-color .15s,transform .12s;',
      '}',
      '#' + PORTAL_ID + ' .lie-pick:hover{background:var(--lie-hover);}',
      '#' + PORTAL_ID + ' .lie-pick:hover .lie-media img{transform:scale(1.08);}',
      '#' + PORTAL_ID + ' .lie-pick:active{transform:scale(.95);}',
      '#' + PORTAL_ID + ' .lie-media{width:100%;height:34px;padding:0 2px;display:flex;align-items:center;justify-content:center;}',
      '#' + PORTAL_ID + ' .lie-media img{height:34px;width:auto;max-width:100%;object-fit:contain;transition:transform .18s;pointer-events:none;}',
      '#' + PORTAL_ID + ' .lie-fallback{font-size:12px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '#' + PORTAL_ID + ' .lie-label{font-size:11px;line-height:14px;color:var(--lie-muted);max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '#' + PORTAL_ID + ' .lie-remove{',
      '  position:absolute;top:2px;right:2px;width:17px;height:17px;border:0;border-radius:50%;',
      '  background:rgba(31,35,41,0.78);color:#fff;font-size:11px;line-height:1;cursor:pointer;',
      '  display:flex;align-items:center;justify-content:center;padding:0;',
      '}',
      '#' + PORTAL_ID + ' .lie-star{',
      '  position:absolute;top:2px;right:2px;width:17px;height:17px;border-radius:50%;',
      '  border:1px solid var(--lie-border);background:var(--lie-bg);color:var(--lie-muted);',
      '  font-size:11px;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center;',
      '  padding:0;opacity:0;transition:opacity .14s,color .14s;',
      '}',
      '#' + PORTAL_ID + ' .lie-star[data-starred="true"]{color:var(--lie-yellow);opacity:1;}',
      '#' + PORTAL_ID + ' .lie-cell:hover .lie-star,#' + PORTAL_ID + ' .lie-star:focus-visible{opacity:1;}',
      '#' + PORTAL_ID + ' .lie-star:hover{color:var(--lie-yellow);}',
      '#' + PORTAL_ID + ' .lie-sticker{',
      '  width:100%;height:82px;padding:6px 4px 4px;border:0;border-radius:8px;background:transparent;',
      '  color:var(--lie-text);cursor:pointer;display:flex;flex-direction:column;align-items:center;',
      '  justify-content:center;gap:4px;min-width:0;transition:background-color .15s,transform .12s;',
      '}',
      '#' + PORTAL_ID + ' .lie-sticker:hover{background:var(--lie-hover);}',
      '#' + PORTAL_ID + ' .lie-sticker:hover img{transform:scale(1.08);}',
      '#' + PORTAL_ID + ' .lie-sticker-media{width:100%;height:50px;padding:0 2px;display:flex;align-items:center;justify-content:center;}',
      '#' + PORTAL_ID + ' .lie-sticker-media img{height:50px;width:auto;max-width:100%;object-fit:contain;transition:transform .18s;pointer-events:none;}',
      '#' + PORTAL_ID + ' .lie-more-wrap{display:flex;justify-content:center;padding:10px 0 2px;}',
      '#' + PORTAL_ID + ' .lie-more{',
      '  height:28px;padding:0 14px;border:0;border-radius:6px;background:var(--lie-hover);',
      '  color:var(--lie-text);font-size:12px;cursor:pointer;',
      '}',
      '#' + PORTAL_ID + ' .lie-more:hover{background:var(--lie-pressed);}',
      '#' + PORTAL_ID + ' .lie-empty{',
      '  display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;',
      '  padding:36px 16px;text-align:center;color:var(--lie-muted);font-size:12px;flex:1;',
      '}',
      '#' + PORTAL_ID + ' .lie-market-tools{display:flex;align-items:center;gap:4px;padding:4px 12px;flex:0 0 auto;}',
      '#' + PORTAL_ID + ' .lie-market-tools .lie-hint{flex:1;}',
      '#' + PORTAL_ID + ' .lie-market-source{display:inline-flex;align-items:center;gap:0;flex:0 0 auto;background:var(--lie-surface);border-radius:6px;padding-right:2px;}',
      '#' + PORTAL_ID + ' .lie-market-source[data-active="true"]{background:var(--lie-selected);color:var(--lie-primary);}',
      '#' + PORTAL_ID + ' .lie-market-source .lie-source{background:transparent;}',
      '#' + PORTAL_ID + ' .lie-market-source .lie-btn{height:22px;padding:0 4px;display:inline-flex;align-items:center;justify-content:center;}',
      '#' + PORTAL_ID + ' .lie-market-source[data-active="true"] .lie-btn{color:var(--lie-primary);}',
      '#' + PORTAL_ID + ' .lie-sources>.lie-source:not([data-active="true"]){background:var(--lie-surface);}',
      '#' + PORTAL_ID + ' .lie-pack{display:flex;align-items:center;gap:8px;padding:8px 4px;border-bottom:1px solid var(--lie-divider);cursor:pointer;}',
      '#' + PORTAL_ID + ' .lie-pack:hover{background:var(--lie-hover);}',
      '#' + PORTAL_ID + ' .lie-pack-cover{width:36px;height:36px;flex:0 0 36px;border-radius:8px;object-fit:cover;background:var(--lie-surface);display:grid;place-items:center;color:var(--lie-primary);}',
      '#' + PORTAL_ID + ' .lie-pack-info{flex:1;min-width:0;font-size:12px;}',
      '#' + PORTAL_ID + ' .lie-pack-title,#' + PORTAL_ID + ' .lie-pack-info .lie-hint{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '#' + PORTAL_ID + ' .lie-pack-badge{display:inline-block;padding:0 4px;border-radius:4px;background:var(--lie-surface);color:var(--lie-muted);font-size:10px;margin:2px 4px 1px 0;}',
      '#' + PORTAL_ID + ' .lie-pack .lie-actions{gap:0;}',
      '#' + PORTAL_ID + ' .lie-toast{',
      '  position:fixed;left:50%;bottom:24px;transform:translateX(-50%);padding:6px 14px;',
      '  border-radius:8px;background:rgba(31,35,41,0.92);color:#fff;font-size:12px;',
      '  box-shadow:0 4px 16px rgba(0,0,0,0.28);pointer-events:none;opacity:0;transition:opacity .18s;',
      '}',
      '#' + PORTAL_ID + ' .lie-toast.lie-show{opacity:1;}',
      '#' + PORTAL_ID + ' .lie-quick-save{',
      '  position:fixed;display:none;align-items:center;gap:4px;height:26px;padding:0 10px;',
      '  border-radius:999px;border:1px solid var(--lie-border);background:var(--lie-bg);',
      '  color:var(--lie-text);font-size:12px;cursor:pointer;pointer-events:auto;',
      '  box-shadow:var(--lie-shadow);',
      '}',
      '#' + PORTAL_ID + ' .lie-quick-save.lie-show{display:inline-flex;}',
      '#' + PORTAL_ID + ' .lie-quick-save:hover{background:var(--lie-surface);}',
    ].join('\n');

    // ---------- React fiber bridge (read-only) ----------
    function fiberOf(el) {
      if (!el) return null;
      try {
        var keys = Object.keys(el);
        for (var i = 0; i < keys.length; i++) {
          var k = keys[i];
          if (k.indexOf('__reactFiber$') === 0 || k.indexOf('__reactInternalInstance$') === 0) {
            return el[k];
          }
        }
      } catch (e) {}
      return null;
    }

    function isEditorLike(ed) {
      return Boolean(ed && typeof ed === 'object' && typeof ed.execCommand === 'function');
    }

    function findEditorFromEl(el) {
      var node = fiberOf(el);
      var depth = 0;
      while (node && depth < 50) {
        var mp = node.memoizedProps;
        if (mp) {
          if (isEditorLike(mp.editor)) return mp.editor;
          if (isEditorLike(mp.value)) return mp.value;
        }
        var sn = node.stateNode;
        if (sn && typeof sn === 'object' && !sn.nodeType) {
          if (isEditorLike(sn.editor)) return sn.editor;
          if (sn.props && isEditorLike(sn.props.editor)) return sn.props.editor;
        }
        node = node.return;
        depth++;
      }
      return null;
    }

    function findPanelHooks(panelEl) {
      var hooks = { addEmoji: null, editor: null, onEmojiClick: null };
      var node = fiberOf(panelEl);
      var depth = 0;
      while (node && depth < 60) {
        var sn = node.stateNode;
        if (sn && typeof sn === 'object' && !sn.nodeType) {
          if (typeof sn.addEmoji === 'function' && !hooks.addEmoji) {
            hooks.addEmoji = sn.addEmoji.bind(sn);
          }
          if (sn.props && isEditorLike(sn.props.editor) && !hooks.editor) {
            hooks.editor = sn.props.editor;
          }
        }
        var mp = node.memoizedProps;
        if (mp && typeof mp === 'object') {
          if (typeof mp.onEmojiClick === 'function' && !hooks.onEmojiClick) {
            hooks.onEmojiClick = mp.onEmojiClick;
          }
          if (isEditorLike(mp.editor) && !hooks.editor) {
            hooks.editor = mp.editor;
          }
        }
        node = node.return;
        depth++;
      }
      return hooks;
    }

    function findVisibleEditor() {
      if (state.lastPanelHooks && isEditorLike(state.lastPanelHooks.editor)) {
        return state.lastPanelHooks.editor;
      }
      var ae = document.activeElement;
      if (ae && ae.closest) {
        var activeRoot = ae.closest('.lark__editor--chat .editor-kit-container') || ae.closest('.editor-kit-container');
        if (activeRoot) {
          var found = findEditorFromEl(activeRoot);
          if (found) {
            state.lastEditor = found;
            return found;
          }
        }
      }
      if (isEditorLike(state.lastEditor)) return state.lastEditor;
      var roots = document.querySelectorAll('.lark__editor--chat .editor-kit-container, .editor-kit-container[contenteditable="true"]');
      for (var i = 0; i < roots.length; i++) {
        var r = roots[i].getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          var ed = findEditorFromEl(roots[i]);
          if (ed) {
            state.lastEditor = ed;
            return ed;
          }
        }
      }
      return null;
    }

    function insertInlineEmoji(item) {
      if (!item || !item.key) return false;
      var label = cleanLabel(item.label) || item.key;
      var bracketText = '[' + label + ']';

      // Refresh hooks if panel is still mounted
      if (state.lastPanel && state.lastPanel.isConnected) {
        state.lastPanelHooks = findPanelHooks(state.lastPanel);
      }

      // 1. Official panel stateNode.addEmoji(text, key, larkEmojiKey) — inserts natively without closing panel!
      if (state.lastPanelHooks && typeof state.lastPanelHooks.addEmoji === 'function') {
        try {
          state.lastPanelHooks.addEmoji(bracketText, item.key, item.key);
          return true;
        } catch (e) {}
      }

      // 2. Active chat editor.execCommand('emoji', { text, key, larkEmojiKey })
      var editor = findVisibleEditor();
      if (editor) {
        try {
          editor.execCommand('emoji', { text: bracketText, key: item.key, larkEmojiKey: item.key });
          if (editor.selection && typeof editor.selection.focus === 'function') {
            editor.selection.focus(false, true);
          }
          return true;
        } catch (e) {}
      }

      // 3. Fallback: onEmojiClick
      if (state.lastPanelHooks && typeof state.lastPanelHooks.onEmojiClick === 'function') {
        try {
          state.lastPanelHooks.onEmojiClick({ stopPropagation: function () {} }, bracketText, item.key, item.key);
          return true;
        } catch (e) {}
      }

      showToast('请先点击一个聊天输入框');
      return false;
    }

    function copyStickerImage(item, catalog, imgEl) {
      var urls = resolveImageUrls(item, catalog);
      var src = (imgEl && (!catalog._marketMedia || imgEl.naturalWidth) && imgEl.currentSrc) || urls.fallback || urls.primary;
      if (!src) {
        showToast('无法获取贴纸图片地址');
        return;
      }
      function toPngBlob(blob) {
        if (blob.type === 'image/png') return Promise.resolve(blob);
        return new Promise(function (resolve, reject) {
          var img = new Image();
          img.crossOrigin = 'anonymous';
          var objUrl = URL.createObjectURL(blob);
          img.onload = function () {
            try {
              var canvas = document.createElement('canvas');
              canvas.width = img.naturalWidth || 128;
              canvas.height = img.naturalHeight || 128;
              var ctx = canvas.getContext('2d');
              ctx.drawImage(img, 0, 0);
              canvas.toBlob(function (png) {
                URL.revokeObjectURL(objUrl);
                if (png) resolve(png);
                else reject(new Error('toBlob failed'));
              }, 'image/png');
            } catch (err) {
              URL.revokeObjectURL(objUrl);
              reject(err);
            }
          };
          img.onerror = function (err) {
            URL.revokeObjectURL(objUrl);
            reject(err);
          };
          img.src = objUrl;
        });
      }

      var options = catalog._marketMedia && resolvePackUrl(src)
        ? { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' } : undefined;
      fetch(src, options)
        .then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.blob();
        })
        .then(toPngBlob)
        .then(function (pngBlob) {
          if (navigator.clipboard && typeof navigator.clipboard.write === 'function' && typeof window.ClipboardItem === 'function') {
            return navigator.clipboard.write([new window.ClipboardItem({ 'image/png': pngBlob })]);
          }
          throw new Error('Clipboard API unavailable');
        })
        .then(function () {
          showToast('已复制贴纸图片，按 ⌘V 粘贴发送');
        })
        .catch(function () {
          showToast('复制失败，请检查网络或剪贴板权限');
        });
    }

    // ---------- Theme detection ----------
    function detectDarkTheme(panelEl) {
      try {
        var html = document.documentElement;
        var body = document.body;
        if (
          (html && (html.classList.contains('dark') || html.getAttribute('data-theme') === 'dark')) ||
          (body && (body.classList.contains('dark') || body.classList.contains('theme-dark') || body.getAttribute('data-theme') === 'dark'))
        ) {
          return true;
        }
        var target = panelEl || body;
        if (target && window.getComputedStyle) {
          var bg = window.getComputedStyle(target).backgroundColor || '';
          var m = bg.match(/rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/);
          if (m) {
            var lum = 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3]);
            return lum < 128;
          }
        }
      } catch (e) {}
      return false;
    }

    // ---------- DOM / Portal ----------
    var portalEl = null;
    var fabEl = null;
    var panelEl = null;
    var toastEl = null;
    var toastTimer = null;
    var quickSaveEl = null;
    var quickSaveTimer = null;
    var quickSaveTarget = null;

    function showToast(msg) {
      if (!toastEl) return;
      toastEl.textContent = String(msg || '');
      toastEl.classList.add('lie-show');
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(function () {
        toastEl.classList.remove('lie-show');
      }, 2200);
    }

    function ensureStyle() {
      if (document.getElementById(STYLE_ID)) return;
      var style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent = CSS;
      (document.head || document.documentElement).appendChild(style);
    }

    function ensurePortal() {
      ensureStyle();
      portalEl = document.getElementById(PORTAL_ID);
      if (portalEl) return;
      portalEl = document.createElement('div');
      portalEl.id = PORTAL_ID;

      fabEl = document.createElement('button');
      fabEl.type = 'button';
      fabEl.className = 'lie-fab';
      fabEl.innerHTML = '<span class="lie-fab-star">★</span><span>行内收藏</span>';
      fabEl.addEventListener('mousedown', function (e) {
        e.preventDefault();
        e.stopPropagation();
      });
      fabEl.addEventListener('click', function (e) {
        e.stopPropagation();
        openOverlay();
      });

      panelEl = document.createElement('div');
      panelEl.className = 'lie-panel';
      panelEl.addEventListener('mousedown', function (e) {
        // Keep chat editor focused unless clicking an input inside our panel
        var tag = e.target && e.target.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA') {
          e.preventDefault();
        }
        e.stopPropagation();
      });
      panelEl.addEventListener('click', function (e) {
        e.stopPropagation();
      });

      toastEl = document.createElement('div');
      toastEl.className = 'lie-toast';

      quickSaveEl = document.createElement('button');
      quickSaveEl.type = 'button';
      quickSaveEl.className = 'lie-quick-save';
      quickSaveEl.innerHTML = '<span class="lie-fab-star">★</span><span>收藏行内表情</span>';
      quickSaveEl.addEventListener('mousedown', function (e) {
        e.preventDefault();
        e.stopPropagation();
      });
      quickSaveEl.addEventListener('click', function (e) {
        e.stopPropagation();
        if (quickSaveTarget) {
          var savedKey = quickSaveTarget.key;
          var res = mergeFavorites(state.favorites, [quickSaveTarget]);
          state.favorites = res.items;
          saveFavoritesToStorage();
          backfillFavoritesMetadata([savedKey]);
          showToast(res.added ? '已收藏「' + quickSaveTarget.label + '」' : '该表情已在收藏中');
          if (state.open) renderPanel();
        }
        hideQuickSave();
      });

      portalEl.appendChild(fabEl);
      portalEl.appendChild(panelEl);
      portalEl.appendChild(quickSaveEl);
      portalEl.appendChild(toastEl);
      document.body.appendChild(portalEl);
    }

    function hideQuickSave() {
      if (quickSaveEl) quickSaveEl.classList.remove('lie-show');
      if (quickSaveTimer) clearTimeout(quickSaveTimer);
      quickSaveTarget = null;
    }

    function showQuickSave(item, x, y) {
      ensurePortal();
      bringPortalToFront(false);
      syncTheme();
      quickSaveTarget = item;
      var left = Math.min(window.innerWidth - 132, Math.max(8, x + 8));
      var top = Math.max(8, y - 34);
      quickSaveEl.style.left = left + 'px';
      quickSaveEl.style.top = top + 'px';
      quickSaveEl.classList.add('lie-show');
      if (quickSaveTimer) clearTimeout(quickSaveTimer);
      quickSaveTimer = setTimeout(hideQuickSave, 4500);
    }

    function syncTheme() {
      state.dark = detectDarkTheme(state.lastPanel);
      if (portalEl) {
        portalEl.setAttribute('data-theme', state.dark ? 'dark' : 'light');
      }
    }

    function findNativeEmojiPanel() {
      var scrollers = document.querySelectorAll('.emoji-panel-body');
      for (var i = 0; i < scrollers.length; i++) {
        var parent = scrollers[i].parentElement;
        if (!parent) continue;
        var rect = parent.getBoundingClientRect();
        if (rect.width > 180 && rect.height > 180) return parent;
      }
      return null;
    }

    function bringPortalToFront(force) {
      if (!portalEl || !document.body || portalEl.parentNode !== document.body) return;
      if (!portalEl.nextSibling) return;
      if (!force && document.activeElement && portalEl.contains(document.activeElement)) return;
      document.body.appendChild(portalEl);
    }

    function computeOverlayRect(nativeRect, editorRect, viewport) {
      var vw = Math.max(320, Math.round((viewport && viewport.width) || 0));
      var vh = Math.max(320, Math.round((viewport && viewport.height) || 0));
      var margin = 8;
      var maxW = Math.max(240, vw - margin * 2);
      var maxH = Math.max(240, vh - margin * 2);
      var w, h, left, top;
      if (nativeRect && nativeRect.width > 0 && nativeRect.height > 0) {
        w = Math.min(maxW, Math.round(Math.max(360, nativeRect.width)));
        h = Math.min(maxH, Math.round(Math.max(360, nativeRect.height)));
        left = Math.round(nativeRect.left);
        top = Math.round(nativeRect.top);
      } else {
        w = Math.min(maxW, 420);
        h = Math.min(maxH, 420);
        left = Math.round((vw - w) / 2);
        top = Math.round(vh - h - 110);
        if (editorRect && editorRect.width > 0 && editorRect.top > 100) {
          left = Math.round(editorRect.left);
          top = Math.round(editorRect.top - h - 12);
        }
      }
      left = Math.min(Math.max(margin, vw - w - margin), Math.max(margin, left));
      top = Math.min(Math.max(margin, vh - h - margin), Math.max(margin, top));
      return { left: left, top: top, width: w, height: h };
    }

    function positionOverlay() {
      if (!panelEl) return;
      var nativePanel = findNativeEmojiPanel();
      var nativeRect = nativePanel ? nativePanel.getBoundingClientRect() : null;
      var editorRoot = nativeRect ? null : document.querySelector('.lark__editor--chat .editor-kit-container');
      var editorRect = editorRoot ? editorRoot.getBoundingClientRect() : null;
      var rect = computeOverlayRect(nativeRect, editorRect, {
        width: window.innerWidth || 1280,
        height: window.innerHeight || 800,
      });
      panelEl.style.left = rect.left + 'px';
      panelEl.style.top = rect.top + 'px';
      panelEl.style.width = rect.width + 'px';
      panelEl.style.height = rect.height + 'px';
    }

    function positionFab(nativePanel) {
      if (!fabEl) return;
      if (!nativePanel || state.open) {
        fabEl.classList.remove('lie-show');
        return;
      }
      bringPortalToFront(false);
      var r = nativePanel.getBoundingClientRect();
      var vw = window.innerWidth || 1280;
      var vh = window.innerHeight || 800;
      var left = Math.min(Math.max(8, vw - 104), Math.max(8, Math.round(r.right - 96)));
      var top = Math.min(Math.max(8, vh - 36), Math.max(8, Math.round(r.bottom - 76)));
      fabEl.style.left = left + 'px';
      fabEl.style.top = top + 'px';
      fabEl.classList.add('lie-show');
    }

    function openOverlay(preferredView) {
      ensurePortal();
      bringPortalToFront(true);
      var nativePanel = findNativeEmojiPanel();
      if (nativePanel) {
        state.lastPanel = nativePanel;
        state.lastPanelHooks = findPanelHooks(nativePanel);
      }
      if (preferredView === 'favorites' || preferredView === 'catalog' || preferredView === 'market') {
        state.view = preferredView;
        state.userSelectedTab = true;
      } else if (!TEST_MODE && !state.userSelectedTab && state.favorites.length === 0 && state.catalogs.length === 0) {
        state.view = 'market';
      }
      syncTheme();
      state.open = true;
      positionOverlay();
      if (fabEl) fabEl.classList.remove('lie-show');
      panelEl.classList.add('lie-open');
      if (state.view === 'market') refreshMarkets(false);
      backfillFavoritesMetadata();
      renderPanel();
    }

    function closeOverlay() {
      state.open = false;
      state.editing = false;
      state.addingOpen = false;
      if (panelEl) panelEl.classList.remove('lie-open');
      var nativePanel = findNativeEmojiPanel();
      positionFab(nativePanel);
    }

    function getActiveCatalog() {
      if (!state.catalogs.length) return null;
      for (var i = 0; i < state.catalogs.length; i++) {
        if (state.catalogs[i].id === state.activeCatalogId) return state.catalogs[i];
      }
      state.activeCatalogId = state.catalogs[0].id;
      return state.catalogs[0];
    }

    function updateGroupFade(groupsEl) {
      if (!groupsEl) return;
      var left = groupsEl.scrollLeft > 2;
      var right = groupsEl.scrollLeft + groupsEl.clientWidth < groupsEl.scrollWidth - 2;
      groupsEl.setAttribute('data-fade', left && right ? 'both' : left ? 'left' : right ? 'right' : 'none');
    }

    function createImgNode(item, catalog, fallbackText) {
      function makeFallback() {
        var fb = document.createElement('span');
        fb.className = 'lie-fallback';
        fb.textContent = fallbackText;
        return fb;
      }
      var urls = resolveImageUrls(item, catalog);
      if (!urls.primary) return makeFallback();
      var img = document.createElement('img');
      img.alt = fallbackText;
      img.loading = 'lazy';
      img.decoding = 'async';
      if (catalog && catalog._marketMedia) img.referrerPolicy = 'no-referrer';
      img.src = urls.primary;
      var triedFallback = !urls.fallback || urls.fallback === urls.primary;
      img.onerror = function () {
        if (!triedFallback) {
          triedFallback = true;
          img.src = urls.fallback;
          return;
        }
        img.onerror = null;
        if (img.parentNode && typeof img.parentNode.replaceChild === 'function') {
          img.parentNode.replaceChild(makeFallback(), img);
        }
      };
      return img;
    }

    function panelButton(label, className, onClick) {
      var button = document.createElement('button');
      button.type = 'button';
      button.className = className;
      button.textContent = label;
      button.addEventListener('click', onClick);
      return button;
    }

    function renderPanel() {
      if (!panelEl || !state.open) return;
      var prevSearchFocus = document.activeElement && document.activeElement.classList.contains('lie-search');
      var prevSearchPos = prevSearchFocus ? document.activeElement.selectionStart : null;

      panelEl.innerHTML = '';

      // 1. Topbar
      var topbar = document.createElement('div');
      topbar.className = 'lie-topbar';

      var tabs = document.createElement('div');
      tabs.className = 'lie-tabs';

      [['favorites', '★ 收藏 (' + state.favorites.length + ')'], ['catalog', '已装词库'], ['market', '市场']].forEach(function (tab) {
        var button = panelButton(tab[1], 'lie-tab', function () {
          if (state.view !== tab[0]) {
            state.editing = false;
            state.addingOpen = false;
            state.marketPreview = null;
            state.activeGroupId = '';
          }
          state.view = tab[0];
          state.userSelectedTab = true;
          state.shownLimit = PAGE_SIZE;
          if (state.view === 'market') refreshMarkets(false);
          renderPanel();
        });
        button.setAttribute('data-active', String(state.view === tab[0]));
        tabs.appendChild(button);
      });
      topbar.appendChild(tabs);

      var actions = document.createElement('div');
      actions.className = 'lie-actions';

      if (state.view === 'favorites') {
        if (!state.editing) {
          var addBtn = document.createElement('button');
          addBtn.type = 'button';
          addBtn.className = 'lie-btn';
          addBtn.textContent = '+ 导入';
          addBtn.addEventListener('click', function () {
            state.addingOpen = !state.addingOpen;
            renderPanel();
          });
          actions.appendChild(addBtn);
        }
        if (state.favorites.length > 0) {
          var manageBtn = document.createElement('button');
          manageBtn.type = 'button';
          manageBtn.className = 'lie-btn';
          if (state.editing) manageBtn.setAttribute('data-done', 'true');
          manageBtn.textContent = state.editing ? '完成' : '管理';
          manageBtn.addEventListener('click', function () {
            state.editing = !state.editing;
            state.addingOpen = false;
            renderPanel();
          });
          actions.appendChild(manageBtn);
        }
        if (state.editing && state.favorites.length > 0) {
          var expBtn = document.createElement('button');
          expBtn.type = 'button';
          expBtn.className = 'lie-btn';
          expBtn.textContent = '导出';
          expBtn.addEventListener('click', function () {
            var json = JSON.stringify({ items: state.favorites }, null, 2);
            if (navigator.clipboard && navigator.clipboard.writeText) {
              navigator.clipboard.writeText(json).then(function () {
                showToast('已复制收藏 JSON 到剪贴板');
              });
            }
          });
          actions.appendChild(expBtn);
        }
      }

      var closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'lie-btn';
      closeBtn.title = '返回原面板 (Esc)';
      closeBtn.textContent = '✕';
      closeBtn.addEventListener('click', closeOverlay);
      actions.appendChild(closeBtn);
      topbar.appendChild(actions);
      panelEl.appendChild(topbar);

      // 2. Search input
      var searchWrap = document.createElement('div');
      searchWrap.className = 'lie-search-wrap';
      var searchInput = document.createElement('input');
      searchInput.type = state.view === 'market' ? 'text' : 'search';
      searchInput.setAttribute('role', 'searchbox');
      searchInput.className = 'lie-search';
      var preview = state.view === 'market' && state.marketPreview;
      var browsing = state.view === 'market' && !preview;
      searchInput.placeholder = browsing ? '搜索词库名称、描述或标签…' : state.view === 'favorites' ? '搜索已收藏表情…' : '搜索素材库表情…';
      searchInput.value = browsing ? state.marketQuery : preview ? preview.query : state.query;
      searchInput.addEventListener('input', function (e) {
        if (browsing) state.marketQuery = searchInput.value;
        else if (preview) preview.query = searchInput.value;
        else state.query = searchInput.value;
        if (e && e.isComposing) return;
        state.shownLimit = PAGE_SIZE;
        renderPanel();
      });
      searchWrap.appendChild(searchInput);
      panelEl.appendChild(searchWrap);

      // 3. View body
      if (state.view === 'favorites') {
        renderFavoritesBody();
      } else if (state.view === 'catalog') {
        renderCatalogBody();
      } else {
        renderMarketBody();
      }

      if (prevSearchFocus) {
        searchInput.focus();
        if (typeof prevSearchPos === 'number') {
          try {
            searchInput.setSelectionRange(prevSearchPos, prevSearchPos);
          } catch (e) {}
        }
      }
    }

    function renderFavoritesBody() {
      if (state.addingOpen && !state.editing) {
        var form = document.createElement('form');
        form.className = 'lie-add-form';
        var input = document.createElement('textarea');
        input.className = 'lie-add-input';
        input.placeholder = '粘贴文档表情、表格、JSON 或行内 key';
        input.setAttribute('aria-label', input.placeholder);
        input.value = state.importDraft;
        var submit = document.createElement('button');
        submit.type = 'submit';
        submit.className = 'lie-add-submit';
        submit.textContent = '导入';
        var parsed;
        var catalogButton = panelButton('导入为本地词库', 'lie-btn', async function () {
          if (!parsed.catalog) return;
          var cat = parsed.catalog;
          if (state.localCatalogs.some(function (c) { return c.id === cat.id; })) {
            showToast('已有同 ID 的本地词库，请先调整 JSON 中的 ID');
            return;
          }
          await setInstalledCatalog(cat.id, cat, false);
          clearImport();
          state.view = 'catalog';
          state.activeCatalogId = cat.id;
          state.activeGroupId = '';
          state.shownLimit = PAGE_SIZE;
          renderPanel();
          showToast('已导入本地词库');
        });
        var hint = document.createElement('div');
        hint.className = 'lie-hint lie-import-hint';
        hint.setAttribute('aria-live', 'polite');
        function syncImport() {
          state.importDraft = input.value;
          parsed = parseEmojiImportInput(input.value);
          catalogButton.hidden = !parsed.catalog;
          catalogButton.style.display = parsed.catalog ? '' : 'none';
          hint.textContent = state.importHint || (parsed.catalog ? '检测到完整词库，可导入到「已装词库」' : '');
        }
        function clearImport() {
          state.importDraft = '';
          state.importHint = '';
          state.addingOpen = false;
        }
        input.addEventListener('input', function () { state.importHint = ''; syncImport(); });
        input.addEventListener('paste', function (e) {
          var html = e.clipboardData && e.clipboardData.getData('text/html');
          if (!html) return;
          var items = parseEmojiImportInput('', html).inlineItems;
          if (!items.length) return;
          e.preventDefault();
          var lines = items.map(function (it) {
            var label = /[\s,，;；|"\\]/.test(it.label) ? JSON.stringify(it.label) : it.label;
            return it.key + '=' + label + (it.imageKey ? '|' + it.imageKey : '');
          }).join('\n');
          var start = input.selectionStart;
          var end = input.selectionEnd;
          if (start > 0 && input.value[start - 1] !== '\n') lines = '\n' + lines;
          if (end < input.value.length && input.value[end] !== '\n') lines += '\n';
          input.setRangeText(lines, start, end, 'end');
          state.importHint = '已从剪贴板文档识别 ' + items.length + ' 个行内表情，点击「导入」即可收藏';
          syncImport();
        });
        form.appendChild(input);
        form.appendChild(submit);
        form.appendChild(catalogButton);
        form.addEventListener('submit', function (e) {
          e.preventDefault();
          syncImport();
          if (!parsed.inlineItems.length) {
            showToast(
              parsed.imageKeys.length
                ? '贴纸不能作为行内表情收藏，请导入为词库'
                : '请至少输入一个有效的行内表情 key'
            );
            return;
          }
          var merged = mergeFavorites(state.favorites, parsed.inlineItems);
          state.favorites = merged.items;
          saveFavoritesToStorage();
          backfillFavoritesMetadata(parsed.inlineItems.map(function (it) { return it.key; }));
          showToast(merged.added ? '已收藏 ' + merged.added + ' 个表情' : '这些表情已在收藏中');
          clearImport();
          renderPanel();
        });
        syncImport();
        panelEl.appendChild(form);
        panelEl.appendChild(hint);
      }

      var q = state.query.trim().toLowerCase();
      var list = state.favorites.filter(function (it) {
        if (!q) return true;
        return ((it.label || '') + ' ' + (it.key || '')).toLowerCase().indexOf(q) !== -1;
      });

      if (!list.length) {
        var empty = document.createElement('div');
        empty.className = 'lie-empty';
        empty.textContent = q ? '没有匹配的收藏表情' : '暂无收藏的行内表情';
        if (!q) {
          var goBtn = document.createElement('button');
          goBtn.type = 'button';
          goBtn.className = 'lie-more';
          if (state.catalogs.length > 0) {
            goBtn.textContent = '去已装词库挑表情';
            goBtn.addEventListener('click', function () {
              state.view = 'catalog';
              state.userSelectedTab = true;
              renderPanel();
            });
          } else {
            goBtn.textContent = '去表情包市场挑表情';
            goBtn.addEventListener('click', function () {
              state.view = 'market';
              state.userSelectedTab = true;
              refreshMarkets(false);
              renderPanel();
            });
          }
          empty.appendChild(goBtn);
        }
        panelEl.appendChild(empty);
        return;
      }

      var scroll = document.createElement('div');
      scroll.className = 'lie-scroll';
      var grid = document.createElement('div');
      grid.className = 'lie-grid';

      for (var i = 0; i < list.length; i++) {
        (function (item) {
          var cell = document.createElement('span');
          cell.className = 'lie-cell';
          var pick = document.createElement('button');
          pick.type = 'button';
          pick.className = 'lie-pick';
          pick.title = item.label || item.key;
          pick.disabled = state.editing;
          var media = document.createElement('span');
          media.className = 'lie-media';
          media.appendChild(createImgNode(item, null, item.label || item.key));
          var lbl = document.createElement('span');
          lbl.className = 'lie-label';
          lbl.textContent = item.label || item.key;
          pick.appendChild(media);
          pick.appendChild(lbl);
          pick.addEventListener('click', function () {
            insertInlineEmoji(item);
          });
          cell.appendChild(pick);

          if (state.editing) {
            var rm = document.createElement('button');
            rm.type = 'button';
            rm.className = 'lie-remove';
            rm.title = '移除收藏';
            rm.textContent = '×';
            rm.addEventListener('click', function (e) {
              e.stopPropagation();
              state.favorites = state.favorites.filter(function (f) {
                return f.key !== item.key;
              });
              saveFavoritesToStorage();
              renderPanel();
            });
            cell.appendChild(rm);
          }
          grid.appendChild(cell);
        })(list[i]);
      }

      scroll.appendChild(grid);
      panelEl.appendChild(scroll);
    }

    function renderCatalogBody() {
      var cat = getActiveCatalog();
      if (!cat) {
        var empty = document.createElement('div');
        empty.className = 'lie-empty';
        empty.textContent = '暂无已装词库，可在「市场」安装或从「收藏」导入';
        panelEl.appendChild(empty);
        return;
      }

      // Source tabs
      var sourcesEl = document.createElement('div');
      sourcesEl.className = 'lie-sources';
      for (var s = 0; s < state.catalogs.length; s++) {
        (function (c) {
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'lie-source';
          btn.setAttribute('data-active', c.id === cat.id ? 'true' : 'false');
          btn.title = c.name + ' (' + c.items.length + ')';
          btn.innerHTML = '<span>' + escapeHtml(c.name) + '</span><span class="lie-source-count">' + c.items.length + '</span>';
          btn.addEventListener('click', function () {
            if (state.activeCatalogId === c.id) return;
            state.activeCatalogId = c.id;
            state.activeGroupId = '';
            state.shownLimit = PAGE_SIZE;
            renderPanel();
          });
          sourcesEl.appendChild(btn);
        })(state.catalogs[s]);
      }
      panelEl.appendChild(sourcesEl);
      if (state.installedCatalogs.includes(cat)) {
        var tools = document.createElement('div');
        tools.className = 'lie-market-tools';
        tools.appendChild(panelButton('卸载词库', 'lie-btn', async function () {
          await setInstalledCatalog(cat.id, null);
          showToast('已卸载词库');
        }));
        panelEl.appendChild(tools);
      }
      renderCatalogGrid(cat, false);
    }

    function renderCatalogGrid(cat, preview) {
      // Group strip
      if (cat.groups.length > 1) {
        var groupsEl = document.createElement('div');
        groupsEl.className = 'lie-groups';
        var allBtn = document.createElement('button');
        allBtn.type = 'button';
        allBtn.className = 'lie-group';
        allBtn.setAttribute('data-active', state.activeGroupId === '' ? 'true' : 'false');
        allBtn.textContent = '全部';
        allBtn.addEventListener('click', function () {
          state.activeGroupId = '';
          state.shownLimit = PAGE_SIZE;
          renderPanel();
        });
        groupsEl.appendChild(allBtn);

        for (var g = 0; g < cat.groups.length; g++) {
          (function (grp) {
            var gBtn = document.createElement('button');
            gBtn.type = 'button';
            gBtn.className = 'lie-group';
            gBtn.setAttribute('data-active', state.activeGroupId === grp.id ? 'true' : 'false');
            gBtn.title = grp.name + ' (' + grp.count + ')';
            gBtn.textContent = grp.name;
            gBtn.addEventListener('click', function () {
              state.activeGroupId = grp.id;
              state.shownLimit = PAGE_SIZE;
              renderPanel();
            });
            groupsEl.appendChild(gBtn);
          })(cat.groups[g]);
        }
        groupsEl.addEventListener('scroll', function () {
          updateGroupFade(groupsEl);
        });
        panelEl.appendChild(groupsEl);
        (function (ge) {
          var sync = function () {
            var act = ge.querySelector('.lie-group[data-active="true"]');
            if (act && typeof act.scrollIntoView === 'function') {
              try {
                act.scrollIntoView({ behavior: 'instant', inline: 'center', block: 'nearest' });
              } catch (e) {
                act.scrollIntoView(false);
              }
            }
            updateGroupFade(ge);
          };
          sync();
          setTimeout(sync, 0);
        })(groupsEl);
      }

      var query = preview ? state.marketPreview.query : state.query;
      var matched = filterCatalogItems(cat, state.activeGroupId, query);
      var isInline = cat.kind === 'inline';

      // Meta row
      var metaEl = document.createElement('div');
      metaEl.className = 'lie-meta';
      var hintEl = document.createElement('span');
      hintEl.className = 'lie-hint';
      hintEl.textContent = query.trim()
        ? '共 ' + matched.length + ' 个结果'
        : isInline
        ? '点击直接插入 · 点星标收藏'
        : '点击复制贴纸图片 · ⌘V 粘贴发送';
      metaEl.appendChild(hintEl);

      if (isInline && (state.activeGroupId || (preview && cat.groups.length === 1)) && matched.length > 0) {
        var batchBtn = document.createElement('button');
        batchBtn.type = 'button';
        batchBtn.className = 'lie-batch';
        batchBtn.textContent = '收藏本组 (' + matched.length + ')';
        batchBtn.addEventListener('click', function () {
          var res = mergeFavorites(state.favorites, matched);
          state.favorites = res.items;
          saveFavoritesToStorage();
          showToast(res.added ? '已收藏 ' + res.added + ' 个表情' : '本组表情已全部在收藏中');
          renderPanel();
        });
        metaEl.appendChild(batchBtn);
      }
      panelEl.appendChild(metaEl);

      if (!matched.length) {
        var noMatch = document.createElement('div');
        noMatch.className = 'lie-empty';
        noMatch.textContent = '没有匹配的表情';
        panelEl.appendChild(noMatch);
        return;
      }

      var scroll = document.createElement('div');
      scroll.className = 'lie-scroll';
      var grid = document.createElement('div');
      grid.className = isInline ? 'lie-grid' : 'lie-grid lie-grid--stickers';
      var favSet = favoriteKeySet();
      var sliceCount = Math.min(matched.length, state.shownLimit);

      for (var i = 0; i < sliceCount; i++) {
        (function (item) {
          if (isInline) {
            var cell = document.createElement('span');
            cell.className = 'lie-cell';
            var pick = document.createElement('button');
            pick.type = 'button';
            pick.className = 'lie-pick';
            pick.title = item.label;
            var media = document.createElement('span');
            media.className = 'lie-media';
            media.appendChild(createImgNode(item, cat, item.label));
            var lbl = document.createElement('span');
            lbl.className = 'lie-label';
            lbl.textContent = item.label;
            pick.appendChild(media);
            pick.appendChild(lbl);
            pick.addEventListener('click', function () {
              insertInlineEmoji(item);
            });
            cell.appendChild(pick);

            if (item.key) {
              var starred = Boolean(favSet[item.key]);
              var starBtn = document.createElement('button');
              starBtn.type = 'button';
              starBtn.className = 'lie-star';
              starBtn.setAttribute('data-starred', starred ? 'true' : 'false');
              starBtn.title = starred ? '取消收藏' : '加入收藏';
              starBtn.textContent = starred ? '★' : '☆';
              starBtn.addEventListener('click', function (e) {
                e.stopPropagation();
                if (starred) {
                  state.favorites = state.favorites.filter(function (f) {
                    return f.key !== item.key;
                  });
                } else {
                  state.favorites = mergeFavorites(state.favorites, [item]).items;
                }
                saveFavoritesToStorage();
                renderPanel();
              });
              cell.appendChild(starBtn);
            }
            grid.appendChild(cell);
          } else {
            var sBtn = document.createElement('button');
            sBtn.type = 'button';
            sBtn.className = 'lie-sticker';
            sBtn.title = item.label;
            var sMedia = document.createElement('span');
            sMedia.className = 'lie-sticker-media';
            var sImg = createImgNode(item, cat, item.label);
            sMedia.appendChild(sImg);
            var sLbl = document.createElement('span');
            sLbl.className = 'lie-label';
            sLbl.textContent = item.label;
            sBtn.appendChild(sMedia);
            sBtn.appendChild(sLbl);
            sBtn.addEventListener('click', function () {
              copyStickerImage(item, cat, sImg.tagName === 'IMG' ? sImg : null);
            });
            grid.appendChild(sBtn);
          }
        })(matched[i]);
      }
      scroll.appendChild(grid);

      if (sliceCount < matched.length) {
        var moreWrap = document.createElement('div');
        moreWrap.className = 'lie-more-wrap';
        var moreBtn = document.createElement('button');
        moreBtn.type = 'button';
        moreBtn.className = 'lie-more';
        moreBtn.textContent = '加载更多（' + sliceCount + '/' + matched.length + '）';
        moreBtn.addEventListener('click', function () {
          state.shownLimit += PAGE_SIZE;
          renderPanel();
        });
        moreWrap.appendChild(moreBtn);
        scroll.appendChild(moreWrap);
      }
      panelEl.appendChild(scroll);
    }

    // Market names, labels and messages use textContent, never HTML interpolation.
    function appendMarketText(parent, className, text, tag) {
      var element = document.createElement(tag || 'div');
      element.className = className;
      element.textContent = text;
      parent.appendChild(element);
      return element;
    }

    function renderMarketBody() {
      var tools = document.createElement('div');
      tools.className = 'lie-market-tools';
      panelEl.appendChild(tools);
      var preview = state.marketPreview;
      if (preview) {
        tools.appendChild(panelButton('← 返回市场', 'lie-btn', function () {
          state.marketPreview = null;
          state.activeGroupId = '';
          state.shownLimit = PAGE_SIZE;
          renderPanel();
        }));
        appendMarketText(tools, 'lie-hint', preview.pack.name, 'strong');
        if (preview.catalog) {
          tools.appendChild(marketInstallButton(preview.pack));
          renderCatalogGrid(preview.catalog, true);
        } else {
          appendMarketText(panelEl, 'lie-empty', preview.error || '正在加载词库…');
        }
        return;
      }

      tools.appendChild(panelButton('刷新', 'lie-btn', function () {
        state.marketMessage = '';
        refreshMarkets(true);
        renderPanel();
      }));
      tools.appendChild(panelButton(state.marketForm ? '收起' : '+ 订阅链接', 'lie-btn', function () {
        state.marketForm = !state.marketForm;
        state.marketMessage = '';
        renderPanel();
      }));
      appendMarketText(tools, 'lie-hint', state.marketMessage || (registryRequests.size ? '正在加载市场…' : probePending.size ? '正在检测当前账号可用表情包…' : ''))
        .setAttribute('role', 'status');
      if (state.marketForm) renderMarketForm();

      var sources = document.createElement('div');
      sources.className = 'lie-sources';
      function sourceChip(url, label) {
        var chip = panelButton(label, 'lie-source', function () {
          state.activeMarket = url;
          state.shownLimit = PAGE_SIZE;
          renderPanel();
        });
        chip.setAttribute('data-active', String(state.activeMarket === url));
        return chip;
      }
      sources.appendChild(sourceChip('', '全部市场'));
      var q = state.marketQuery.trim().toLowerCase();
      var packs = [];
      var errors = [];
      state.markets.forEach(function (source) {
        var entry = registries.get(source.url) || {};
        var registry = entry.registry;
        var label = source.name || (registry && registry.name) || new URL(source.url).hostname;
        var wrap = document.createElement('div');
        wrap.className = 'lie-market-source';
        wrap.setAttribute('data-active', String(state.activeMarket === source.url));
        var chip = sourceChip(source.url, label);
        chip.title = source.url;
        wrap.appendChild(chip);
        var copy = panelButton('', 'lie-btn', async function () {
          try { await navigator.clipboard.writeText(source.url); showToast('已复制市场链接'); }
          catch (e) { showToast('复制失败，请检查剪贴板权限'); }
        });
        copy.innerHTML = '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="5" y="5" width="8" height="8" rx="1.5"/><path d="M11 5V3.5A1.5 1.5 0 0 0 9.5 2h-6A1.5 1.5 0 0 0 2 3.5v6A1.5 1.5 0 0 0 3.5 11H5"/></svg>';
        copy.title = '复制市场链接';
        copy.setAttribute('aria-label', '复制 ' + label + ' 链接');
        wrap.appendChild(copy);
        if (!source.builtin) {
          var remove = panelButton('×', 'lie-btn', function () {
            subscriptions = subscriptions.filter(function (it) { return it.url !== source.url; });
            if (configuredMarkets.some(function (it) { return it && resolvePackUrl(it.url) === source.url; })) {
              subscriptions.push({ url: source.url, removed: true });
            }
            writeStorage(MARKET_STORAGE_KEY, subscriptions);
            syncMarketSources();
            renderPanel();
          });
          remove.setAttribute('aria-label', '移除 ' + label);
          wrap.appendChild(remove);
        }
        sources.appendChild(wrap);
        if (state.activeMarket && state.activeMarket !== source.url) return;
        if (entry.error && !registryRequests.has(source.url)) errors.push(label + '：' + entry.error);
        if (registry) registry.packs.forEach(function (pack) {
          if (!isPackPermitted(pack)) return;
          if (!q || [pack.name, pack.description].concat(pack.tags).join(' ').toLowerCase().includes(q)) packs.push(pack);
        });
      });
      panelEl.appendChild(sources);
      var scroll = document.createElement('div');
      scroll.className = 'lie-scroll';
      errors.forEach(function (error) { appendMarketText(scroll, 'lie-hint lie-error', error).title = error; });
      if (!packs.length) appendMarketText(scroll, 'lie-empty', registryRequests.size ? '正在加载索引…' : '没有匹配的市场词库');
      packs.slice(0, state.shownLimit).forEach(function (pack) { scroll.appendChild(renderPackCard(pack)); });
      if (packs.length > state.shownLimit) {
        var more = document.createElement('div');
        more.className = 'lie-more-wrap';
        more.appendChild(panelButton('加载更多（' + state.shownLimit + '/' + packs.length + '）', 'lie-more', function () {
          state.shownLimit += PAGE_SIZE;
          renderPanel();
        }));
        scroll.appendChild(more);
      }
      panelEl.appendChild(scroll);
    }

    function renderMarketForm() {
      var form = document.createElement('form');
      form.className = 'lie-add-form';
      var input = document.createElement('input');
      input.className = 'lie-add-input';
      input.placeholder = 'https://…/registry.json 或词库 JSON';
      input.setAttribute('aria-label', '市场或词库链接');
      input.value = state.marketInput;
      input.addEventListener('input', function () { state.marketInput = input.value; });
      var submit = document.createElement('button');
      submit.type = 'submit';
      submit.className = 'lie-add-submit';
      submit.textContent = marketBusy ? '验证中…' : '订阅';
      submit.disabled = marketBusy;
      input.disabled = marketBusy;
      form.appendChild(input);
      form.appendChild(submit);
      form.addEventListener('submit', async function (e) {
        e.preventDefault();
        if (marketBusy) return;
        var url = resolvePackUrl(input.value);
        if (!url) { showToast('请输入有效的 HTTPS 市场或词库链接'); return; }
        if (registryRequests.has(url)) { showToast('正在加载该市场，请稍后再试'); return; }
        marketBusy = true;
        state.marketMessage = '';
        renderPanel();
        try {
          var source = state.markets.find(function (it) { return it.url === url; }) || { url: url };
          var registry = await fetchRegistry(source, true);
          registries.set(url, { registry: registry });
          probeEmojiKeys(collectProbeKeys(registry));
          if (!source.builtin) {
            subscriptions = subscriptions.filter(function (it) { return it.url !== url; });
            subscriptions.push({ url: url, name: source.name || registry.name });
            writeStorage(MARKET_STORAGE_KEY, subscriptions);
          }
          state.activeMarket = url;
          state.marketForm = false;
          state.marketInput = '';
          state.marketQuery = '';
          state.shownLimit = PAGE_SIZE;
          syncMarketSources();
          showToast('订阅成功');
        } catch (err) {
          state.marketMessage = err.message;
          showToast(err.message);
        } finally {
          marketBusy = false;
          renderMarketIfOpen();
        }
      });
      panelEl.appendChild(form);
    }

    function marketInstallButton(pack) {
      var installed = state.catalogs.find(function (cat) { return cat.id === pack.id; });
      var local = installed && !installed._marketInstalled;
      var button = panelButton(installing.has(pack.id) ? '处理中…' : installed ? '已装' : '安装', 'lie-btn', async function (e) {
        e.stopPropagation();
        if (installing.has(pack.id)) return;
        installing.add(pack.id);
        renderMarketIfOpen();
        try {
          await installedReady;
          var current = state.catalogs.find(function (cat) { return cat.id === pack.id; });
          if (current && !current._marketInstalled) return;
          await setInstalledCatalog(pack.id, current ? null : await loadMarketPack(pack), true);
          showToast(current ? '已卸载词库' : '已安装到「已装词库」');
        } catch (err) { showToast(err.message); }
        finally { installing.delete(pack.id); renderMarketIfOpen(); }
      });
      button.disabled = Boolean(local) || installing.has(pack.id);
      button.title = local ? '本地已有同 ID 词库' : installed ? '点击卸载词库' : '安装词库';
      if (installed) button.setAttribute('data-done', 'true');
      return button;
    }

    function renderPackCard(pack) {
      var card = document.createElement('div');
      card.className = 'lie-pack';
      async function open() {
        var preview = { pack: pack, query: '' };
        state.marketPreview = preview;
        state.activeGroupId = '';
        state.shownLimit = PAGE_SIZE;
        renderPanel();
        try { preview.catalog = await loadMarketPack(pack); }
        catch (err) { preview.error = err.message; }
        if (state.marketPreview === preview) renderMarketIfOpen();
      }
      card.addEventListener('click', open);
      if (pack.coverUrl) {
        var image = document.createElement('img');
        image.className = 'lie-pack-cover';
        image.loading = 'lazy';
        image.alt = '';
        image.referrerPolicy = 'no-referrer';
        image.src = pack.coverUrl;
        card.appendChild(image);
      } else appendMarketText(card, 'lie-pack-cover', '✦', 'span');
      var info = appendMarketText(card, 'lie-pack-info', '');
      appendMarketText(info, 'lie-pack-title', pack.name, 'strong').title = pack.name;
      appendMarketText(info, 'lie-pack-badge', pack.kind === 'inline' ? '行内' : '贴纸', 'span');
      if (pack.scope === 'tenant') {
        appendMarketText(info, 'lie-pack-badge', (pack.probeKeys && pack.probeKeys.length) ? '本租户可用' : '同租户', 'span');
      }
      if (pack.count != null) appendMarketText(info, 'lie-pack-badge', pack.count + ' 项', 'span');
      if (pack.description) appendMarketText(info, 'lie-hint', pack.description).title = pack.description;
      var actions = appendMarketText(card, 'lie-actions', '');
      actions.appendChild(panelButton('预览/发送', 'lie-btn', function (e) { e.stopPropagation(); open(); }));
      actions.appendChild(marketInstallButton(pack));
      return card;
    }

    function escapeHtml(s) {
      return String(s || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    // ---------- Data loading (gzipped embedded bundle + live file hot-reload) ----------
    function syncDebugHandle() {
      try {
        var total = 0;
        for (var i = 0; i < state.catalogs.length; i++) total += state.catalogs[i].items.length;
        var api = window.__LARK_INLINE_EMOJI__ || {};
        api.version = '0.3.2';
        api.state = state;
        api.favoritesCount = state.favorites.length;
        api.catalogsCount = state.catalogs.length;
        api.totalCatalogItems = total;
        api.liveLoaded = state.liveApplied;
        api.liveStamp = state.liveStampSeen;
        api.lastLiveError = state.lastLiveError;
        api.lastProbeError = state.lastProbeError;
        api.probeCache = probeCache;
        api.open = openOverlay;
        api.close = closeOverlay;
        window.__LARK_INLINE_EMOJI__ = api;
      } catch (e) {}
    }

    function applyBundleData(data, seedDigest, isLive) {
      if (!data || typeof data !== 'object') return;
      if (!isLive && state.liveApplied) return;
      if (isLive) state.liveApplied = true;
      if (Array.isArray(data.markets)) {
        configuredMarkets = data.markets;
        syncMarketSources();
      }
      if (Array.isArray(data.catalogs)) {
        var expanded = [];
        for (var i = 0; i < data.catalogs.length; i++) {
          var c = expandCatalog(data.catalogs[i]);
          if (c) expanded.push(c);
        }
        state.localCatalogs = expanded;
        mergeInstalledCatalogs();
      }
      if (Array.isArray(data.favorites) && data.favorites.length > 0) {
        var prevDigest = '';
        try {
          prevDigest = window.localStorage.getItem(SEED_DIGEST_KEY) || '';
        } catch (e) {}
        if (!state.favorites.length || (seedDigest && seedDigest !== prevDigest)) {
          var merged = mergeFavorites(state.favorites, data.favorites);
          state.favorites = merged.items;
          saveFavoritesToStorage();
          if (seedDigest) {
            try {
              window.localStorage.setItem(SEED_DIGEST_KEY, seedDigest);
            } catch (e) {}
          }
        }
      }
      syncDebugHandle();
      backfillFavoritesMetadata();
      if (state.open) renderPanel();
    }

    function decodeGzipBase64(b64) {
      var bin = window.atob(b64);
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      if (typeof window.DecompressionStream === 'function') {
        var stream = new window.Blob([bytes]).stream().pipeThrough(new window.DecompressionStream('gzip'));
        return new window.Response(stream).text();
      }
      return Promise.reject(new Error('DecompressionStream unavailable'));
    }

    function bootData() {
      state.favorites = loadFavoritesFromStorage();
      var markets = window.__LARK_INLINE_EMOJI_MARKETS__;
      configuredMarkets = Array.isArray(markets) ? markets : [];
      var savedMarkets = readStorage(MARKET_STORAGE_KEY);
      subscriptions = Array.isArray(savedMarkets) ? savedMarkets.filter(Boolean) : [];
      syncMarketSources();
      installedReady = marketStorage('installed', 'catalogs').then(function (saved) {
        state.installedCatalogs = Array.isArray(saved) ? saved : [];
        mergeInstalledCatalogs();
        if (state.open && state.view !== 'favorites') renderPanel();
      });
      syncDebugHandle();
      backfillFavoritesMetadata();
      var b64 = window.__LARK_INLINE_EMOJI_DATA_GZ__;
      if (b64) {
        decodeGzipBase64(b64)
          .then(function (txt) {
            applyBundleData(JSON.parse(txt), 'embedded:' + b64.slice(0, 24), false);
          })
          .catch(function () {})
          .finally(function () {
            try {
              window.__LARK_INLINE_EMOJI_DATA_GZ__ = null;
            } catch (e) {}
            startLivePolling();
          });
        return;
      }
      if (window.__LARK_INLINE_EMOJI_DATA__) {
        applyBundleData(window.__LARK_INLINE_EMOJI_DATA__, 'direct', false);
      }
      startLivePolling();
    }

    function startLivePolling() {
      var liveUrl = window.__LARK_INLINE_EMOJI_LIVE_URL__ || '';
      var stampUrl = window.__LARK_INLINE_EMOJI_STAMP_URL__ || '';
      if (!liveUrl || !stampUrl) return;
      function poll(force) {
        if (state.liveInFlight) return;
        try {
          if (!force && document.visibilityState === 'hidden') return;
        } catch (e) {}
        state.liveInFlight = true;
        var sep = stampUrl.indexOf('?') === -1 ? '?' : '&';
        fetch(stampUrl + sep + '_t=' + Date.now(), { cache: 'no-store' })
          .then(function (r) {
            if (!r.ok) throw new Error('stamp ' + r.status);
            return r.text();
          })
          .then(function (stamp) {
            var s = String(stamp || '').trim();
            if (!s || (!force && s === state.liveStampSeen)) return;
            var sep2 = liveUrl.indexOf('?') === -1 ? '?' : '&';
            return fetch(liveUrl + sep2 + '_t=' + Date.now(), { cache: 'no-store' })
              .then(function (r) {
                if (!r.ok) throw new Error('live ' + r.status);
                return r.json();
              })
              .then(function (obj) {
                state.liveStampSeen = s;
                state.lastLiveError = '';
                applyBundleData(obj, 'live:' + s, true);
              });
          })
          .catch(function (err) {
            state.lastLiveError = err && err.message ? err.message : String(err || 'fetch failed');
            syncDebugHandle();
          })
          .finally(function () {
            state.liveInFlight = false;
          });
      }
      poll(true);
      setInterval(function () {
        poll(false);
      }, LIVE_POLL_MS);
    }

    // ---------- Global listeners (panel tracker, hotkey, message quick-save) ----------
    function extractMetaFromFiber(el) {
      var out = { key: '', imageKey: '', label: '' };
      var node = fiberOf(el);
      var depth = 0;
      while (node && depth < 12) {
        var sn = node.stateNode;
        if (sn && typeof sn === 'object' && !sn.nodeType && sn.state) {
          var sk = String(sn.state.imageKey || '').trim();
          if (!out.imageKey && sk && SAFE_IMAGE_KEY.test(sk) && IMAGE_ASSET_KEY.test(sk)) out.imageKey = sk;
        }
        var mp = node.memoizedProps;
        if (mp && typeof mp === 'object') {
          var mk = String(mp.emojiKey || mp.code || '').trim();
          if (!out.key && mk && INLINE_KEY.test(mk) && !IMAGE_ASSET_KEY.test(mk)) out.key = mk;
          var mik = String((mp.emoji && mp.emoji.imageKey) || mp.imageKey || '').trim();
          if (!out.imageKey && mik && SAFE_IMAGE_KEY.test(mik) && IMAGE_ASSET_KEY.test(mik)) out.imageKey = mik;
          var ml = cleanLabel((mp.emoji && mp.emoji.text) || mp.text || mp.alt || '');
          if (!out.label && ml) out.label = ml;
        }
        if (out.key && out.imageKey) break;
        node = node.return;
        depth++;
      }
      return out;
    }

    function extractEmojiFromElement(target) {
      if (!target || !target.closest) return null;
      var copyEl = target.closest('[data-lark-emoji-key]');
      var wrapper = target.closest('.larkw-emoji__wrapper');
      if (!copyEl && wrapper && typeof wrapper.querySelector === 'function') {
        copyEl = wrapper.querySelector('[data-lark-emoji-key]');
      }
      if (!copyEl && !wrapper) return null;
      var fiberMeta = extractMetaFromFiber(wrapper || copyEl || target);
      var key = String(
        (copyEl && copyEl.getAttribute('data-lark-emoji-key')) ||
        (wrapper && wrapper.id && INLINE_KEY.test(wrapper.id) && !IMAGE_ASSET_KEY.test(wrapper.id) ? wrapper.id : '') ||
        fiberMeta.key ||
        ''
      ).trim();
      if (!key || IMAGE_ASSET_KEY.test(key)) return null;
      var img = target.tagName === 'IMG'
        ? target
        : (wrapper && typeof wrapper.querySelector === 'function' && wrapper.querySelector('img')) ||
          (copyEl && typeof copyEl.querySelector === 'function' && copyEl.querySelector('img')) ||
          (copyEl && copyEl.parentElement && typeof copyEl.parentElement.querySelector === 'function' && copyEl.parentElement.querySelector('img')) ||
          null;
      var label = cleanLabel(
        (copyEl && (copyEl.getAttribute('title') || copyEl.getAttribute('aria-label') || copyEl.textContent)) ||
        (img && (img.getAttribute('alt') || img.getAttribute('title'))) ||
        (wrapper && wrapper.getAttribute('title')) ||
        fiberMeta.label ||
        key
      );
      var imageKey = extractImageKeyFromSrc((img && (img.getAttribute('src') || img.currentSrc)) || '') ||
        fiberMeta.imageKey ||
        findImageKeyInCatalogs(key) ||
        '';
      return { key: key, label: label || key, imageKey: imageKey };
    }

    function attachListeners() {
      // Track active chat editor whenever user focuses a chat composer
      document.addEventListener(
        'focusin',
        function (e) {
          var t = e.target;
          if (t && t.closest) {
            var root = t.closest('.lark__editor--chat .editor-kit-container') || t.closest('.editor-kit-container');
            if (root) {
              var ed = findEditorFromEl(root);
              if (ed) state.lastEditor = ed;
            }
          }
        },
        true
      );

      // Hotkey: Alt+Shift+E toggles overlay; Escape closes overlay
      document.addEventListener(
        'keydown',
        function (e) {
          if (e.key === 'Escape' && state.open) {
            e.preventDefault();
            e.stopPropagation();
            closeOverlay();
            return;
          }
          if (e.altKey && e.shiftKey && (e.code === 'KeyE' || e.key === 'E' || e.key === 'e')) {
            e.preventDefault();
            e.stopPropagation();
            if (state.open) closeOverlay();
            else openOverlay();
          }
        },
        true
      );

      // Click outside closes overlay & quick-save pill
      document.addEventListener(
        'mousedown',
        function (e) {
          if (quickSaveEl && quickSaveEl.classList.contains('lie-show') && !quickSaveEl.contains(e.target)) {
            hideQuickSave();
          }
          if (state.open && panelEl && !panelEl.contains(e.target) && (!fabEl || !fabEl.contains(e.target))) {
            closeOverlay();
          }
        },
        true
      );

      // Right-click on any rendered inline emoji in chat offers 1-click quick-save pill
      document.addEventListener(
        'contextmenu',
        function (e) {
          var item = extractEmojiFromElement(e.target);
          if (item) {
            showQuickSave(item, e.clientX, e.clientY);
          }
        },
        true
      );

      // Periodic lightweight sync with native .emoji-panel visibility & position
      function tick() {
        var nativePanel = findNativeEmojiPanel();
        if (nativePanel) {
          state.lastPanel = nativePanel;
          ensurePortal();
          syncTheme();
          if (state.open) {
            bringPortalToFront(false);
            positionOverlay();
          } else {
            positionFab(nativePanel);
          }
        } else {
          if (fabEl) fabEl.classList.remove('lie-show');
        }
      }

      if (!TEST_MODE) {
        setInterval(tick, 220);
        window.addEventListener('resize', tick);
      }
      return { tick: tick };
    }

    function start() {
      ensurePortal();
      bootData();
      var ctrl = attachListeners();
      window.__LARK_INLINE_EMOJI__ = {
        version: '0.3.2',
        state: state,
        open: openOverlay,
        close: closeOverlay,
        tick: ctrl.tick,
        insertInlineEmoji: insertInlineEmoji,
        parseKeysInput: parseKeysInput,
        mergeFavorites: mergeFavorites,
        expandCatalog: expandCatalog,
        filterCatalogItems: filterCatalogItems,
        resolveImageUrls: resolveImageUrls,
        applyBundleData: applyBundleData,
        renderPanel: renderPanel,
      };
      syncDebugHandle();
    }

    window.__LARK_INLINE_EMOJI_UTILS__ = {
      parseEmojiImportInput: parseEmojiImportInput,
      normalizeRemoteCatalog: normalizeRemoteCatalog,
      parseMarketRegistry: parseMarketRegistry,
      resolvePackUrl: resolvePackUrl,
    };
    if (TEST_MODE) {
      window.__LARK_INLINE_EMOJI_START__ = start;
      Object.assign(window.__LARK_INLINE_EMOJI_UTILS__, {
        cleanLabel: cleanLabel,
        parseKeysInput: parseKeysInput,
        normalizeFavorite: normalizeFavorite,
        mergeFavorites: mergeFavorites,
        resolveImageUrls: resolveImageUrls,
        expandCatalog: expandCatalog,
        filterCatalogItems: filterCatalogItems,
        extractImageKeyFromSrc: extractImageKeyFromSrc,
        extractEmojiFromElement: extractEmojiFromElement,
        computeOverlayRect: computeOverlayRect,
      });
      return;
    }

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', start, { once: true });
    } else {
      start();
    }
  } catch (e) {
    try {
      console.error('[lark-inline-emoji] init failed', e);
    } catch (_) {}
  }
})();
