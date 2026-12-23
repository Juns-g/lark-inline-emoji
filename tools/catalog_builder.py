#!/usr/bin/env python3
"""Build compact gzipped + live JSON payload from local emoji catalogs and favorites.

Zero dependencies: Python 3 stdlib only.
"""
import base64
import csv
import gzip
import hashlib
import json
import os
import re
import time
import urllib.parse
import urllib.request

SAFE_CATALOG_ID = re.compile(r'^[a-zA-Z0-9_-]{1,64}$')
SAFE_IMAGE_KEY = re.compile(r'^[A-Za-z0-9_.-]{1,256}$')
IMAGE_ASSET_KEY = re.compile(r'^(?:v[23]_|img_)|\.(?:png|jpe?g|gif|webp)$', re.I)
REACTION_FILENAME = re.compile(r'\.(?:png|jpe?g|gif|webp)$', re.I)
TABLE_KEY = re.compile(r'^(?:\d{5,}|(?!\d+$)[A-Za-z0-9][A-Za-z0-9_-]{1,63})$', re.ASCII)
TABLE_EXTENSIONS = ('.tsv', '.csv', '.md')
CDN_BASE = 'https://s3-imfile.feishucdn.com/static-resource/v1/'
REACTION_BASE = 'https://sf3-cn.feishucdn.com/obj/lark-reaction-cn/'
REMOTE_CACHE_TTL_SEC = 24 * 60 * 60
# Keep embedded base64 payload compact so combined lark-api-injected.js stays well
# below Lark Desktop's ~704 KiB preload script buffer ceiling (0xB0000 bytes).
# Full catalogs (including large sticker packs) are always written to live-data.json.
MAX_EMBED_B64_BYTES = 48 * 1024


def default_kit_home():
    return os.environ.get('LIE_KIT_HOME') or os.path.expanduser('~/.lark-inline-emoji')


def safe_https_base(value):
    s = market_url(value)
    if not s:
        return None
    return s if s.endswith('/') else s + '/'


def market_url(value):
    if not isinstance(value, str) or not re.match(r'^https://[^/\\?#\s]+', value.strip(), re.I):
        return None
    try:
        parsed = urllib.parse.urlsplit(value.strip())
        if not parsed.hostname or parsed.username is not None or re.search(r'[\\\s]', parsed.netloc):
            return None
        port = parsed.port
    except ValueError:
        return None
    host = parsed.netloc.lower().rsplit(':443', 1)[0] if port == 443 else parsed.netloc.lower()
    return urllib.parse.urlunsplit(('https', host, parsed.path or '/', parsed.query, parsed.fragment))


def load_markets(kit_home):
    try:
        with open(os.path.join(kit_home, 'markets.json'), encoding='utf-8') as f:
            raw = json.load(f)
    except (OSError, ValueError):
        return []
    if not isinstance(raw, list):
        return []
    markets = {}
    for entry in raw:
        url = market_url(entry.get('url')) if isinstance(entry, dict) else None
        if not url:
            continue
        name = entry.get('name')
        markets[url] = {'url': url}
        if isinstance(name, str) and name.strip():
            markets[url]['name'] = name.strip()
    return list(markets.values())


def file_catalog_id(path):
    stem = os.path.splitext(os.path.basename(path))[0]
    cat_id = re.sub('[^A-Za-z0-9_-]+', '-', stem).strip('-')
    if cat_id != stem or len(cat_id) > 64:
        return (cat_id[:51] or 'table') + '-' + hashlib.sha256(stem.encode()).hexdigest()[:12]
    return cat_id


