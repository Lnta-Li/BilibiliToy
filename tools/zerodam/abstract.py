"""Geometric abstraction — rebuild a UE StaticMesh as clean flat planes.

Decimation always ends in slivers and torn silhouettes because it keeps the
source topology and merely deletes triangles. This module throws the topology
away and re-derives the surface from scratch:

    1. weld, measure every source triangle
    2. grow planar patches (normal coherence + plane offset)
    3. refit each patch, snap near-axis normals onto the world axes
    4. merge patches that became coplanar after snapping
    5. trace each patch boundary, simplify it, square it into a rectilinear loop
    6. emit one polygon per patch, ear-clipped, flat shaded

A wall made of 900 triangles becomes one quad. Everything else is bookkeeping.

Usage
    python abstract.py <mesh> [--raw DIR] [--out DIR] [--stats]
"""
import json
import math
import os
import sys

import numpy as np

RAW = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'raw')
OUT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                   '..', '..', 'public', 'zerodam', 'data'))

# ------------------------------------------------------------------ tuning
# All lengths are metres; the source mesh is converted on load.
P = {
    'weld':       0.006,   # merge vertices closer than 6 mm
    'min_face':   0.0004,  # drop source triangles under 4 cm^2
    'passthrough': 1500,   # below this the asset is already low-poly
    'skin_gap':   0.45,    # outer/inner skin spacing of a double-walled shell
    'grow_deg':   16.0,    # normal coherence while region growing
    'grow_off':   0.055,   # plane offset tolerance while growing
    'snap_deg':   9.0,     # snap a patch normal onto a world axis
    'merge_off':  0.035,   # coplanar re-merge after snapping
    'merge_deg':  4.0,
    'min_patch':  None,    # auto: scales with the model's total surface
    'thin_area':  None,    # auto: same
    'thin_ratio': 0.030,   # area / bbox-diagonal^2 under which a patch is a strip
    'rdp':        0.055,   # base contour tolerance (scaled by patch size)
    'rdp_min':    0.045,
    'rdp_max':    0.240,
    'square_deg': 14.0,    # force an edge onto the in-plane axis
    'min_edge':   0.22,    # collapse contour edges shorter than this
}

AXES = np.eye(3, dtype=np.float64)


# ------------------------------------------------------------------ palette
# Deliberately bright and clean: a low-poly board reads through flat colour
# contrast, not through texture. Keys are matched against material slot names.
PALETTE = [
    ('glass',      '#7cb9cc'),
    ('window',     '#7cb9cc'),
    ('steel',      '#9fb2bd'),
    ('metal',      '#9fb2bd'),
    ('shelf',      '#9fb2bd'),
    ('marble',     '#f4efe4'),
    ('tile',       '#e2dbcb'),
    ('brick',      '#d0805f'),
    ('wood',       '#c19565'),
    ('concrete',   '#cdc8ba'),
    ('exterwall',  '#f3eee2'),
    ('wall',       '#eee7d8'),
    ('layer',      '#e0d8c6'),
    ('trim',       '#c9bda6'),
    ('roof',       '#8b9aa6'),
]
FALLBACK = '#d6d0c2'


def hexrgb(h):
    h = h.lstrip('#')
    return np.array([int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)], dtype=np.float32)


def colour_for(name):
    low = name.lower()
    for key, hexv in PALETTE:
        if key in low:
            return hexrgb(hexv)
    return hexrgb(FALLBACK)


ROOF_COL = hexrgb('#8b9aa6')

# Role palette. When a mesh comes in with one merged material section — which
# is what this build's exporter hands back for most static meshes — there is no
# texture information left to sample, and mapping a single "wall" slot over the
# whole building gives one flat cream silhouette. Colour is therefore derived
# from what a face *does* on the massing: top surface, underside, trim, field.
# That is also the more portable rule, and the one a stylised board wants.
ROLE = {
    'wall':   hexrgb('#ece1cb'),   # the big readable planes
    'frame':  hexrgb('#d07a52'),   # window surrounds, sills, ledges -> the accent
    'roof':   hexrgb('#7f95a3'),   # cool slate: roof must not melt into facade
    'soffit': hexrgb('#b9b09c'),   # undersides, recesses
    'trim':   hexrgb('#d8cdb5'),   # narrow horizontal bands on a wall
    # ground family: cliffs, soil, roads and terrain patches are not buildings
    # and must not borrow the roof slate, or the whole map turns into one colour
    'ground': hexrgb('#7e8b6f'),
    'rock':   hexrgb('#98988f'),
    'soil':   hexrgb('#b0a68a'),
}

GROUND_WORDS = ('terrain', 'nature', 'road', 'ground', 'soil', 'cliff', 'rock',
               'water', 'floor', 'dirt', 'sand', 'grass')
# A boulder is not a lawn. These keep the rock tone no matter which way the
# face points -- painting the flat top of a cliff cluster grass-green is what
# made the overview read as scattered leaves instead of terrain.
ROCK_WORDS = ('cliff', 'rock', 'boulder', 'stone')


def role_colour(pn, area, diag, use_mat, matc, name=''):
    """One flat colour per patch, chosen from the patch's role on the massing."""
    low = name.lower()
    if any(w in low for w in ROCK_WORDS):
        return ROLE['soil'] if pn[2] < -0.55 else ROLE['rock']
    if any(w in low for w in GROUND_WORDS):
        if pn[2] > 0.50:
            return ROLE['ground']
        if pn[2] < -0.50:
            return ROLE['soil']
        return ROLE['rock']
    if pn[2] > 0.50:
        return ROLE['roof']
    if pn[2] < -0.50:
        return ROLE['soffit']
    if use_mat and matc is not None:
        return matc
    # A strip is tall and thin: window mullions, sills, copings. Giving those
    # the accent colour is what draws the facade rhythm without any texture.
    if diag > 1e-6 and area / (diag * diag) < 0.055:
        return ROLE['frame']
    if abs(pn[2]) > 0.35:
        return ROLE['trim']
    return ROLE['wall']


# ------------------------------------------------------------------ io
def load(mesh_dir):
    pos = np.fromfile(os.path.join(mesh_dir, 'pos.f32'), dtype=np.float32).reshape(-1, 3)
    idx = np.fromfile(os.path.join(mesh_dir, 'idx.u32'), dtype=np.uint32).reshape(-1, 3)
    meta = json.load(open(os.path.join(mesh_dir, 'meta.json'), encoding='utf-8'))
    return pos.astype(np.float64) * 0.01, idx.astype(np.int64), meta


def weld(pos, tri, quantum):
    """Merge coincident vertices.

    Returns the welded vertices, the surviving triangles, and the indices of
    those triangles in the *source* array — welding can collapse a triangle to
    a line, and everything indexed by face has to follow that drop."""
    key = np.round(pos / quantum).astype(np.int64)
    _, first, inverse = np.unique(key, axis=0, return_index=True, return_inverse=True)
    newpos = pos[first]
    newtri = inverse.reshape(-1)[tri]
    ok = ((newtri[:, 0] != newtri[:, 1]) &
          (newtri[:, 1] != newtri[:, 2]) &
          (newtri[:, 0] != newtri[:, 2]))
    return newpos, newtri[ok], np.flatnonzero(ok)


