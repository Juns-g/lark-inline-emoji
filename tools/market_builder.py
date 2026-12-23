#!/usr/bin/env python3
"""Build a static JSON market from catalog files and exported emoji tables."""
import argparse
import datetime
import hashlib
import json
from pathlib import Path

from catalog_builder import SAFE_CATALOG_ID, TABLE_EXTENSIONS, build_sticker_preview_url, market_url, read_catalog_file


def _pack_cover_url(raw, pack):
    explicit = market_url(raw.get('coverUrl'))
    if explicit:
        return explicit
    items = pack.get('items') or []
    if not items:
        return ''
    first = items[0]
    img_key = first[0] if pack.get('kind') == 'sticker-image' else (first[2] if len(first) > 2 else '')
    if not img_key:
        return ''
    return build_sticker_preview_url(img_key, pack.get('cdnBase'), pack.get('reactionCdnBase')) or ''


def _pack_description(raw, pack):
    desc = str(raw.get('description') or '').strip()
    if desc:
        return desc
    names = [g.get('name', '').strip() for g in (pack.get('groups') or []) if g.get('name', '').strip()]
    if not names:
        return ''
    preview = '、'.join(names[:3])
    return ('含 %s 等 %d 组' % (preview, len(names))) if len(names) > 3 else ('含 %s' % preview)


def shard_catalog(catalog, limit):
    if len(catalog['items']) <= limit:
        yield catalog
        return
    groups = [[] for _ in catalog['groups']]
    for item in catalog['items']:
        groups[item[-1]].append(item)
    batch_groups, batch_items = [], []
    part = 1

    def emit():
        suffix = '-p%d' % part
        return dict(catalog, id=catalog['id'][:64 - len(suffix)] + suffix,
                    name='%s (%d)' % (catalog['name'], part), groups=batch_groups, items=batch_items)

    for group, rows in zip(catalog['groups'], groups):
        for offset in range(0, len(rows), limit):
            chunk = rows[offset:offset + limit]
            if batch_items and len(batch_items) + len(chunk) > limit:
                yield emit()
                part += 1
                batch_groups, batch_items = [], []
            batch_items.extend(row[:-1] + [len(batch_groups)] for row in chunk)
            batch_groups.append(dict(group, count=len(chunk)))
    if batch_items:
        yield emit()


def build_market(input_dir, out_dir, market_id, market_name, description='', scope='public', max_pack_items=300,
                 allow_network=True):
    if not SAFE_CATALOG_ID.fullmatch(market_id) or not market_name.strip():
        raise ValueError('Market requires a safe ID (letters, digits, _ or -) and a nonempty name')
    if max_pack_items < 1 or scope not in ('public', 'tenant'):
        raise ValueError('Expected max-pack-items >= 1 and scope public or tenant')
    input_dir, out_dir = Path(input_dir), Path(out_dir)
    if input_dir.resolve() == out_dir.resolve():
        raise ValueError('Input and output directories must differ')
    entries = []
    files = {}
    for path in sorted(input_dir.iterdir()):
        if not path.is_file() or path.name.startswith('.') or path.suffix.lower() not in ('.json',) + TABLE_EXTENSIONS:
            continue
        try:
            raw, catalog = read_catalog_file(path, input_dir / '.cache', allow_network)
            if not catalog:
                raise ValueError('no usable catalog items (remote sources need HTTPS and a fetch or cached JSON)')
        except (OSError, ValueError) as exc:
            raise ValueError('%s: %s' % (path.name, exc)) from exc
        for pack in shard_catalog(catalog, max_pack_items):
            pack_id = pack['id']
            if pack_id in files:
                raise ValueError('Duplicate pack ID: ' + pack_id)
            data = json.dumps(pack, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode('utf-8') + b'\n'
            files[pack_id] = data
            tags = raw.get('tags')
            entry = {
                'id': pack_id, 'name': pack['name'], 'description': _pack_description(raw, pack),
                'kind': pack['kind'], 'scope': scope, 'count': len(pack['items']),
                'tags': [tag for tag in tags if isinstance(tag, str)] if isinstance(tags, list) else [],
                'coverUrl': _pack_cover_url(raw, pack),
                'version': hashlib.sha256(data).hexdigest()[:16], 'packUrl': 'packs/' + pack_id + '.json',
            }
            if scope == 'tenant' and pack['kind'] == 'inline':
                seen_groups, probes = set(), []
                for row in pack['items']:
                    gid = row[3] if len(row) > 3 else 0
                    if gid not in seen_groups and row[0]:
                        seen_groups.add(gid)
                        probes.append(str(row[0]))
                    if len(probes) >= 4:
                        break
                if probes:
                    entry['probeKeys'] = probes
            entries.append(entry)
    registry = {'v': 1, 'id': market_id, 'name': market_name, 'description': description,
                'updatedAt': datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat(), 'packs': entries}
    (out_dir / 'packs').mkdir(parents=True, exist_ok=True)
    for pack_id, data in files.items():
        (out_dir / 'packs' / (pack_id + '.json')).write_bytes(data)
    (out_dir / 'registry.json').write_text(json.dumps(registry, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    (out_dir / '_headers').write_text('/*\n  Access-Control-Allow-Origin: *\n', encoding='utf-8')
    return registry


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--input-dir', required=True)
    parser.add_argument('--out-dir', required=True)
    parser.add_argument('--market-id', required=True)
    parser.add_argument('--market-name', required=True)
    parser.add_argument('--description', default='')
    parser.add_argument('--scope', choices=('public', 'tenant'), default='public')
    parser.add_argument('--max-pack-items', type=int, default=300)
    parser.add_argument('--no-network', action='store_true')
    args = parser.parse_args()
    try:
        registry = build_market(args.input_dir, args.out_dir, args.market_id, args.market_name, args.description,
                                args.scope, args.max_pack_items, not args.no_network)
    except (OSError, ValueError) as exc:
        parser.error(str(exc))
    print('Built %d pack(s) in %s' % (len(registry['packs']), args.out_dir))


if __name__ == '__main__':
    main()
