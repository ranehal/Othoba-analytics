"""Honest price rules, the Python twin of god-kit.js. Source of truth: GroceryGOD-code/godkit; copied into repos by sync.py.

A price that never changed always equals its own minimum, so "price <= minimum" alone is not an all-time low.
"""
from datetime import date


def moved(low, high):
    """Did the price ever really move? At least 3% and 1 taka."""
    return bool(low and high and high >= low * 1.03 and high - low >= 1)


def is_low(price, low, high):
    return bool(price and price > 0 and moved(low, high) and price <= low * 1.005)


def low_sql(price, low, high):
    """is_low() as an SQL condition."""
    return f"({price} > 0 AND {high} >= {low} * 1.03 AND {high} - {low} >= 1 AND {price} <= {low} * 1.005)"


def summarise(points):
    """points: (date, price) in time order; the last price of a day wins; price <= 0 or None is ignored.

    The average is weighted by how long each price lasted.
    """
    days = {}
    for d, p in points:
        if d and p and p > 0:
            days[str(d)[:10]] = p
    pts = sorted(days.items())
    if not pts:
        return dict(hist_days=0, min_price=None, max_price=None, avg_price=None, prev_price=None,
                    changed_at=None, first_seen=None, last_seen=None)
    total = weight = 0
    prev, changed = None, pts[0][0]
    for i, (d, p) in enumerate(pts):
        w = (date.fromisoformat(pts[i + 1][0]) - date.fromisoformat(d)).days if i + 1 < len(pts) else 1
        total += p * w
        weight += w
        if i and abs(p - pts[i - 1][1]) >= 0.01:
            prev, changed = pts[i - 1][1], d
    prices = [p for _, p in pts]
    return dict(hist_days=len(pts), min_price=min(prices), max_price=max(prices), avg_price=round(total / weight, 2),
                prev_price=prev, changed_at=changed, first_seen=pts[0][0], last_seen=pts[-1][0])


def summarise_rows(rows):
    """rows: (product_id, date, price) ordered by product and time -> {product_id: summary}"""
    out, pid, pts = {}, None, []
    for r in rows:
        if r[0] != pid:
            if pts:
                out[pid] = summarise(pts)
            pid, pts = r[0], []
        pts.append((r[1], r[2]))
    if pts:
        out[pid] = summarise(pts)
    return out