def face_frame(v, f):
    """Unit outward normal, area and centroid of every triangle."""
    a, b, c = v[f[:, 0]], v[f[:, 1]], v[f[:, 2]]
    raw = np.cross(c - a, b - a)          # UE/D3D wind front faces clockwise
    ln = np.linalg.norm(raw, axis=1)
    ln[ln == 0] = 1.0
    return raw / ln[:, None], ln * 0.5, (a + b + c) / 3.0


def ray_hits(p, d, v, f, eps=0.02):
    """Ray/triangle count, vectorised. A handful of these decides orientation."""
    a = v[f[:, 0]]
    e1 = v[f[:, 1]] - a
    e2 = v[f[:, 2]] - a
    h = np.cross(np.broadcast_to(d, e2.shape), e2)
    det = (e1 * h).sum(1)
    ok = np.abs(det) > 1e-10
    inv = np.zeros_like(det)
    inv[ok] = 1.0 / det[ok]
    s = p[None, :] - a
    u = inv * (s * h).sum(1)
    q = np.cross(s, e1)
    vv = inv * (q * np.broadcast_to(d, e1.shape)).sum(1)
    t = inv * (e2 * q).sum(1)
    hit = ok & (u >= -1e-6) & (vv >= -1e-6) & (u + vv <= 1 + 1e-6) & (t > eps)
    return int(hit.sum())


def ray_nearest(p, d, v, f, limit, eps=0.04):
    """Nearest hit distance along `d`, or inf. Used to spot the inner skin of a
    double-walled shell: its outward normal points straight at the outer skin a
    few centimetres away."""
    a = v[f[:, 0]]
    e1 = v[f[:, 1]] - a
    e2 = v[f[:, 2]] - a
    h = np.cross(np.broadcast_to(d, e2.shape), e2)
    det = (e1 * h).sum(1)
    ok = np.abs(det) > 1e-10
    inv = np.zeros_like(det)
    inv[ok] = 1.0 / det[ok]
    s = p[None, :] - a
    u = inv * (s * h).sum(1)
    q = np.cross(s, e1)
    vv = inv * (q * np.broadcast_to(d, e1.shape)).sum(1)
    t = inv * (e2 * q).sum(1)
    hit = ok & (u >= -1e-6) & (vv >= -1e-6) & (u + vv <= 1 + 1e-6) & (t > eps) & (t < limit)
    if not hit.any():
        return float('inf')
    return float(t[hit].min())


def orient_outward(v, f, n, a):
    """Flip a shell that was authored inside-out.

    Several shells in the source face inward, and a shell-level sign error is
    invisible until the roof renders black. Rather than trust the signed
    volume (these are open surfaces, so it is meaningless), fire a ray out of
    the largest faces: a ray that escapes means the normal points outdoors."""
    order = np.argsort(-a)[:48]
    inward = outward = 0
    for k in order:
        p = v[f[k]].mean(0)
        d = n[k]
        if ray_hits(p + d * 0.06, d, v, f) > 0:
            inward += 1
        else:
            outward += 1
    return inward > outward


def adjacency(f, nv):
    e = np.concatenate([f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]], axis=0)
    face_of = np.tile(np.arange(len(f)), 3)
    key = np.minimum(e[:, 0], e[:, 1]) * np.int64(nv) + np.maximum(e[:, 0], e[:, 1])
    order = np.argsort(key, kind='stable')
    key, face_of = key[order], face_of[order]
    cuts = np.flatnonzero(np.r_[True, key[1:] != key[:-1]])
    ends = np.r_[cuts[1:], len(key)]
    nb = [[] for _ in range(len(f))]
    for s, t in zip(cuts, ends):
        if t - s != 2:            # open edge or non-manifold junction
            continue
        i, j = face_of[s], face_of[s + 1]
        nb[i].append(j)
        nb[j].append(i)
    return nb


# ------------------------------------------------------------------ planes
def fit_plane(points, weights):
    w = weights / max(weights.sum(), 1e-9)
    m = (points * w[:, None]).sum(0)
    d = points - m
    cov = (d * w[:, None]).T @ d
    _, vec = np.linalg.eigh(cov)
    n = vec[:, 0]
    return n, float(n @ m)


def plane_from_faces(n, c, a):
    """Area-weighted mean of the member normals rather than a PCA fit.

    PCA on a long thin patch — a window reveal, a parapet cap — picks an
    arbitrary tilt out of the null space and drops the polygon somewhere off
    the building. Averaging normals that are already within a few degrees of
    each other has no such degeneracy."""
    w = a / max(a.sum(), 1e-9)
    nn = (n * w[:, None]).sum(0)
    ln = np.linalg.norm(nn)
    if ln < 1e-9:
        nn, _ = fit_plane(c, a)
        return nn, float(nn @ ((c * w[:, None]).sum(0)))
    nn /= ln
    return nn, float(nn @ ((c * w[:, None]).sum(0)))


def snap_plane(n, points, weights, deg):
    """Force a nearly axis-aligned normal exactly onto that axis, and take the
    offset as the weighted median so one stray vertex cannot tilt the wall."""
    best, axis, sign = -1.0, 0, 1.0
    for i in range(3):
        s = float(n @ AXES[i])
        if abs(s) > best:
            best, axis, sign = abs(s), i, float(np.sign(s))
    if best >= math.cos(math.radians(deg)):
        nn = AXES[axis] * sign
        dd = float(np.median(points @ nn))
        return nn, dd, True
    w = weights / max(weights.sum(), 1e-9)
    return n, float(n @ ((points * w[:, None]).sum(0))), False


def grow(n, c, a, nb, deg, off):
    """Area-seeded BFS. Seeds are taken largest first so big walls claim their
    own faces before small trim patches can split them."""
    cos_th = math.cos(math.radians(deg))
    label = np.full(len(n), -1, dtype=np.int64)
    info = []
    for seed in np.argsort(-a):
        if label[seed] >= 0:
            continue
        cid = len(info)
        n0, c0 = n[seed].copy(), c[seed].copy()
        label[seed] = cid
        stack = [seed]
        members = [seed]
        while stack:
            cur = stack.pop()
            for k in nb[cur]:
                if label[k] >= 0:
                    continue
                # signed on purpose: source winding is consistent, so an
                # opposite-facing neighbour is the far side of a thin panel,
                # not a continuation of this plane
                if float(n[k] @ n0) < cos_th:
                    continue
                # perpendicular distance from the seed plane. Comparing
                # n.c against a world origin blows up on a wall 40 m out —
                # one degree of normal error becomes most of a metre.
                if abs(float(n0 @ (c[k] - c0))) > off:
                    continue
                label[k] = cid
                stack.append(k)
                members.append(k)
            if len(members) % 240 == 0:      # refit so long walls do not stop
                n0, _ = fit_plane(c[members], a[members])
                c0 = (c[members] * a[members][:, None]).sum(0) / a[members].sum()
        info.append((n0.copy(), float(n0 @ c0)))
    return label, info


