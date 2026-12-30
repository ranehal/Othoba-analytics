"""The small files the dashboard loads, made from the full product list.

frontend/light/meta.json    dates, categories, file list
frontend/light/items_N.json one column per field, in the page's default order (with photo, listed now, biggest discount first)
frontend/light/hist_N.json  price changes of the products whose number % HIST_FILES is N; loaded when a graph opens

The full files (othoba_products_partN.json, 218 MB) stay for other readers.
"""
import json
import os
import re
from collections import Counter, defaultdict
from datetime import date, timedelta

from price_rules import summarise

FIRST, CHUNK, HIST_FILES = 6000, 40000, 64
NO_PHOTO = re.compile(r'default-product|default-image|default_img|othoba-loader|sold_out\.png|placehold|plholder', re.I)
HOST = re.compile(r'^https?://(?:(?:images|cdn)\.othoba\.com|s3-ap-southeast-1\.amazonaws\.com/images\.othoba\.com)/', re.I)


def num(v):
    v = round(float(v or 0), 2)
    return int(v) if v == int(v) else v


def photo(url):
    """Path on Othoba's photo server, a full address for any other server, '' when there is no real photo."""
    url = (url or '').strip()
    return '' if not url.startswith('http') or NO_PHOTO.search(url) else HOST.sub('', url)


def changes(history):
    """[(day, price)] with only the days on which the price changed; -1 means out of stock."""
    out = []
    for h in history:
        p = num(h['price']) if h.get('price') and h['price'] > 0 else -1
        if not out or out[-1][1] != p:
            out.append((h['date'][:10], p))
    return out


def write(path, data):
    with open(path + '.tmp', 'w', encoding='utf-8') as f:
        json.dump(data, f, separators=(',', ':'), ensure_ascii=False)
    os.replace(path + '.tmp', path)


def export(products, folder, generated):
    os.makedirs(folder, exist_ok=True)
    first_days = [p['first_seen'] for p in products if p.get('first_seen')]
    base = date.fromisoformat(min(first_days, default=generated)[:10])
    day = lambda s: (date.fromisoformat(s[:10]) - base).days if s else -1

    # The website scraper only knows a category's short name; the app also knows where it belongs
    paths = defaultdict(Counter)
    for p in products:
        if ' > ' in (p.get('category_path') or ''):
            paths[p['category']][p['category_path']] += 1
    parent = {c: n.most_common(1)[0][0].split(' > ')[0] for c, n in paths.items()}

    recent = (date.fromisoformat(generated) - timedelta(days=14)).isoformat()
    rows = []
    for p in products:
        price = num(p.get('current_price')) if (p.get('current_price') or 0) > 0 else 0
        old, seen = p.get('old_price') or 0, (p.get('last_seen') or '')[:10]
        rows.append((not photo(p.get('image')), price <= 0 or seen < recent, price / old - 1 if old > price > 0 else 0, str(p['id']).replace('ot_', ''), price, p))
    rows.sort(key=lambda r: r[:4])

    cats, hist = {}, defaultdict(dict)
    columns = ('id', 'n', 'c', 'p', 'o', 'lo', 'hi', 'av', 'pv', 'ch', 'f', 'l', 'k', 's', 'r', 'i')
    files, start = [], 0
    while start < len(rows):
        part = rows[start:start + (CHUNK if start else FIRST)]
        col = {c: [] for c in columns}
        for _, _, _, pid, price, p in part:
            h = p.get('history') or []
            s = summarise([(x['date'], x['price']) for x in h])
            category = p.get('category') or 'Uncategorized'
            values = (int(pid) if pid.isdigit() else pid, p['name'], cats.setdefault(category, len(cats)),
                      price, num(p.get('old_price')), num(s['min_price'] or price), num(s['max_price'] or price), num(s['avg_price'] or price), num(s['prev_price']),
                      day(s['changed_at']) if s['prev_price'] else -1, day(p.get('first_seen')), day(p.get('last_seen')), s['hist_days'],
                      p.get('sold') or 0, p.get('rating') or 0, photo(p.get('image')))
            for c, v in zip(columns, values):
                col[c].append(v)
            points = changes(h)
            if len(points) > 1:
                shard = int(pid) % HIST_FILES if pid.isdigit() else 0
                hist[shard][pid] = [v for d, x in points for v in (day(d), x)]
        name = f'items_{len(files) + 1}.json'
        write(os.path.join(folder, name), col)
        files.append(name)
        start += len(part)
    for shard in range(HIST_FILES):
        write(os.path.join(folder, f'hist_{shard}.json'), dict(sorted(hist[shard].items())))
    write(os.path.join(folder, 'meta.json'), {
        'base': base.isoformat(), 'generated': generated, 'total': len(rows), 'files': files, 'hist_files': HIST_FILES,
        'categories': [[c, parent.get(c, '')] for c in cats]})
    for old in os.listdir(folder):  # a shorter list needs fewer files than yesterday
        if re.fullmatch(r'items_\d+\.json', old) and old not in files:
            os.remove(os.path.join(folder, old))
    return files