def read_table_catalog(path):
    ext = os.path.splitext(path)[1].lower()
    with open(path, encoding='utf-8-sig', newline='') as f:
        if ext == '.md':
            rows = [re.sub(r'^\||\|$', '', line.strip()).split('|') for line in f if '|' in line]
        else:
            rows = list(csv.reader(f, delimiter='\t' if ext == '.tsv' else ',', skipinitialspace=True))
    headers = {}
    items = []
    aliases = {
        'key': {'key', 'emojikey', '表情键', '表情key'},
        'label': {'label', 'name', '名称', '表情名称'},
        'image': {'imagekey', '图片key', '图片键'},
    }
    for row in rows:
        cells = [cell.strip() for cell in row]
        if len(cells) < 2 or all(re.fullmatch(r':?-{3,}:?', c) for c in cells):
            continue
        h = {kind: i for i, cell in enumerate(cells) for kind, names in aliases.items() if cell.lower() in names}
        if len(h) >= 2:
            headers = h
            continue
        keys = [i for i, cell in enumerate(cells) if TABLE_KEY.fullmatch(cell) and not IMAGE_ASSET_KEY.search(cell)]
        images = [i for i, cell in enumerate(cells) if SAFE_IMAGE_KEY.fullmatch(cell) and IMAGE_ASSET_KEY.search(cell)]
        k = headers.get('key')
        if k is None:
            k = next((i for i in keys if cells[i].isdigit()), None)
        if k is None:
            k = next((i for i in keys if re.fullmatch(r'[A-Z][A-Z0-9_-]*', cells[i])), keys[-1] if keys else None)
        if k not in keys:
            continue
        image = headers.get('image', images[0] if images else None)
        label = headers.get('label', next((i for i, c in enumerate(cells) if c and i not in (k, image)), None))
        items.append({'key': cells[k], 'label': cells[label] if label is not None and label < len(cells) else '',
                      'imageKey': cells[image] if image is not None and image < len(cells) else ''})
    return {'id': file_catalog_id(path), 'name': os.path.splitext(os.path.basename(path))[0],
            'kind': 'inline', 'groups': [{'id': 'table', 'name': '表格导入', 'items': items}]}


def build_sticker_preview_url(image_key, cdn_base=None, reaction_cdn_base=None):
    if not SAFE_IMAGE_KEY.match(image_key):
        return None
    if REACTION_FILENAME.search(image_key):
        return (reaction_cdn_base + urllib.parse.quote(image_key, safe='')) if reaction_cdn_base else None
    return (cdn_base + urllib.parse.quote(image_key, safe='')) if cdn_base else None


def classify_item(raw):
    if not isinstance(raw, dict):
        return None
    raw_key = str(raw.get('key') or raw.get('id') or raw.get('emojiKey') or '').strip()
    raw_img = str(raw.get('imageKey') or '').strip()
    raw_label = str(raw.get('label') or raw.get('text') or '').strip()
    if raw_label.startswith('[') and raw_label.endswith(']') and len(raw_label) > 2:
        raw_label = raw_label[1:-1].strip()

    if raw_key and not IMAGE_ASSET_KEY.search(raw_key):
        if len(raw_key) > 128:
            return None
        return {
            'kind': 'inline',
            'key': raw_key,
            'label': raw_label or raw_key,
            'imageKey': raw_img if (raw_img and SAFE_IMAGE_KEY.match(raw_img)) else '',
        }

    img_key = raw_img or (raw_key if IMAGE_ASSET_KEY.search(raw_key) else '')
    if img_key and SAFE_IMAGE_KEY.match(img_key):
        return {
            'kind': 'sticker-image',
            'label': raw_label or img_key,
            'imageKey': img_key,
        }
    return None


def fetch_remote_json(cache_dir, cat_id, remote_url, allow_network=True):
    cache_file = os.path.join(cache_dir, cat_id + '.json')
    if os.path.isfile(cache_file):
        try:
            age = time.time() - os.path.getmtime(cache_file)
            with open(cache_file, 'r', encoding='utf-8') as f:
                cached = json.load(f)
            if age <= REMOTE_CACHE_TTL_SEC or not allow_network:
                return cached
        except Exception:
            pass
    if not allow_network:
        return None
    if not market_url(remote_url):
        return None
    req = urllib.request.Request(
        remote_url,
        headers={'Accept': 'application/json', 'Accept-Encoding': 'gzip', 'User-Agent': 'lark-inline-emoji/0.1'},
    )
    with urllib.request.build_opener(HttpsRedirect()).open(req, timeout=25) as resp:
        body = resp.read()
        if resp.headers.get('Content-Encoding', '').lower() == 'gzip':
            body = gzip.decompress(body)
        data = json.loads(body.decode('utf-8'))
    os.makedirs(cache_dir, exist_ok=True)
    with open(cache_file, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False)
    return data


class HttpsRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not market_url(newurl):
            raise ValueError('Remote catalog redirects must use HTTPS')
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def prepare_catalog(raw, default_id, remote_data=None):
    if not isinstance(raw, dict):
        return raw
    has_rows = isinstance(raw.get('groups'), list) or isinstance(raw.get('items'), list)
    if (isinstance(raw.get('emojiData'), list) or
            (not has_rows and isinstance(remote_data, dict) and isinstance(remote_data.get('emojiData'), list))):
        return {**raw, 'id': raw.get('id') or default_id, 'name': raw.get('name') or '贴纸词库',
                'kind': 'sticker-image', 'cdnBase': raw.get('cdnBase') or CDN_BASE,
                'reactionCdnBase': raw.get('reactionCdnBase') or REACTION_BASE}
    if isinstance(remote_data, dict) and not has_rows:
        return dict(remote_data, **raw)
    return raw


def normalize_catalog(raw, remote_data=None):
    if not isinstance(raw, dict):
        return None
    cat_id = str(raw.get('id') or '').strip()
    name = str(raw.get('name') or '').strip()
    if not SAFE_CATALOG_ID.match(cat_id) or not name:
        return None
    kind = 'sticker-image' if raw.get('kind') == 'sticker-image' else 'inline'
    order = raw.get('order') if isinstance(raw.get('order'), (int, float)) else 100
    cdn_base = safe_https_base(raw.get('cdnBase'))
    reaction_cdn_base = safe_https_base(raw.get('reactionCdnBase'))

    raw_groups = []
    if isinstance(raw.get('items'), list):
        metadata = raw.get('groups') if isinstance(raw.get('groups'), list) else []
        by_group = {}
        for row in raw['items']:
            if isinstance(row, list) and row:
                i = 3 if kind == 'inline' else 2
                idx = row[i] if len(row) > i and type(row[i]) is int and row[i] >= 0 else 0
                group = metadata[idx] if idx < len(metadata) and isinstance(metadata[idx], dict) else {}
                gid = str(group.get('id') or 'g-%d' % (idx + 1))
                gname = str(group.get('name') or 'Group %d' % (idx + 1))
                item = {'label': row[1] if len(row) > 1 else ''}
                if kind == 'inline':
                    item.update(key=row[0], imageKey=row[2] if len(row) > 2 else '')
                else:
                    item['imageKey'] = row[0]
            elif isinstance(row, dict):
                group = next((g for g in metadata if isinstance(g, dict) and (not row.get('groupId') or g.get('id') == row['groupId'])), {})
                gid = str(row.get('groupId') or group.get('id') or 'g-1')
                gname = str(group.get('name') or row.get('groupName') or 'Group 1')
                item = row
            else:
                continue
            by_group.setdefault(gid, (gid, gname, []))[2].append(item)
        raw_groups = list(by_group.values())
    elif isinstance(raw.get('groups'), list):
        for idx, g in enumerate(raw['groups']):
            if not isinstance(g, dict) or not isinstance(g.get('items'), list):
                continue
            gid = str(g.get('id') or ('g-%d' % (idx + 1))).strip()
            gname = str(g.get('name') or ('Group %d' % (idx + 1))).strip()
            raw_groups.append((gid, gname, g['items']))
    else:
        sets = raw.get('emojiData')
        if not isinstance(sets, list):
            sets = remote_data.get('emojiData') if isinstance(remote_data, dict) else None
        for idx, s in enumerate(sets if isinstance(sets, list) else []):
            if not isinstance(s, dict) or not isinstance(s.get('emojis'), list) or not s['emojis']:
                continue
            emojis = s['emojis']
            lead = ''
            for e in emojis:
                if isinstance(e, dict) and isinstance(e.get('text'), str) and e['text'].strip():
                    lead = e['text'].strip()
                    break
            if len(lead) > 16:
                lead = lead[:15].rstrip() + '…'
            gid = str(s.get('setId') or ('set-%d' % (idx + 1))).strip()[:32]
            raw_groups.append((gid, lead or ('#%d' % (idx + 1)), emojis))

    groups = []
    # Compact tuple storage to keep injected gzip payload tiny:
    # inline item:        [key, label, imageKey, groupIdx]
    # sticker-image item: [imageKey, label, groupIdx]
    items = []
    seen = set()

    for gid, gname, raw_items in raw_groups:
        g_idx = len(groups)
        count = 0
        for raw_item in raw_items:
            c = classify_item(raw_item)
            if not c:
                continue
            if kind == 'inline':
                if c['kind'] != 'inline' or c['key'] in seen:
                    continue
                seen.add(c['key'])
                items.append([c['key'], c['label'], c['imageKey'], g_idx])
                count += 1
            else:
                ik = c['imageKey']
                if not ik or ik in seen:
                    continue
                if not build_sticker_preview_url(ik, cdn_base, reaction_cdn_base):
                    continue
                seen.add(ik)
                items.append([ik, c['label'], g_idx])
                count += 1
        if count > 0:
            groups.append({'id': gid, 'name': gname, 'count': count})

    if not items:
        return None
    out = {
        'id': cat_id,
        'name': name,
        'kind': kind,
        'order': order,
        'groups': groups,
        'items': items,
    }
    if cdn_base:
        out['cdnBase'] = cdn_base
    if reaction_cdn_base:
        out['reactionCdnBase'] = reaction_cdn_base
    return out


