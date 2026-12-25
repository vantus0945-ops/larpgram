"""Draws the marks of the mod as animated .tgs. Preview with the app's own renderer: node preview.mjs"""
import gzip, json, math

S, C, LEN = 512, 256, 180
rgb = lambda h: [round(int(h[k:k + 2], 16) / 255, 4) for k in (1, 3, 5)]
st = lambda v: {'a': 0, 'k': v}

def keys(frames, ease=0.4):
    e = dict(i={'x': [ease], 'y': [1]}, o={'x': [ease], 'y': [0]})
    return {'a': 1, 'k': [dict(t=t, s=v if isinstance(v, list) else [v], **e) for t, v in frames]}

val = lambda v: v if isinstance(v, dict) and 'k' in v else st(v)

# --- Shapes

def path(v, i, o):
    r = lambda pts: [[round(x, 1), round(y, 1)] for x, y in pts]
    return dict(v=r(v), i=r(i), o=r(o), c=True)

def seal(r, depth, turn=0.0, n=10):
    v, i, o = [], [], []
    for k in range(n * 2):
        a = -math.pi / 2 + (k + turn * 2) * math.pi / n
        rad = r if k % 2 == 0 else r - depth
        h = rad * math.pi / n * 0.44
        tx, ty = -math.sin(a) * h, math.cos(a) * h
        v.append([C + rad * math.cos(a), C + rad * math.sin(a)]); i.append([-tx, -ty]); o.append([tx, ty])
    return path(v, i, o)

def turning_seal(r, depth, start, end):
    """The outline turns by one petal while the light on it stays in place."""
    frames = []
    for k in range(17):
        x = k / 16
        y = 1 + 2.2 * (x - 1) ** 3 + 1.2 * (x - 1) ** 2  # overshoots and settles
        e = dict(i={'x': 1, 'y': 1}, o={'x': 0, 'y': 0})
        frames.append(dict(t=start + (end - start) * x, s=[seal(r, depth, y)], **e))
    return {'a': 1, 'k': frames}

def heart(k=1.0, cx=C, cy=262):
    m = lambda pts, dx=0, dy=0: [[x * k + dx, y * k + dy] for x, y in pts]
    return path(m([(0, 190), (-206, -62), (-104, -186), (0, -124), (104, -186), (206, -62)], cx, cy),
                m([(40, -26), (0, 92), (-58, 0), (-24, -38), (-48, 0), (0, -70)]),
                m([(-40, -26), (0, -70), (48, 0), (24, -38), (58, 0), (0, 92)]))

def poly(pts, closed=True):
    z = [[0, 0]] * len(pts)
    return dict(v=[list(p) for p in pts], i=z, o=z, c=closed)

def star(r, q=0.16):
    v = [(0, -r), (r * q, -r * q), (r, 0), (r * q, r * q), (0, r), (-r * q, r * q), (-r, 0), (-r * q, -r * q)]
    return poly(v)

# --- Paint

def sh(p): return {'ty': 'sh', 'ks': p if 'a' in p else st(p)}
def ell(x, y, w, h=None): return {'ty': 'el', 'p': st([x, y]), 's': st([w, h or w])}
def fl(c, o=100): return {'ty': 'fl', 'c': st(rgb(c) + [1]), 'o': val(o), 'r': 1}
def line(c, w, o=100): return {'ty': 'st', 'c': st(rgb(c) + [1]), 'o': val(o), 'w': st(w), 'lc': 2, 'lj': 2}

def stops(colors, alphas=None):
    n = len(colors)
    pos = [round(k / (n - 1), 4) for k in range(n)] if not isinstance(colors[0], tuple) else [p for p, _ in colors]
    cs = colors if not isinstance(colors[0], tuple) else [c for _, c in colors]
    k = [x for p, c in zip(pos, cs) for x in [p] + rgb(c)]
    if alphas: k += [x for p, a in zip(pos, alphas) for x in (p, a)]
    return {'p': n, 'k': st(k)}

def grad(colors, s, e, alphas=None, radial=False, width=None, o=100):
    g = {'ty': 'gs' if width else 'gf', 'o': val(o), 't': 2 if radial else 1, 's': val(s), 'e': val(e), 'g': stops(colors, alphas)}
    if width: g.update(w=st(width), lc=2, lj=2)
    else: g['r'] = 1
    return g

def sweep(start, end, power=0.85):
    """A band of light that runs across the shape it paints."""
    w = '#FFFFFF'
    band = [(0, w), (0.32, w), (0.5, w), (0.68, w), (1, w)]
    hide = {'a': 1, 'k': [dict(t=0, s=[0], h=1), dict(t=start, s=[100], h=1), dict(t=end, s=[0], h=1)]}
    return grad(band, keys([(start, [-330, -60]), (end, [470, 220])], 0.5), keys([(start, [-70, 60]), (end, [730, 340])], 0.5), [0, 0, power, 0, 0], o=hide)