def merge_coplanar(label, normals, offsets, c, a, nb, off, deg):
    """Union patches that ended up on the same plane after snapping. Two walls
    that differ by two degrees in the source become one wall here.

    Returns a patch->patch remap; callers apply it to the per-face labels."""
    cos_th = math.cos(math.radians(deg))
    parent = list(range(len(normals)))

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(x, y):
        rx, ry = find(x), find(y)
        if rx != ry:
            parent[ry] = rx

    # only patches that share at least one edge can be fused
    edge_nbr = {}
    for i, lst in enumerate(nb):
        for j in lst:
            pi, pj = label[i], label[j]
            if pi != pj:
                edge_nbr.setdefault((min(pi, pj), max(pi, pj)), True)
    for (pi, pj) in edge_nbr:
        ni, nj = normals[pi], normals[pj]
        if float(ni @ nj) < cos_th:
            continue
        if abs(offsets[pi] - offsets[pj]) > off:
            continue
        union(pi, pj)
    remap = {}
    for i in range(len(normals)):
        r = find(i)
        remap[i] = remap.setdefault(r, len(remap))
    return np.array([remap[find(i)] for i in range(len(normals))], dtype=np.int64)


def absorb_small(label, a, nb, min_patch, extra=None, rounds=80):
    """Fold undersized patches into a neighbour instead of deleting them.

    Deleting was the obvious move and it was wrong: every dropped patch left a
    hole, and a building with a hundred holes reads as a black mess. Folding
    keeps the surface closed and is exactly the "melt the detail away" step —
    the fragments stop existing as separate faces.

    A patch may only fold into a *strictly larger* neighbour. That single rule
    guarantees every pass makes progress, so a field of adjacent crumbs
    eventually drains into the walls around it instead of deadlocking."""
    from collections import defaultdict, Counter

    share = defaultdict(Counter)
    for i, lst in enumerate(nb):
        li = int(label[i])
        for j in lst:
            lj = int(label[j])
            if lj != li:
                share[li][lj] += 1

    n_patch = int(label.max()) + 1      # ids never exceed the initial range
    for _ in range(rounds):
        areas = np.bincount(label, weights=a, minlength=n_patch)
        small = np.flatnonzero(areas < min_patch)
        if extra is not None and len(extra):
            small = np.union1d(small, np.asarray(extra, dtype=np.int64))
        if not len(small):
            break
        merged = 0
        for sp in small[np.argsort(areas[small])]:
            sp = int(sp)
            if areas[sp] <= 0.0:          # already drained, nothing left to do
                continue
            if areas[sp] >= min_patch:
                continue
            best, score = None, -1.0
            for host, w in share.get(sp, {}).items():
                if host == sp:
                    continue
                # any neighbour will do: folding always removes one patch from
                # the set, so the pass cannot loop. Preferring the biggest
                # neighbour just keeps the merged outlines tidy.
                if host >= n_patch:
                    continue
                s = w * areas[host]
                if s > score:
                    best, score = host, s
            if best is None:
                continue
            label[label == sp] = best
            areas[best] += areas[sp]
            areas[sp] = 0.0
            for h, w in share.get(sp, {}).items():
                if h != best:
                    share[best][h] += w
            merged += 1
        if not merged:
            break
    return label


def thin_patches(label, v, f, a, max_area, min_ratio):
    """Long narrow strips — mouldings, ledges, cable trays — pass an area test
    but read as hair once projected. Score area against the bounding-box
    diagonal: a panel is around 0.3, a 4 m by 8 cm strip is 0.02."""
    n_patch = int(label.max()) + 1
    areas = np.bincount(label, weights=a, minlength=n_patch)
    fmin = v[f].min(axis=1)
    fmax = v[f].max(axis=1)
    order = np.argsort(label, kind='stable')
    ls = label[order]
    cuts = np.flatnonzero(np.r_[True, ls[1:] != ls[:-1]])
    gmin = np.minimum.reduceat(fmin[order], cuts, axis=0)
    gmax = np.maximum.reduceat(fmax[order], cuts, axis=0)
    span = np.linalg.norm(gmax - gmin, axis=1)
    gid = ls[cuts]
    ratio = areas[gid] / np.maximum(span ** 2, 1e-9)
    hit = (ratio < min_ratio) & (areas[gid] < max_area) & (areas[gid] > 0)
    return gid[hit].tolist()


# ------------------------------------------------------------------ 2D
def basis(n):
    """In-plane (u, v) axes.

    An axis-aligned normal uses the other two world axes, not an arbitrary
    cross product. That way the contour lives in the building's own frame and
    the rectilinear snap below actually produces right angles instead of a
    staircase rotated by whatever the cross product happened to give."""
    for i in range(3):
        if abs(abs(float(n[i])) - 1.0) < 1e-6:
            j, k = (i + 1) % 3, (i + 2) % 3
            return AXES[j].copy(), AXES[k].copy()
    ref = np.array([0.0, 0.0, 1.0]) if abs(n[2]) < 0.9 else np.array([1.0, 0.0, 0.0])
    t1 = np.cross(ref, n)
    t1 /= max(np.linalg.norm(t1), 1e-9)
    t2 = np.cross(n, t1)
    return t1, t2


def boundary_loops(faces, f, v, n):
    """Ordered loops of the patch outline. Directed boundary edges keep the
    surface winding, so every loop comes out consistently oriented."""
    sub = f[faces]
    e = np.concatenate([sub[:, [0, 1]], sub[:, [1, 2]], sub[:, [2, 0]]], axis=0)
    key = np.sort(e, axis=1)
    kid = key[:, 0] * np.int64(1 << 32) + key[:, 1]
    uniq, inv, cnt = np.unique(kid, return_inverse=True, return_counts=True)
    once = cnt[inv] == 1
    edges = e[once]
    if not len(edges):
        return []
    nxt = {}
    for s, t in edges:
        nxt[int(s)] = int(t)
    used = set()
    loops = []
    for start in list(nxt.keys()):
        if start in used:
            continue
        loop = []
        cur = start
        for _ in range(len(edges) + 2):
            if cur in used or cur is None:
                break
            used.add(cur)
            loop.append(cur)
            cur = nxt.get(cur)
        if len(loop) >= 3:
            loops.append(loop)
    return loops


def rdp(pts, eps):
    """Douglas-Peucker on an open polyline (indices into pts)."""
    if len(pts) < 3:
        return list(range(len(pts)))
    keep = {0, len(pts) - 1}
    stack = [(0, len(pts) - 1)]
    while stack:
        i, j = stack.pop()
        if j - i < 2:
            continue
        a, b = pts[i], pts[j]
        ab = b - a
        L = float(np.linalg.norm(ab))
        seg = pts[i + 1:j] - a
        if L < 1e-9:
            dist = np.linalg.norm(seg, axis=1)
        else:
            ab = ab / L
            dist = np.abs(ab[0] * seg[:, 1] - ab[1] * seg[:, 0])
        k = int(np.argmax(dist))
        if dist[k] > eps:
            m = i + 1 + k
            keep.add(m)
            stack.append((i, m))
            stack.append((m, j))
    return sorted(keep)


