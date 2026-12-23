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
      if (catalog && item.imageKey) {
        var base = REACTION_FILENAME.test(item.imageKey) ? catalog.reactionCdnBase : catalog.cdnBase;
        if (base) {
          var cdn = base + encodeURIComponent(item.imageKey);
          if (catalog.kind === 'sticker-image') {
            // Sticker catalogs may not exist in local Lark SDK cache yet; try SDK first, fallback to CDN
            fallback = cdn;
          } else if (!primary) {
            primary = cdn;
          }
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

    // ---------- State ----------
    var state = {
      favorites: [],
      catalogs: [],
      open: false,
      view: 'favorites', // 'favorites' | 'catalog'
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
    };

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
      '  --lie-selected:rgba(76,136,255,0.18);',
      '  --lie-primary:#4c88ff;',
      '  --lie-primary-fg:#ffffff;',
      '  --lie-yellow:#ffc60a;',
      '  --lie-green:#36b34a;',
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
      '#' + PORTAL_ID + ' .lie-pick:hover .lie-media img{transform:scale(1.12);}',
      '#' + PORTAL_ID + ' .lie-pick:active{transform:scale(.95);}',
      '#' + PORTAL_ID + ' .lie-media{width:34px;height:34px;display:flex;align-items:center;justify-content:center;}',
      '#' + PORTAL_ID + ' .lie-media img{width:34px;height:34px;object-fit:contain;transition:transform .18s;pointer-events:none;}',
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
      '#' + PORTAL_ID + ' .lie-sticker-media{width:50px;height:50px;display:flex;align-items:center;justify-content:center;}',
      '#' + PORTAL_ID + ' .lie-sticker-media img{width:50px;height:50px;object-fit:contain;transition:transform .18s;pointer-events:none;}',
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
      var src = (imgEl && imgEl.currentSrc) || urls.fallback || urls.primary;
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

      fetch(src)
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
          var res = mergeFavorites(state.favorites, [quickSaveTarget]);
          state.favorites = res.items;
          saveFavoritesToStorage();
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

    function positionOverlay() {
      if (!panelEl) return;
      var nativePanel = findNativeEmojiPanel();
      if (nativePanel) {
        var r = nativePanel.getBoundingClientRect();
        panelEl.style.left = Math.round(r.left) + 'px';
        panelEl.style.top = Math.round(r.top) + 'px';
        panelEl.style.width = Math.round(Math.max(360, r.width)) + 'px';
        panelEl.style.height = Math.round(Math.max(360, r.height)) + 'px';
        return;
      }
      var w = 420;
      var h = 420;
      var left = Math.max(12, Math.round((window.innerWidth - w) / 2));
      var top = Math.max(24, Math.round(window.innerHeight - h - 110));
      var editorRoot = document.querySelector('.lark__editor--chat .editor-kit-container');
      if (editorRoot) {
        var er = editorRoot.getBoundingClientRect();
        if (er.width > 0 && er.top > 100) {
          left = Math.min(window.innerWidth - w - 12, Math.max(12, Math.round(er.left)));
          top = Math.max(16, Math.round(er.top - h - 12));
        }
      }
      panelEl.style.left = left + 'px';
      panelEl.style.top = top + 'px';
      panelEl.style.width = w + 'px';
      panelEl.style.height = h + 'px';
    }

    function positionFab(nativePanel) {
      if (!fabEl) return;
      if (!nativePanel || state.open) {
        fabEl.classList.remove('lie-show');
        return;
      }
      var r = nativePanel.getBoundingClientRect();
      fabEl.style.left = Math.max(8, Math.round(r.right - 96)) + 'px';
      fabEl.style.top = Math.max(8, Math.round(r.bottom - 76)) + 'px';
      fabEl.classList.add('lie-show');
    }

    function openOverlay() {
      ensurePortal();
      var nativePanel = findNativeEmojiPanel();
      if (nativePanel) {
        state.lastPanel = nativePanel;
        state.lastPanelHooks = findPanelHooks(nativePanel);
      }
      syncTheme();
      state.open = true;
      positionOverlay();
      if (fabEl) fabEl.classList.remove('lie-show');
      panelEl.classList.add('lie-open');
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
      var urls = resolveImageUrls(item, catalog);
      if (!urls.primary) {
        var fb = document.createElement('span');
        fb.className = 'lie-fallback';
        fb.textContent = fallbackText;
        return fb;
      }
      var img = document.createElement('img');
      img.alt = fallbackText;
      img.loading = 'lazy';
      img.decoding = 'async';
      img.src = urls.primary;
      if (urls.fallback && urls.fallback !== urls.primary) {
        img.onerror = function () {
          img.onerror = null;
          img.src = urls.fallback;
        };
      }
      return img;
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

      var favTab = document.createElement('button');
      favTab.type = 'button';
      favTab.className = 'lie-tab';
      favTab.setAttribute('data-active', state.view === 'favorites' ? 'true' : 'false');
      favTab.textContent = '★ 收藏' + (state.favorites.length ? ' · ' + state.favorites.length : '');
      favTab.addEventListener('click', function () {
        state.view = 'favorites';
        state.shownLimit = PAGE_SIZE;
        renderPanel();
      });
      tabs.appendChild(favTab);

      if (state.catalogs.length > 0) {
        var catTab = document.createElement('button');
        catTab.type = 'button';
        catTab.className = 'lie-tab';
        catTab.setAttribute('data-active', state.view === 'catalog' ? 'true' : 'false');
        catTab.textContent = '素材库';
        catTab.addEventListener('click', function () {
          state.view = 'catalog';
          state.editing = false;
          state.addingOpen = false;
          state.shownLimit = PAGE_SIZE;
          renderPanel();
        });
        tabs.appendChild(catTab);
      }
      topbar.appendChild(tabs);

      var actions = document.createElement('div');
      actions.className = 'lie-actions';

      if (state.view === 'favorites') {
        if (!state.editing) {
          var addBtn = document.createElement('button');
          addBtn.type = 'button';
          addBtn.className = 'lie-btn';
          addBtn.textContent = '+ 添加';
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
      searchInput.type = 'search';
      searchInput.className = 'lie-search';
      searchInput.placeholder = state.view === 'favorites' ? '搜索已收藏表情…' : '搜索素材库表情…';
      searchInput.value = state.query;
      searchInput.addEventListener('input', function () {
        state.query = searchInput.value;
        state.shownLimit = PAGE_SIZE;
        renderPanel();
      });
      searchWrap.appendChild(searchInput);
      panelEl.appendChild(searchWrap);

      // 3. View body
      if (state.view === 'favorites') {
        renderFavoritesBody();
      } else {
        renderCatalogBody();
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
        var input = document.createElement('input');
        input.type = 'text';
        input.className = 'lie-add-input';
        input.placeholder = '粘贴行内 key 或 key=名称（空格/逗号分隔）';
        var submit = document.createElement('button');
        submit.type = 'submit';
        submit.className = 'lie-add-submit';
        submit.textContent = '添加';
        form.appendChild(input);
        form.appendChild(submit);
        form.addEventListener('submit', function (e) {
          e.preventDefault();
          var raw = input.value.trim();
          if (!raw) return;
          // Support pasting exported JSON directly
          if (raw.charAt(0) === '{' || raw.charAt(0) === '[') {
            try {
              var parsed = JSON.parse(raw);
              var arr = Array.isArray(parsed) ? parsed : parsed.items;
              if (Array.isArray(arr)) {
                var mergedJson = mergeFavorites(state.favorites, arr);
                state.favorites = mergedJson.items;
                saveFavoritesToStorage();
                showToast(mergedJson.added ? '已导入 ' + mergedJson.added + ' 个收藏' : '没有新增表情');
                state.addingOpen = false;
                renderPanel();
                return;
              }
            } catch (err) {}
          }
          var parsedKeys = parseKeysInput(raw);
          if (!parsedKeys.entries.length) {
            showToast(
              parsedKeys.imageKeys.length
                ? 'v2_/v3_ 图片 key 属于大贴纸，不能作为行内小表情收藏'
                : '请至少输入一个有效的行内表情 key'
            );
            return;
          }
          var merged = mergeFavorites(state.favorites, parsedKeys.entries);
          state.favorites = merged.items;
          saveFavoritesToStorage();
          showToast(merged.added ? '已收藏 ' + merged.added + ' 个表情' : '这些表情已在收藏中');
          state.addingOpen = false;
          renderPanel();
        });
        panelEl.appendChild(form);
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
        if (!q && state.catalogs.length > 0) {
          var goBtn = document.createElement('button');
          goBtn.type = 'button';
          goBtn.className = 'lie-more';
          goBtn.textContent = '去素材库挑表情';
          goBtn.addEventListener('click', function () {
            state.view = 'catalog';
            renderPanel();
          });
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
        empty.textContent = '暂未配置本地素材库（可将 JSON 放入 ~/.lark-inline-emoji/catalogs/）';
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

      var matched = filterCatalogItems(cat, state.activeGroupId, state.query);
      var isInline = cat.kind === 'inline';

      // Meta row
      var metaEl = document.createElement('div');
      metaEl.className = 'lie-meta';
      var hintEl = document.createElement('span');
      hintEl.className = 'lie-hint';
      hintEl.textContent = state.query.trim()
        ? '共 ' + matched.length + ' 个结果'
        : isInline
        ? '点击直接插入 · 点星标收藏'
        : '点击复制贴纸图片 · ⌘V 粘贴发送';
      metaEl.appendChild(hintEl);

      if (isInline && state.activeGroupId && matched.length > 0) {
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
        api.version = '0.2.0';
        api.state = state;
        api.favoritesCount = state.favorites.length;
        api.catalogsCount = state.catalogs.length;
        api.totalCatalogItems = total;
        api.liveLoaded = state.liveApplied;
        api.liveStamp = state.liveStampSeen;
        api.lastLiveError = state.lastLiveError;
        api.open = openOverlay;
        api.close = closeOverlay;
        window.__LARK_INLINE_EMOJI__ = api;
      } catch (e) {}
    }

    function applyBundleData(data, seedDigest, isLive) {
      if (!data || typeof data !== 'object') return;
      if (!isLive && state.liveApplied) return;
      if (isLive) state.liveApplied = true;
      if (Array.isArray(data.catalogs)) {
        var expanded = [];
        for (var i = 0; i < data.catalogs.length; i++) {
          var c = expandCatalog(data.catalogs[i]);
          if (c) expanded.push(c);
        }
        state.catalogs = expanded;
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
      syncDebugHandle();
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
    function extractEmojiFromElement(target) {
      if (!target || !target.closest) return null;
      var el = target.closest('[data-lark-emoji-key]');
      if (!el) return null;
      var key = String(el.getAttribute('data-lark-emoji-key') || '').trim();
      if (!key || IMAGE_ASSET_KEY.test(key)) return null;
      var img = el.tagName === 'IMG' ? el : el.querySelector('img');
      var label = cleanLabel(
        el.getAttribute('title') ||
          el.getAttribute('aria-label') ||
          (img && (img.getAttribute('alt') || img.getAttribute('title'))) ||
          el.textContent ||
          key
      );
      var imageKey = '';
      var src = (img && img.getAttribute('src')) || '';
      var m = src.match(/[?&]key=([^&]+)/);
      if (m) {
        try {
          imageKey = decodeURIComponent(m[1]);
        } catch (e) {}
      }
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
          if (state.open) positionOverlay();
          else positionFab(nativePanel);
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
        version: '0.2.0',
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

    if (TEST_MODE) {
      window.__LARK_INLINE_EMOJI_START__ = start;
      window.__LARK_INLINE_EMOJI_UTILS__ = {
        cleanLabel: cleanLabel,
        parseKeysInput: parseKeysInput,
        normalizeFavorite: normalizeFavorite,
        mergeFavorites: mergeFavorites,
        resolveImageUrls: resolveImageUrls,
        expandCatalog: expandCatalog,
        filterCatalogItems: filterCatalogItems,
      };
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