def group(items, p=(0, 0), a=(0, 0), s=100, r=0, o=100):
    s = s if isinstance(s, dict) else st([s, s])
    return {'ty': 'gr', 'it': items + [{'ty': 'tr', 'p': val(p if isinstance(p, dict) else list(p)), 'a': st(list(a)), 's': s, 'r': val(r), 'o': val(o)}]}

def twinkle(x, y, r, edge, start, length=46):
    # The edge keeps a white spark visible on a white screen.
    a, b, c = start, start + length // 2, start + length
    return group([sh(star(r, 0.2)), fl('#FFFFFF'), line(edge, 16)], p=(x, y), s=keys([(a, [0, 0]), (b, [100, 100]), (c, [0, 0])]), r=keys([(a, -30), (c, 60)]))

# --- The marks

def member():
    base = [sh(turning_seal(246, 25, 4, 74)), grad(['#25CDA6', '#04787F'], [C, 10], [C, 502])]
    face = [sh(turning_seal(220, 22, 4, 74)), sweep(96, 142), grad(['#FFFFFF'] * 2, [200, 90], [200, 330], [0.5, 0], radial=True), grad(['#5BF5C4', '#12CDB0', '#08A3A8'], [C, 37], [C, 475])]
    check = poly([(158, 266), (228, 334), (358, 192)], False)
    trim = {'ty': 'tm', 's': st(0), 'e': {'a': 1, 'k': [dict(t=0, s=[100], h=1), dict(t=12, s=[0], i={'x': [0.3], 'y': [1]}, o={'x': [0.5], 'y': [0]}), dict(t=44, s=[100])]}, 'o': st(0), 'm': 1}
    pop = keys([(0, [100, 100]), (12, [60, 60]), (44, [118, 118]), (60, [95, 95]), (74, [100, 100]), (180, [100, 100])])
    fade = keys([(0, 100), (11, 0), (13, 100), (180, 100)])
    mark = lambda c, o, dy: group([sh(check), trim, line(c, 58, o)], p=(C, C + dy), a=(C, C), s=pop, o=fade)
    body = keys([(0, [100, 100]), (12, [92, 92]), (40, [104, 104]), (58, [99, 99]), (72, [100, 100]), (180, [100, 100])])
    return [twinkle(424, 96, 66, '#2FD9BC', 112), twinkle(96, 408, 46, '#2FD9BC', 128),
            group([mark('#FFFFFF', 100, 0), mark('#046A74', 40, 14), group(face), group(base)], p=(C, C), a=(C, C), s=body)]

def supporter():
    beat = keys([(0, [100, 100]), (10, [90, 90]), (22, [112, 112]), (34, [97, 97]), (46, [108, 108]), (62, [100, 100]),
                 (90, [100, 100]), (100, [90, 90]), (112, [112, 112]), (124, [97, 97]), (136, [108, 108]), (152, [100, 100]), (180, [100, 100])])
    shine = path([(92, 196), (150, 118)], [(0, 0), (-34, 4)], [(4, -44), (0, 0)]); shine['c'] = False
    big = group([
        group([sh(shine), line('#FFFFFF', 34, 90)]),
        group([sh(heart(0.94)), sweep(54, 96, 0.7), grad(['#FFFFFF'] * 2, [170, 130], [170, 340], [0.45, 0], radial=True), grad(['#FF8AC2', '#FF3F8E', '#E3125F'], [C, 80], [C, 450])]),
        group([sh(heart(1.05)), grad(['#F2478F', '#A8064A'], [C, 60], [C, 470]), line('#C70F57', 14)]),
    ], p=(C, 262), a=(C, 262), s=beat)
    def drift(x, k, start, color):
        end = start + 74
        rise = keys([(start, [x, 176]), (end, [x + 26, 34])], 0.3)
        size = keys([(start, [0, 0]), (start + 20, [100, 100]), (end - 18, [92, 92]), (end, [0, 0])])
        return group([sh(heart(k, 0, 0)), fl('#FFFFFF' if color is None else color), line('#FFFFFF', 22)], p=rise, s=size, r=keys([(start, -16), (start + 37, 16), (end, -10)]))
    return [drift(404, 0.2, 18, '#FF5DA2'), drift(82, 0.15, 104, '#FF8AC2'), twinkle(410, 356, 50, '#FF6FB0', 84), big]