def simplify_loop(pts, eps):
    """Closed-loop RDP: split at the two mutually farthest points."""
    n = len(pts)
    if n < 5:
        return list(range(n))
    d2 = ((pts[:, None, :] - pts[None, :, :]) ** 2).sum(-1)
    i = int(np.argmax(d2.max(axis=1)))
    j = int(np.argmax(d2[i]))
    order = list(range(min(i, j), max(i, j) + 1))
    other = order[-1:] + list(range(max(i, j) + 1, n)) + list(range(0, min(i, j) + 1))
    k1 = rdp(pts[order], eps)
    k2 = rdp(pts[other], eps)
    out = [order[x] for x in k1[:-1]] + [other[x] for x in k2[:-1]]
    return sorted(set(out))


def signed_area(p):
    x, y = p[:, 0], p[:, 1]
    return 0.5 * float(np.dot(x, np.roll(y, -1)) - np.dot(y, np.roll(x, -1)))


def square_up(p, deg, min_edge):
    """Push edges onto the in-plane axes and rebuild the corners from the
    intersection. This is what turns a jagged 40-gon into four clean sides."""
    n = len(p)
    if n < 4:
        return p
    tol = math.tan(math.radians(deg))
    dirs = []
    for i in range(n):
        e = p[(i + 1) % n] - p[i]
        if abs(e[1]) <= abs(e[0]) * tol:
            dirs.append(('h', p[i][1], p[(i + 1) % n][1]))
        elif abs(e[0]) <= abs(e[1]) * tol:
            dirs.append(('v', p[i][0], p[(i + 1) % n][0]))
        else:
            dirs.append((None, None, None))
    out = p.copy()
    for i in range(n):
        prev, cur = dirs[i - 1], dirs[i]
        if prev[0] == 'h' and cur[0] == 'v':
            out[i] = [cur[1], prev[1]]
        elif prev[0] == 'v' and cur[0] == 'h':
            out[i] = [prev[1], cur[1]]
        elif cur[0] == 'h':
            out[i][1] = cur[1]
        elif cur[0] == 'v':
            out[i][0] = cur[1]
    # drop edges that collapsed
    keep = [i for i in range(n) if np.linalg.norm(out[(i + 1) % n] - out[i]) > min_edge]
    if len(keep) < 3:
        return p
    return out[keep]


def self_intersects(p):
    n = len(p)
    if n < 4:
        return False
    for i in range(n):
        a, b = p[i], p[(i + 1) % n]
        for j in range(i + 2, n):
            if i == 0 and j == n - 1:
                continue
            c, d = p[j], p[(j + 1) % n]
            if seg_cross(a, b, c, d):
                return True
    return False


def seg_cross(a, b, c, d):
    def o(p, q, r):
        val = (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
        return 0 if abs(val) < 1e-12 else (1 if val > 0 else -1)
    o1, o2, o3, o4 = o(a, b, c), o(a, b, d), o(c, d, a), o(c, d, b)
    return o1 != o2 and o3 != o4


def offset_poly(p, d):
    """Miter offset outward; clamps sharp miters so a spike cannot explode."""
    n = len(p)
    if d == 0 or n < 3:
        return p
    sign = 1.0 if signed_area(p) > 0 else -1.0
    out = p.copy()
    for i in range(n):
        p0, p1, p2 = p[i - 1], p[i], p[(i + 1) % n]
        e0 = p1 - p0
        e1 = p2 - p1
        l0, l1 = np.linalg.norm(e0), np.linalg.norm(e1)
        if l0 < 1e-9 or l1 < 1e-9:
            continue
        n0 = np.array([-e0[1], e0[0]]) / l0 * sign
        n1 = np.array([-e1[1], e1[0]]) / l1 * sign
        m = n0 + n1
        ml = np.linalg.norm(m)
        if ml < 1e-6:
            out[i] = p1 + n0 * d
            continue
        m /= ml
        scale = min(d / max(float(np.dot(m, n0)), 0.35), d * 3.0)
        out[i] = p1 + m * scale
    return out


def point_in_tri(p, a, b, c):
    v0, v1, v2 = c - a, b - a, p - a
    d00, d01, d11 = v0 @ v0, v0 @ v1, v1 @ v1
    d20, d21 = v2 @ v0, v2 @ v1
    den = d00 * d11 - d01 * d01
    if abs(den) < 1e-14:
        return False
    u = (d11 * d20 - d01 * d21) / den
    v = (d00 * d21 - d01 * d20) / den
    return u > -1e-9 and v > -1e-9 and u + v < 1 + 1e-9


def earclip(p):
    """Triangulate a simple polygon (CCW). Returns index triples."""
    n = len(p)
    if n < 3:
        return []
    idx = list(range(n))
    if signed_area(p) < 0:
        idx.reverse()
    out = []
    guard = 0
    while len(idx) > 3 and guard < 4 * n + 16:
        guard += 1
        clipped = False
        m = len(idx)
        for i in range(m):
            a, b, c = idx[i - 1], idx[i], idx[(i + 1) % m]
            pa, pb, pc = p[a], p[b], p[c]
            if (pb[0] - pa[0]) * (pc[1] - pa[1]) - (pb[1] - pa[1]) * (pc[0] - pa[0]) <= 1e-12:
                continue
            inside = False
            for j in idx:
                if j in (a, b, c):
                    continue
                if point_in_tri(p[j], pa, pb, pc):
                    inside = True
                    break
            if inside:
                continue
            out.append((a, b, c))
            idx.pop(i)
            clipped = True
            break
        if not clipped:
            break
    while len(idx) > 3:
        out.append((idx[0], idx[1], idx[2]))
        idx.pop(1)
    if len(idx) == 3:
        out.append((idx[0], idx[1], idx[2]))
    return out


def point_in_poly(pt, loop):
    n = len(loop)
    inside = False
    for i in range(n):
        p, q = loop[i], loop[(i + 1) % n]
        if (p[1] > pt[1]) != (q[1] > pt[1]):
            x = p[0] + (pt[1] - p[1]) * (q[0] - p[0]) / (q[1] - p[1])
            if pt[0] < x:
                inside = not inside
    return inside


def seg_hits_loop(a, b, loop):
    n = len(loop)
    for i in range(n):
        p, q = loop[i], loop[(i + 1) % n]
        if (np.allclose(p, a, atol=1e-9) or np.allclose(p, b, atol=1e-9) or
                np.allclose(q, a, atol=1e-9) or np.allclose(q, b, atol=1e-9)):
            continue
        if seg_cross(a, b, p, q):
            return True
    return False


def bridge_hole(poly, hole):
    """Splice a hole into the outer loop with a zero-width bridge so ordinary
    ear clipping can chew through it. A wall with window openings has to keep
    those openings — filling them hides the recessed geometry behind."""
    j = int(np.argmax(hole[:, 0]))
    h = hole[j]
    order = np.argsort(((poly - h) ** 2).sum(1))
    pick = None
    for i in order[:28]:
        o = poly[i]
        mid = (h + o) * 0.5
        if not point_in_poly(mid, poly):
            continue
        if seg_hits_loop(h, o, poly) or seg_hits_loop(h, o, hole):
            continue
        pick = int(i)
        break
    if pick is None:
        return poly                      # no clean bridge, fill the hole
    loop = hole[j:]
    loop = np.vstack([loop, hole[:j + 1]])
    return np.vstack([poly[:pick + 1], loop, poly[pick:]])


def triangulate(outer, holes):
    """Returns (vertex loop, triangle index triples). Holes are spliced in, so
    the vertex loop is *not* the outer contour any more."""
    poly = outer
    for hole in sorted(holes, key=lambda h: -abs(signed_area(h))):
        poly = bridge_hole(poly, hole)
    return poly, earclip(poly)


def passthrough(v, f, mat_col, name=''):
    """Already-low-poly asset: keep every triangle, just flat shade it.

    A 650-triangle guard tower is low-poly to begin with. Running the
    abstraction on it melts the lattice into blobs, so the right move is to
    leave the topology alone and only restyle the surface."""
    a3, b3, c3 = v[f[:, 0]], v[f[:, 1]], v[f[:, 2]]
    n = np.cross(c3 - a3, b3 - a3)
    ln = np.linalg.norm(n, axis=1)
    ln[ln == 0] = 1.0
    n = n / ln[:, None]
    n[n[:, 2] < 0] *= -1.0            # outward-ish, these props are solid
    V = np.stack([a3, b3, c3], axis=1).reshape(-1, 3)
    N = np.repeat(n, 3, axis=0)
    # Style it the same way the abstracted meshes are styled, otherwise a
    # low-poly shell that skips abstraction keeps its source-material cream and
    # stands out as a pale slab next to its neighbours.
    lower = name.lower()
    if any(w in lower for w in ROCK_WORDS):
        C = np.tile(ROLE['rock'], (len(f), 1))
        C[n[:, 2] < -0.55] = ROLE['soil']
    else:
        ground = any(w in lower for w in GROUND_WORDS)
        C = np.tile(ROLE['ground'] if ground else ROLE['wall'], (len(f), 1))
        C[n[:, 2] > 0.5] = ROLE['ground'] if ground else ROLE['roof']
        C[n[:, 2] < -0.5] = ROLE['soil'] if ground else ROLE['soffit']
    C = np.repeat(C, 3, axis=0)
    I = np.arange(len(V), dtype=np.int64).reshape(-1, 3)
    return V, N, C, I


# ------------------------------------------------------------------ hull
# Rocks, cliffs and other natural volumes have no planes to grow: their surface
# is noise, so the plane pipeline either keeps thousands of specks or melts the
# shape. What they do have is a silhouette, and that is what a convex hull
# captures — the same trick UE uses for auto convex collision. Build the hull of
# the key points, then merge its coplanar triangles into a handful of big faces.
HULL_WORDS = ('rock', 'cliff', 'nature', 'terrain', 'boulder')


def components(f, nv):
    """Connected face groups, so a 60 m cliff ribbon hulls per segment instead
    of collapsing into one convex slab."""
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    e = np.vstack([f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]])
    g = coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(nv, nv))
    return connected_components(g, directed=False)[1]


