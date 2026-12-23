#!/usr/bin/env python3
"""Build compact gzipped + live JSON payload from local emoji catalogs and favorites.

Zero dependencies: Python 3 stdlib only.
"""
import base64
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
REMOTE_CACHE_TTL_SEC = 24 * 60 * 60
# Keep embedded base64 payload compact so combined lark-api-injected.js stays well
# below Lark Desktop's ~704 KiB preload script buffer ceiling (0xB0000 bytes).
# Full catalogs (including large sticker packs) are always written to live-data.json.
MAX_EMBED_B64_BYTES = 48 * 1024


def default_kit_home():
    return os.environ.get('LIE_KIT_HOME') or os.path.expanduser('~/.lark-inline-emoji')


def safe_https_base(value):
    if not isinstance(value, str):
        return None
    s = value.strip()
    if not s:
        return None
    parsed = urllib.parse.urlparse(s)
    if parsed.scheme != 'https' or not parsed.netloc:
        return None
    return s if s.endswith('/') else s + '/'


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
    parsed = urllib.parse.urlparse(remote_url)
    if parsed.scheme != 'https':
        return None
    req = urllib.request.Request(
        remote_url,
        headers={'Accept': 'application/json', 'Accept-Encoding': 'gzip', 'User-Agent': 'lark-inline-emoji/0.1'},
    )
    with urllib.request.urlopen(req, timeout=25) as resp:
        body = resp.read()
        if resp.headers.get('Content-Encoding', '').lower() == 'gzip':
            body = gzip.decompress(body)
        data = json.loads(body.decode('utf-8'))
    os.makedirs(cache_dir, exist_ok=True)
    with open(cache_file, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False)
    return data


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
    if isinstance(raw.get('groups'), list):
        for idx, g in enumerate(raw['groups']):
            if not isinstance(g, dict) or not isinstance(g.get('items'), list):
                continue
            gid = str(g.get('id') or ('g-%d' % (idx + 1))).strip()
            gname = str(g.get('name') or ('Group %d' % (idx + 1))).strip()
            raw_groups.append((gid, gname, g['items']))
    elif isinstance(remote_data, dict) and isinstance(remote_data.get('emojiData'), list):
        for idx, s in enumerate(remote_data['emojiData']):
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
        if not fn.endswith('.json') or fn.startswith('.'):
            continue
        full = os.path.join(catalogs_dir, fn)
        if not os.path.isfile(full):
            continue
        try:
            with open(full, 'r', encoding='utf-8') as f:
                raw = json.load(f)
        except Exception:
            continue
        remote_data = None
        remote_url = raw.get('remoteUrl') if isinstance(raw, dict) else None
        cat_id = str(raw.get('id') or '').strip() if isinstance(raw, dict) else ''
        if isinstance(remote_url, str) and remote_url.strip() and SAFE_CATALOG_ID.match(cat_id):
            try:
                remote_data = fetch_remote_json(cache_dir, cat_id, remote_url.strip(), allow_network=allow_network)
            except Exception:
                remote_data = None
        cat = normalize_catalog(raw, remote_data)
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
    payload = {
        'v': 1,
        'favorites': favorites,
        'catalogs': catalogs,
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