def read_catalog_file(path, cache_dir, allow_network):
    if os.path.splitext(path)[1].lower() in TABLE_EXTENSIONS:
        raw = read_table_catalog(path)
    else:
        with open(path, encoding='utf-8-sig') as f:
            raw = json.load(f)
    remote_data = None
    if isinstance(raw, dict):
        url = market_url(raw.get('remoteUrl'))
        cat_id = str(raw.get('id') or file_catalog_id(path)).strip()
        if url and SAFE_CATALOG_ID.fullmatch(cat_id):
            try:
                remote_data = fetch_remote_json(cache_dir, cat_id, url, allow_network=allow_network)
            except (OSError, ValueError):
                if not isinstance(raw.get('groups'), list) and not isinstance(raw.get('items'), list):
                    raise
    raw = prepare_catalog(raw, file_catalog_id(path), remote_data)
    return raw, normalize_catalog(raw, remote_data)


def load_favorites_seed(kit_home):
    path = os.path.join(kit_home, 'favorites.json')
    if not os.path.isfile(path):
        return []
    try:
        with open(path, 'r', encoding='utf-8') as f:
            raw = json.load(f)
    except Exception:
        return []
    arr = raw.get('items') if isinstance(raw, dict) else raw
    if not isinstance(arr, list):
        return []
    out = []
    seen = set()
    for it in arr:
        c = classify_item(it)
        if not c or c['kind'] != 'inline' or c['key'] in seen:
            continue
        seen.add(c['key'])
        out.append({
            'key': c['key'],
            'label': c['label'],
            'imageKey': c['imageKey'],
        })
    return out


def load_catalogs_dir(catalogs_dir, allow_network=True):
    if not os.path.isdir(catalogs_dir):
        return []
    cache_dir = os.path.join(catalogs_dir, '.cache')
    by_id = {}
    for fn in sorted(os.listdir(catalogs_dir)):
        if not fn.lower().endswith(('.json',) + TABLE_EXTENSIONS) or fn.startswith('.'):
            continue
        full = os.path.join(catalogs_dir, fn)
        if not os.path.isfile(full):
            continue
        try:
            _, cat = read_catalog_file(full, cache_dir, allow_network)
        except Exception:
            continue
        if cat:
            by_id[cat['id']] = cat
    return sorted(by_id.values(), key=lambda c: (c['order'], c['name']))