def _planar_groups(v, hf, tol=0.02, deg=8.0):
    """Group hull triangles that lie on the same plane."""
    n, a, c = face_frame(v, hf)
    nb = adjacency(hf, len(v))
    label, _ = grow(n, c, a, nb, deg, tol)
    count = int(label.max()) + 1
    planes, offsets = [], []
    for pid in range(count):
        m = label == pid
        if not m.any():
            planes.append(np.array([0.0, 0.0, 1.0]))
            offsets.append(0.0)
            continue
        pn, pd = plane_from_faces(n[m], c[m], a[m])
        planes.append(pn)
        offsets.append(pd)
    return label, np.stack(planes), np.array(offsets)


def hull_lowpoly(v, f, name, verbose=True):
    """Key points -> convex hull -> coplanar merge -> flat-shaded faces."""
    from scipy.spatial import ConvexHull
    vlab = components(f, len(v))          # vertex -> component id
    flab = vlab[f[:, 0]]
    # Coplanarity tolerance for merging hull facets into one face. A fixed
    # 2 cm is right for a boulder and far too tight for a 46 m cliff cluster,
    # where it leaves the hull looking faceted for no reason.
    diag = float(np.linalg.norm(v.max(0) - v.min(0)))
    plane_tol = max(0.02, 0.005 * diag)
    V, N, C, I = [], [], [], []
    vert_base = 0
    made = 0
    for cid in np.unique(flab):
        sel = f[flab == cid]
        keep = np.unique(sel)
        pts = v[keep]
        if len(pts) < 4:
            continue
        try:
            hull = ConvexHull(pts)
        except Exception:                      # degenerate / coplanar points
            continue
        hf = hull.simplices.astype(np.int64)
        label, planes, offsets = _planar_groups(pts, hf, tol=plane_tol)
        for pid in range(len(planes)):
            m = np.flatnonzero(label == pid)
            if not len(m):
                continue
            normal = planes[pid]
            t1, t2 = basis(normal)
            pd = offsets[pid]
            loops = boundary_loops(m, hf, pts, normal)
            for lp in loops:
                p3 = pts[lp]
                p2 = np.stack([(p3 - normal * pd) @ t1, (p3 - normal * pd) @ t2], axis=1)
                if abs(signed_area(p2)) < 0.05:
                    continue
                # A fixed 12 cm tolerance keeps every pebble on the rim of a
                # 46 m cliff, and the silhouette comes out serrated like torn
                # cloth. Scale it with the face's own size instead.
                ext = float(np.linalg.norm(p2.max(0) - p2.min(0)))
                idx = simplify_loop(p2, max(0.12, 0.022 * ext))
                if len(idx) < 3:
                    continue
                poly, tris = triangulate(p2[idx], [])
                if not tris:
                    continue
                base3 = pd * normal
                world = np.stack([base3[0] + poly[:, 0] * t1[0] + poly[:, 1] * t2[0],
                                  base3[1] + poly[:, 0] * t1[1] + poly[:, 1] * t2[1],
                                  base3[2] + poly[:, 0] * t1[2] + poly[:, 1] * t2[2]], axis=1)
                nv = len(world)
                V.append(world)
                N.append(np.tile(normal, (nv, 1)))
                col = role_colour(normal, 1.0, 1.0, False, None, name)
                C.append(np.tile(col, (nv, 1)))
                for (i0, i1, i2) in tris:
                    I.append((vert_base + i0, vert_base + i1, vert_base + i2))
                vert_base += nv
                made += 1
    if not I:
        raise RuntimeError('hull produced nothing')
    V = np.concatenate(V)
    N = np.concatenate(N)
    C = np.concatenate(C)
    I = np.array(I, dtype=np.int64)

    tri_n = N[I[:, 0]]
    horiz = np.abs(tri_n[:, 2]) > 0.55
    if horiz.any():
        N[I[horiz].ravel()] = np.array([0.0, 0.0, 1.0], dtype=np.float32)
    a3, b3, c3 = V[I[:, 2]], V[I[:, 1]], V[I[:, 0]]
    own = np.cross(c3 - a3, b3 - a3)
    ln = np.linalg.norm(own, axis=1)
    ln[ln == 0] = 1.0
    bad = ((own / ln[:, None]) * N[I[:, 0]]).sum(1) < 0
    if bad.any():
        I[bad] = I[bad][:, [0, 2, 1]]
    swap = [0, 2, 1]
    V, N = V[:, swap], N[:, swap]
    stats = {'srcTris': int(len(f)), 'tris': int(len(I)), 'patches': made,
             'verts': int(len(V)), 'hist': {}, 'dropped': {'hull': 1},
             'ratio': round(len(I) / max(len(f), 1), 4)}
    if verbose:
        print(f'  hull {len(f):6d} -> {len(I):4d} tris ({stats["ratio"]*100:.1f}%) faces {made}')
    return V, N, C, I, stats