def owner():
    body = poly([(82, 384), (54, 178), (168, 262), (C, 100), (344, 262), (458, 178), (430, 384)])
    gold = ['#FFF08A', '#FFC928', '#F58A07']
    band = {'ty': 'rc', 'p': st([C, 408]), 's': st([372, 76]), 'r': st(30)}
    ball = lambda x, y, d: group([group([ell(x - d * .14, y - d * .16, d * .34), fl('#FFFFFF', 95)]), group([ell(x, y, d), grad(['#FFF3A0', '#FFB20F'], [x, y - d / 2], [x, y + d / 2]), line('#C86400', 12)])])
    def gem(x, d, light, dark, start):
        glow = keys([(0, 0), (start, 0), (start + 14, 100), (start + 34, 0), (180, 0)])
        shape = poly([(x, 408 - d), (x + d, 408), (x, 408 + d), (x - d, 408)])
        return group([group([sh(shape), fl('#FFFFFF', glow)]), group([sh(poly([(x, 408 - d), (x + d * .5, 408 - d * .1), (x - d * .5, 408 - d * .1)])), fl('#FFFFFF', 60)]), group([sh(shape), grad([light, dark], [x, 408 - d], [x, 408 + d]), line(dark, 8)])])
    crown = [
        gem(C, 27, '#FF7AA8', '#D30B4E', 66), gem(142, 19, '#7FE3FF', '#0A7FE0', 78), gem(370, 19, '#7FE3FF', '#0A7FE0', 90),
        group([band, sweep(66, 124, 0.8), grad(['#FFE36A', '#F39A0C'], [C, 370], [C, 446]), line('#C86400', 14)]),
        ball(C, 86, 64), ball(48, 166, 54), ball(464, 166, 54),
        group([sh(body), sweep(66, 124, 0.95), grad(['#FFFFFF'] * 2, [210, 170], [210, 330], [0.5, 0], radial=True), grad(gold, [C, 100], [C, 390]), line('#FFC21F', 16)]),
        group([sh(body), line('#C86400', 40)]),
    ]
    hop = keys([(0, [C, 446]), (10, [C, 450]), (26, [C, 412]), (42, [C, 448]), (52, [C, 440]), (62, [C, 446]), (180, [C, 446])])
    squash = keys([(0, [96, 96]), (10, [102, 86]), (26, [93, 101]), (42, [100, 91]), (54, [95, 97]), (64, [96, 96]), (180, [96, 96])])
    tilt = keys([(0, 0), (10, 0), (26, -9), (42, 5), (56, -2), (68, 0), (180, 0)])
    return [twinkle(C + 6, 82, 70, '#FFB81F', 112), twinkle(446, 172, 54, '#FFB81F', 130), twinkle(66, 172, 48, '#FFB81F', 94),
            group(crown, p=hop, a=(C, 446), s=squash, r=tilt)]

def telegram():
    """People who work on Telegram: a star on a violet seal, far from Telegram's own blue tick and plane."""
    base = [sh(turning_seal(246, 25, 4, 74)), grad(['#8B5CFF', '#3B1FA8'], [C, 10], [C, 502])]
    face = [sh(turning_seal(220, 22, 4, 74)), sweep(96, 142), grad(['#FFFFFF'] * 2, [200, 90], [200, 330], [0.5, 0], radial=True), grad(['#B79BFF', '#8257F5', '#5A34D6'], [C, 37], [C, 475])]
    five = poly([(C + r * math.sin(k * math.pi / 5), C - r * math.cos(k * math.pi / 5)) for k in range(10) for r in [122 if k % 2 == 0 else 60]])
    pop = keys([(0, [100, 100]), (12, [60, 60]), (44, [118, 118]), (60, [95, 95]), (74, [100, 100]), (180, [100, 100])])
    spin = keys([(0, 0), (12, -30), (52, 80), (74, 72), (180, 72)])
    mark = lambda c, o, dy: group([sh(five), fl(c, o), line(c, 26, o)], p=(C, C + 6 + dy), a=(C, C), s=pop, r=spin)
    body = keys([(0, [100, 100]), (12, [92, 92]), (40, [104, 104]), (58, [99, 99]), (72, [100, 100]), (180, [100, 100])])
    return [twinkle(424, 96, 66, '#8F6BFF', 112), twinkle(96, 408, 46, '#8F6BFF', 128),
            group([mark('#FFFFFF', 100, 0), mark('#2A1480', 40, 14), group(face), group(base)], p=(C, C), a=(C, C), s=body)]

def lottie(name, shapes):
    layer = {'ddd': 0, 'ind': 1, 'ty': 4, 'nm': name, 'sr': 1, 'ao': 0, 'ip': 0, 'op': LEN, 'st': 0, 'bm': 0, 'shapes': shapes,
             'ks': {'o': st(100), 'r': st(0), 'p': st([C, C, 0]), 'a': st([C, C, 0]), 's': st([100, 100, 100])}}
    return {'tgs': 1, 'v': '5.5.2', 'fr': 60, 'ip': 0, 'op': LEN, 'w': S, 'h': S, 'nm': name, 'ddd': 0, 'assets': [], 'layers': [layer]}

if __name__ == '__main__':
    for f in (member, supporter, owner, telegram):
        data = gzip.compress(json.dumps(lottie(f.__name__, f()), separators=(',', ':')).encode(), 9, mtime=0)
        open(f.__name__ + '.tgs', 'wb').write(data)
        print(f.__name__, len(data), 'bytes')