def _encode_payload(payload):
    raw = json.dumps(payload, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    gz = gzip.compress(raw, compresslevel=9)
    b64 = base64.b64encode(gz).decode('ascii')
    return raw, gz, b64


def select_embedded_payload(favorites, catalogs, max_embed_b64_bytes=MAX_EMBED_B64_BYTES):
    """Select a size-bounded subset to embed inline in catalog-data.js.

    Favorites are embedded first, followed by inline catalogs (prioritized over
    large sticker-image catalogs) as long as the gzip+base64 blob stays within
    max_embed_b64_bytes. Oversized catalogs still load from live-data.json.
    """
    chosen = []
    # Prioritize inline catalogs first (small, directly insertable), then order/name
    prioritized = sorted(
        catalogs,
        key=lambda c: (0 if c.get('kind') == 'inline' else 1, c.get('order', 100), c.get('name', '')),
    )
    best_payload = {'v': 1, 'favorites': favorites, 'catalogs': []}
    _, best_gz, best_b64 = _encode_payload(best_payload)
    if len(best_b64) > max_embed_b64_bytes:
        # Even favorites alone exceed budget: omit embedded blob and rely on live-data.json
        return [], b'', ''
    for cat in prioritized:
        cand_cats = chosen + [cat]
        cand_payload = {'v': 1, 'favorites': favorites, 'catalogs': cand_cats}
        _, cand_gz, cand_b64 = _encode_payload(cand_payload)
        if len(cand_b64) <= max_embed_b64_bytes:
            chosen = cand_cats
            best_gz = cand_gz
            best_b64 = cand_b64
    chosen_ids = {c['id'] for c in chosen}
    ordered_chosen = [c for c in catalogs if c['id'] in chosen_ids]
    if ordered_chosen != chosen:
        _, best_gz, best_b64 = _encode_payload({'v': 1, 'favorites': favorites, 'catalogs': ordered_chosen})
    return ordered_chosen, best_gz, best_b64


def build_bundle(kit_home, allow_network=True, max_embed_b64_bytes=MAX_EMBED_B64_BYTES):
    catalogs_dir = os.path.join(kit_home, 'catalogs')
    catalogs = load_catalogs_dir(catalogs_dir, allow_network=allow_network)
    favorites = load_favorites_seed(kit_home)
    markets = load_markets(kit_home)
    payload = {
        'v': 1,
        'favorites': favorites,
        'catalogs': catalogs,
        'markets': markets,
    }
    raw_bytes, gz_bytes, _ = _encode_payload(payload)
    digest = hashlib.sha256(raw_bytes).hexdigest()[:12]

    embedded_catalogs, embedded_gz, embedded_b64 = select_embedded_payload(
        favorites, catalogs, max_embed_b64_bytes=max_embed_b64_bytes
    )

    os.makedirs(os.path.join(kit_home, 'build'), exist_ok=True)
    live_json = os.path.join(kit_home, 'live-data.json')
    live_stamp = os.path.join(kit_home, 'live-data.stamp')
    with open(live_json, 'wb') as f:
        f.write(raw_bytes)
    stamp_val = '%d:%d:%s\n' % (int(time.time()), sum(len(c['items']) for c in catalogs), digest)
    with open(live_stamp, 'w', encoding='utf-8') as f:
        f.write(stamp_val)

    js_path = os.path.join(kit_home, 'build', 'catalog-data.js')
    live_json_url = 'file://' + urllib.parse.quote(live_json)
    live_stamp_url = 'file://' + urllib.parse.quote(live_stamp)
    lines = []
    if embedded_b64:
        lines.append('window.__LARK_INLINE_EMOJI_DATA_GZ__=' + json.dumps(embedded_b64) + ';')
    lines.append('window.__LARK_INLINE_EMOJI_MARKETS__=' + json.dumps(markets, separators=(',', ':')).replace('<', '\\u003c') + ';')
    lines.append('window.__LARK_INLINE_EMOJI_LIVE_URL__=' + json.dumps(live_json_url) + ';')
    lines.append('window.__LARK_INLINE_EMOJI_STAMP_URL__=' + json.dumps(live_stamp_url) + ';')
    js_content = '\n'.join(lines) + '\n'
    with open(js_path, 'w', encoding='utf-8') as f:
        f.write(js_content)

    return {
        'jsPath': js_path,
        'liveJson': live_json,
        'liveStamp': live_stamp,
        'favoritesCount': len(favorites),
        'catalogs': [{'id': c['id'], 'name': c['name'], 'kind': c['kind'], 'count': len(c['items'])} for c in catalogs],
        'embeddedCatalogs': [c['id'] for c in embedded_catalogs],
        'rawBytes': len(raw_bytes),
        'gzBytes': len(gz_bytes),
        'embeddedGzBytes': len(embedded_gz),
        'embeddedB64Bytes': len(embedded_b64),
        'digest': digest,
    }


if __name__ == '__main__':
    info = build_bundle(default_kit_home())
    print(json.dumps(info, ensure_ascii=False, indent=2))