# ------------------------------------------------------------------ driver
def abstract(mesh_dir, tune=None, verbose=True):
    cfg = dict(P)
    if tune:
        cfg.update(tune)
    pos, tri, meta = load(mesh_dir)
    names = [m['name']['PlainText'] if isinstance(m['name'], dict) else m['name']
             for m in meta['materials']]
    face_mat = np.full(len(tri), -1, dtype=np.int64)
    for sec in meta['sections']:
        face_mat[sec['first']:sec['first'] + sec['count']] = int(sec['material'])
    mat_col = np.stack([colour_for(names[i]) if 0 <= i < len(names) else hexrgb(FALLBACK)
                        for i in face_mat])

    v, f, fidx = weld(pos, tri, cfg['weld'])
    mat_col = mat_col[fidx]
    face_mat = face_mat[fidx]
    n, a, c = face_frame(v, f)
    if orient_outward(v, f, n, a):
        f = f[:, [0, 2, 1]].copy()
        n = -n
        c = c
    keep = a > cfg['min_face']
    if not keep.all():
        f, n, a, c = f[keep], n[keep], a[keep], c[keep]
        mat_col, face_mat = mat_col[keep], face_mat[keep]
    # Thresholds are fractions of the model, not absolute areas. A fixed
    # 0.25 m^2 is right for a 40 m office block and swallows a 4 m guard tower
    # whole — the tower collapsed into two blobs before this was relative.
    total_area = float(a.sum())
    if cfg.get('min_patch') is None:
        cfg['min_patch'] = min(max(2.5e-4 * total_area, 0.012), 0.45)
    if cfg.get('thin_area') is None:
        cfg['thin_area'] = min(max(9.0e-4 * total_area, 0.40), 9.0)
    # Past about 80 m across you are no longer looking at a facade, you are
    # looking at an industrial mass or a landform: the dam body is 107 m long
    # and at facade tolerances its curved face came apart into a fan of
    # slivers. Widening the tolerances with size is what keeps those objects
    # reading as a few clean planes instead of crumpled paper.
    diag0 = float(np.linalg.norm(v.max(0) - v.min(0)))
    if diag0 > 80.0 and not cfg.get('no_scale'):
        k = min(diag0 / 80.0, 2.6)
        cfg['grow_off'] = cfg.get('grow_off', 0.055) * k
        cfg['grow_deg'] = cfg.get('grow_deg', 12.0) * (1.0 + (k - 1.0) * 0.55)
        cfg['rdp'] = cfg.get('rdp', 0.055) * k
    src_tris = len(f)
    # A single merged slot means the per-face material ids carry no information.
    # Trust them only when the mesh really splits into several materials.
    use_mat = len([i for i in np.unique(face_mat) if i >= 0]) >= 2

    asset = meta.get('name', '') or ''
    low = asset.lower()
    if cfg.get('hull') is not False and src_tris >= 300 and any(w in low for w in HULL_WORDS):
        try:
            V, N, C, I, stats = hull_lowpoly(v, f, asset, verbose)
            return V, N, C, I, stats, meta
        except Exception:
            pass                    # degenerate cloud: fall back to the plane pass

    if src_tris < cfg['passthrough']:
        V, N, C, I = passthrough(v, f, mat_col, asset)
        swap = [0, 2, 1]
        V, N = V[:, swap], N[:, swap]
        stats = {'srcTris': int(src_tris), 'tris': int(len(I)), 'patches': int(src_tris),
                 'verts': int(len(V)), 'hist': {}, 'dropped': {'passthrough': 1},
                 'ratio': 1.0}
        if verbose:
            print(f'  passthrough {src_tris} tris (already low-poly)')
        return V, N, C, I, stats, meta

    nb = adjacency(f, len(v))
    label, planes = grow(n, c, a, nb, cfg['grow_deg'], cfg['grow_off'])

    # refit + snap every patch
    count = int(label.max()) + 1
    normals, offsets = [], []
    for pid in range(count):
        m = label == pid
        if not m.any():
            normals.append(np.array([0.0, 0.0, 1.0]))
            offsets.append(0.0)
            continue
        pn, pd = plane_from_faces(n[m], c[m], a[m])
        allv = np.unique(f[m])
        pn, pd, _ = snap_plane(pn, v[allv], np.ones(len(allv)), cfg['snap_deg'])
        normals.append(pn)
        offsets.append(pd)
    normals = np.stack(normals)
    offsets = np.array(offsets, dtype=np.float64)

    label = merge_coplanar(label, normals, offsets, c, a, nb,
                           cfg['merge_off'], cfg['merge_deg'])[label]
    thin = thin_patches(label, v, f, a, cfg['thin_area'], cfg['thin_ratio'])
    label = absorb_small(label, a, nb, cfg['min_patch'], extra=thin)

    # rebuild planes after the merge
    count = int(label.max()) + 1
    normals, offsets = [], []
    for pid in range(count):
        m = label == pid
        if not m.any():
            normals.append(np.array([0.0, 0.0, 1.0]))
            offsets.append(0.0)
            continue
        pn, pd = plane_from_faces(n[m], c[m], a[m])
        allv = np.unique(f[m])
        pn, pd, snapped = snap_plane(pn, v[allv], np.ones(len(allv)), cfg['snap_deg'])
        normals.append(pn)
        offsets.append(pd)
    normals = np.stack(normals)
    offsets = np.array(offsets, dtype=np.float64)

    V, N, C, I = [], [], [], []
    vert_base = 0
    patches_out = []
    hist = {1: 0, 2: 0, 3: 0, 4: 0, 5: 0}
    dropped = {}
    for pid in range(count):
        m = np.flatnonzero(label == pid)
        if not len(m):
            continue                         # drained into a neighbour
        area = float(a[m].sum())
        if area < cfg['min_patch']:
            dropped['small'] = dropped.get('small', 0) + 1
            continue

        pn, pd = normals[pid], offsets[pid]
        # interior skin of a double-walled shell: normal points at the outer
        # skin a few centimetres away. Never visible from outside, and it wins
        # the depth test against the roof, which is what turned roofs black.
        probe = c[m][int(np.argmax(a[m]))]
        if ray_nearest(probe + pn * 0.03, pn, v, f, cfg['skin_gap']) < float('inf'):
            dropped['innerskin'] = dropped.get('innerskin', 0) + 1
            continue

        # Near-horizontal faces get their sign from geometry, not from the
        # source winding: if a ray straight up escapes, this is a top surface.
        # Roof panels in these shells are authored either way round, and a
        # down-facing roof renders black no matter what colour it carries.
        if abs(pn[2]) > 0.40:
            up = np.array([0.0, 0.0, 1.0])
            if ray_nearest(probe + up * 0.05, up, v, f, 80.0) == float('inf'):
                pn = up
            elif ray_nearest(probe - up * 0.05, -up, v, f, 80.0) == float('inf'):
                pn = -up
            pd = float(pn @ probe)
        t1, t2 = basis(pn)
        # collect the patch outline
        loops = boundary_loops(m, f, v, pn)
        if not loops:
            dropped['noloop'] = dropped.get('noloop', 0) + 1
            continue
        rings = []
        for lp in loops:
            pts3 = v[lp]
            p2 = np.stack([(pts3 - pn * pd) @ t1, (pts3 - pn * pd) @ t2], axis=1)
            # a big wall can afford a coarse outline; a small panel cannot
            eps = min(max(cfg['rdp'] * math.sqrt(max(area, 1e-6)), cfg['rdp_min']),
                      cfg['rdp_max'])
            idx = simplify_loop(p2, eps)
            if len(idx) < 3:
                continue
            p2 = p2[idx]
            ar = abs(signed_area(p2))
            sq = square_up(p2, cfg['square_deg'], cfg['min_edge'])
            # squaring can fold a loop or blow its area up; a jagged outline
            # that sits on the wall beats a clean outline floating in mid-air
            if self_intersects(sq):
                sq = p2
            elif not (ar * 0.55 < abs(signed_area(sq)) < ar * 1.45):
                sq = p2
            rings.append((sq, ar))
        if not rings:
            dropped['degenerate'] = dropped.get('degenerate', 0) + 1
            continue
        rings.sort(key=lambda t: -t[1])
        outer, outer_area = rings[0]
        holes = [r[0][::-1] for r in rings[1:] if r[1] > 0.012]

        # close the silhouette: RDP cuts corners inward, so grow it back a touch
        bumped = offset_poly(outer, cfg['rdp'] * 0.18)
        if (not self_intersects(bumped) and
                outer_area * 0.8 < abs(signed_area(bumped)) < outer_area * 1.4):
            outer = bumped
        poly, tris2 = triangulate(outer, holes)
        if not tris2:
            dropped['noear'] = dropped.get('noear', 0) + 1
            continue

        # per-patch colour: area-weighted vote over the source materials, but
        # only when the mesh actually carries more than one usable slot
        total = a[m]
        best, best_w = None, -1.0
        for mi in np.unique(face_mat[m]):
            if mi < 0:
                continue
            w = float(total[face_mat[m] == mi].sum())
            if w > best_w:
                best, best_w = int(mi), w
        matc = None if best is None else mat_col[np.flatnonzero(face_mat == best)[0]]
        pv = v[np.unique(f[m])]
        diag = float(np.linalg.norm(pv.max(0) - pv.min(0)))
        col = role_colour(pn, area, diag, use_mat, matc, meta['name'])

        # nudge each patch along its own normal so coplanar seams never fight
        lift = ((pid * 2654435761) % 1000) / 1000.0 * 0.006
        base3 = (pd + lift) * pn
        pts = np.stack([base3[0] + poly[:, 0] * t1[0] + poly[:, 1] * t2[0],
                        base3[1] + poly[:, 0] * t1[1] + poly[:, 1] * t2[1],
                        base3[2] + poly[:, 0] * t1[2] + poly[:, 1] * t2[2]], axis=1)
        nv = len(pts)
        V.append(pts)
        N.append(np.tile(pn, (nv, 1)))
        C.append(np.tile(col, (nv, 1)))
        for (i0, i1, i2) in tris2:
            I.append((vert_base + i0, vert_base + i1, vert_base + i2))
        vert_base += nv
        hist[min(nv, 5)] = hist.get(min(nv, 5), 0) + 1
        patches_out.append({'verts': int(nv), 'area': round(area, 2)})

    if not I:
        raise RuntimeError('nothing left after abstraction')
    V = np.concatenate(V)
    N = np.concatenate(N)
    C = np.concatenate(C)
    I = np.array(I, dtype=np.int64)

    # Settle normals and winding while still in the source frame. Swapping Y
    # and Z changes handedness, so a winding test done after the swap agrees
    # with the normals but renders inside-out.
    tri_n = N[I[:, 0]]
    horiz = np.abs(tri_n[:, 2]) > 0.55
    if horiz.any():
        N[I[horiz].ravel()] = np.array([0.0, 0.0, 1.0], dtype=np.float32)
    a3, b3, c3 = V[I[:, 2]], V[I[:, 1]], V[I[:, 0]]
    own = np.cross(c3 - a3, b3 - a3)
    ln = np.linalg.norm(own, axis=1)
    ln[ln == 0] = 1.0
    bad = ((own / ln[:, None]) * N[I[:, 0]]).sum(1) < 0
    if bad.any():
        I[bad] = I[bad][:, [0, 2, 1]]

    # UE (X, Y, Z-up) -> Babylon (X, Z-up, Y)
    swap = [0, 2, 1]
    V = V[:, swap]
    N = N[:, swap]

    stats = {
        'srcTris': int(src_tris), 'tris': int(len(I)),
        'patches': len(patches_out), 'verts': int(len(V)),
        'hist': hist, 'dropped': dropped,
        'ratio': round(len(I) / max(src_tris, 1), 4),
    }
    if verbose:
        print(f'  patches {stats["patches"]:4d}   '
              f'{src_tris:6d} -> {len(I):5d} tris  ({stats["ratio"]*100:.1f}%)   '
              f'verts {" / ".join(f"{k}:{v}" for k, v in sorted(hist.items()))}   '
              f'drop {dict(dropped)}')
    return V, N, C, I, stats, meta


MAGIC_V2 = b'ZL2\x00'


def write(name, V, N, C, I, out_dir):
    """Pack one mesh as a quantised blob.

    Layout (little endian), 36 byte header then four vertex streams:

        0   magic 'ZL2\\0'
        4   u32 vertex count
        8   u32 triangle count
        12  f32 bbox min xyz, max xyz
        36  u16 pos[3n]   bbox-normalised, 1/65535 of the span
            i8  nrm[3n]   * 127
            u8  col[3n]   rgb
            u16 idx[3t]   u32 when the mesh has more than 65535 vertices

    The flat-shaded pass has no texture coordinates and no smoothing groups,
    so a vertex needs position, normal and colour and nothing else. Storing
    them as floats cost 28 bytes per vertex against 12 here, and for the whole
    map that was the difference between a 90 MB page and a 40 MB one. The u16
    position error is span/65535 — 7 mm on a 500 m building, well under the
    6 mm normal offset the facets already tolerate.
    """
    os.makedirs(out_dir, exist_ok=True)
    V = np.asarray(V, dtype=np.float64).reshape(-1, 3)
    lo = V.min(0) if len(V) else np.zeros(3)
    hi = V.max(0) if len(V) else np.zeros(3)
    span = np.maximum(hi - lo, 1e-9)
    pos = np.rint((V - lo) / span * 65535.0).astype(np.uint16)
    nrm = np.rint(np.clip(np.asarray(N, dtype=np.float64), -1, 1) * 127.0).astype(np.int8)
    col = np.clip(np.rint(np.asarray(C, dtype=np.float64)), 0, 255).astype(np.uint8)
    wide = len(V) > 65535
    I = np.asarray(I)
    nt = I.size // 3
    idx = I.astype(np.uint32 if wide else np.uint16)

    path = os.path.join(out_dir, name + '.bin')
    with open(path, 'wb') as fh:
        fh.write(MAGIC_V2)
        fh.write(np.array([len(V), nt], dtype=np.uint32).tobytes())
        fh.write(np.array([lo[0], lo[1], lo[2], hi[0], hi[1], hi[2]], dtype=np.float32).tobytes())
        fh.write(pos.tobytes())
        fh.write(nrm.tobytes())
        fh.write(col.tobytes())
        fh.write(idx.tobytes())
    return {
        'file': name + '.bin',
        'verts': int(len(V)), 'tris': int(nt),
        'bytes': os.path.getsize(path),
    }


def read(path):
    """Read a mesh blob, v2 or the float32 layout it replaced."""
    raw = open(path, 'rb').read()
    if not raw.startswith(MAGIC_V2):
        nv, nt = np.frombuffer(raw, dtype=np.uint32, count=2)
        off = 8
        V = np.frombuffer(raw, dtype=np.float32, count=nv * 3, offset=off).reshape(-1, 3).copy()
        N = np.frombuffer(raw, dtype=np.float32, count=nv * 3, offset=off + nv * 12).reshape(-1, 3).copy()
        C4 = np.frombuffer(raw, dtype=np.uint8, count=nv * 4, offset=off + nv * 24).reshape(-1, 4)
        I = np.frombuffer(raw, dtype=np.uint32, count=nt * 3, offset=off + nv * 28).reshape(-1, 3).copy()
        return V, N, C4[:, :3].copy(), I
    nv, nt = np.frombuffer(raw, dtype=np.uint32, count=2, offset=4)
    bbox = np.frombuffer(raw, dtype=np.float32, count=6, offset=12)
    lo, vs = bbox[:3].astype(np.float64), (bbox[3:] - bbox[:3]).astype(np.float64)
    off = 36
    pos = np.frombuffer(raw, dtype=np.uint16, count=nv * 3, offset=off).reshape(-1, 3)
    V = lo + pos.astype(np.float64) / 65535.0 * vs
    N = np.frombuffer(raw, dtype=np.int8, count=nv * 3, offset=off + nv * 6).reshape(-1, 3)
    N = N.astype(np.float64) / 127.0
    C = np.frombuffer(raw, dtype=np.uint8, count=nv * 3, offset=off + nv * 9).reshape(-1, 3).copy()
    dt = np.uint32 if nv > 65535 else np.uint16
    I = np.frombuffer(raw, dtype=dt, count=nt * 3, offset=off + nv * 12).reshape(-1, 3).astype(np.uint32)
    return V, N, C, I


def run_one(name, raw_dir, out_root, tune=None, verbose=True):
    """Single asset, recentred on its own footprint — for eyeballing one model."""
    V, N, C, I, stats, meta = abstract(os.path.join(raw_dir, name), tune, verbose)
    out_dir = os.path.join(out_root, name)
    cx = (V[:, 0].min() + V[:, 0].max()) / 2
    cz = (V[:, 2].min() + V[:, 2].max()) / 2
    cy = V[:, 1].min()
    V = V - np.array([cx, cy, cz], dtype=np.float64)
    info = write(name, V, N, C, I, out_dir)
    scene = {
        'base': './',
        'anchor': [0, 0],
        'parts': [{
            'file': info['file'], 'tris': stats['tris'], 'verts': stats['verts'],
            'place': [0, 0, 0], 'yaw': 0.0,
            'size': [round(float(V[:, i].max() - V[:, i].min()), 2) for i in range(3)],
            'src_tris': stats['srcTris'],
        }],
        'stats': {'srcTris': stats['srcTris'], 'tris': stats['tris']},
    }
    json.dump(scene, open(os.path.join(out_dir, 'scene.json'), 'w'), indent=1)
    return stats


# Placement of the twelve office-block shells, straight from the map dump.
# Kept here so the abstractor can be re-run without the decimation pipeline.
SITE = 'SM_M_Government_Office_'
PLACEMENT = {
    'EastBuildingShell_01d': (3659.21, -7855.89, -167.96, 0.0),
    'EastBuildingShell_01e': (3659.21, -7855.89, -167.96, 0.0),
    'EastBuildingShell_01k': (3658.68, -7855.01, -149.95, 0.0),
    'EastBuildingShell_01l': (3659.10, -7855.17, -162.10, 0.0),
    'EastBuildingShell_01m': (3676.94, -7904.66, -167.96, 180.0),
    'EastBuildingShell_01n': (3697.17, -7842.96, -167.96, 0.0),
    'EastBuildingShell_01o': (3713.22, -7891.80, -167.96, 180.0),
    'WestBuildingShell_01m': (3584.30, -7889.96, -166.53, 0.0),
    'WestBuildingShell_02i': (3584.29, -7889.96, -166.53, 0.0),
    'WestBuildingShell_02j': (3650.71, -7865.79, -166.53, 0.0),
    'WestBuildingShell_02k': (3599.71, -7932.32, -166.53, 0.0),
    'WestBuildingShell_02l': (3584.29, -7889.96, -166.53, 0.0),
}
ANCHOR = (3659.21, -7855.89)


def run_group(raw_dir, out_root, tune=None, verbose=True):
    """All shells in one scene, each kept in its own local space and placed by
    the actor transform. This is the shape the rest of the map will take."""
    out_dir = os.path.join(out_root, 'group')
    os.makedirs(out_dir, exist_ok=True)
    base_y = min(v[2] for v in PLACEMENT.values())
    parts = []
    tot_src = tot_dst = 0
    for key, (wx, wy, wz, yaw) in PLACEMENT.items():
        name = SITE + key
        if not os.path.isdir(os.path.join(raw_dir, name)):
            print('missing', name)
            continue
        V, N, C, I, stats, meta = abstract(os.path.join(raw_dir, name), tune, verbose)
        info = write(name, V, N, C, I, out_dir)
        info.update(place=[round(float(wx - ANCHOR[0]), 3),
                           round(float(wz - base_y), 3),
                           round(float(wy - ANCHOR[1]), 3)],
                    yaw=yaw, src_tris=stats['srcTris'], patches=stats['patches'])
        parts.append(info)
        tot_src += stats['srcTris']
        tot_dst += stats['tris']
    scene = {'anchor': list(ANCHOR), 'parts': parts,
             'stats': {'srcTris': tot_src, 'tris': tot_dst}}
    json.dump(scene, open(os.path.join(out_dir, 'scene.json'), 'w'), indent=1)
    print(f'group: {tot_src} -> {tot_dst} tris ({tot_dst / max(tot_src, 1) * 100:.1f}%) '
          f'in {len(parts)} parts')


if __name__ == '__main__':
    argv = sys.argv[1:]
    if not argv:
        print(__doc__)
        raise SystemExit(0)
    raw = RAW
    out = OUT
    tune = {}
    rest = []
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == '--raw':
            raw = argv[i + 1]; i += 2
        elif a == '--out':
            out = argv[i + 1]; i += 2
        elif a == '--tune':
            tune.update(json.loads(argv[i + 1])); i += 2
        else:
            rest.append(a); i += 1
    if rest and rest[0] == 'group':
        run_group(raw, out, tune)
    else:
        for mesh in rest:
            run_one(mesh, raw, os.path.join(out, 'abs'), tune)
