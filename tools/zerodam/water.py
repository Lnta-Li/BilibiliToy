"""River and reservoir surface, taken straight from the level's generated water.

The map does not place the river as ordinary static meshes. It ships a second,
non-streamed level (`Maps/Dam_Iris_Long3`) whose `GenerateMesh/GenerateWater_HD`
packages hold one `MultiSubboundsStaticMeshComponent` per 487.5 m cell. Each of
those points at a mesh in `PCG/Dam_Iris_Long3/Water/Meshes_HD` — the water sheet
for that cell, authored 0..200 m below the component origin. The component is
`bVisible = False`, but its transform is the ground truth:

    water_z = component.loc.z / 100 + mesh_vertex.z            (metres)

Measured levels, and they are self consistent with the dam:

| body | level |
|---|---|
| reservoir behind the dam | **-125.5 m** |
| downstream gorge, north of the dam | **-206 .. -193 m** |

A 75 m head across the dam, and the downstream stretch climbs as it approaches
it. That is the whole hydrological model, no guessing.

Two things follow.

`Dam_Lake_Mesh_0` looks like the better source — one clean 1256 x 2060 m sheet at
-124.5 m — but it is only 182 triangles, so its "shoreline" is a blob that
swallows the office plateau a kilometre from any water. The per-cell sheets are
cut to the real channel; they just stop short of the borders they share.

And the water sits far below the plateau, while every anchor in the gorge stands
on its banks. `terrain.py` therefore carves the ground down toward the water
(see `carve_river`) and this module fills the resulting floor: one quad per wet
terrain cell at that cell's water level, with a vertical face wherever two
neighbouring cells differ by more than a few centimetres. Building the surface
from the same grid the valley was carved on is what makes the river continuous —
assembling it from the per-cell sheets leaves it in pieces.
"""
import json
import math
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)

import abstract                                        # noqa: E402  (shared writer)

OUT = os.path.join(ROOT, 'public/zerodam/data/map')
SRC = os.path.join(ROOT, 'dist/ue-lod/instances-water2.jsonl')
GEO = os.path.join(ROOT, 'dist/ue-lod/water-geo')
GRID = os.path.join(ROOT, 'dist/ue-lod/terrain-grid.json')

CELL = 10.0             # must match terrain.py
SHORE_SLACK = 2         # cells of shoreline slack in the footprint
SMOOTH = 3              # passes that blend the water level between cells

C_WATER = np.array([96, 146, 174], dtype=np.float32)


# --------------------------------------------------------------------------- #
# source
# --------------------------------------------------------------------------- #

def patches(rect=None):
    """Every visible water sheet, already in board coordinates, metres.

    The board uses x -> x, UE z -> y (up), UE y -> z, which is what
    `collect.py` does for placed meshes.

    `rect` clips the water to the reconstructed footprint. The reservoir runs
    2 km south of the last placed object and there is no ground data out there,
    so anything beyond the board would be a flat blue sheet hanging in space.
    """
    if not os.path.exists(SRC):
        return []
    rows = [json.loads(l) for l in open(SRC, encoding='utf-8-sig') if l.strip()]
    out = []
    for r in rows:
        name = r['mesh'].rsplit('.', 1)[0].rsplit('/', 1)[-1]
        # `_Collider` is the invisible river volume, `Dam_Lake` the loose blob
        if 'Collider' in name or 'Dam_Lake' in name:
            continue
        d = os.path.join(GEO, name)
        if not os.path.isdir(d):
            continue
        pos, idx, _ = abstract.load(d)                       # metres, UE axes
        ue = pos + np.asarray(r['loc'], dtype=np.float64) / 100.0
        V = np.stack([ue[:, 0], ue[:, 2], ue[:, 1]], axis=1)   # x, up, y
        F = idx.astype(np.int64)
        if rect is not None:
            clipped = _clip(V, F, rect)
            if clipped is None:
                continue
            V, F = clipped
        out.append((name, V, F))
    return out


def _clip(V, F, rect):
    x0, x1, z0, z1 = rect
    c = V[F].mean(axis=1)
    keep = (c[:, 0] >= x0) & (c[:, 0] <= x1) & (c[:, 2] >= z0) & (c[:, 2] <= z1)
    F = F[keep]
    if not len(F):
        return None
    u = np.unique(F)
    remap = np.full(len(V), -1, dtype=np.int64)
    remap[u] = np.arange(len(u))
    return V[u], remap[F]


def board_rect(scene, margin=70.0):
    """Bounding box of the placed objects, i.e. the reconstructed footprint.

    Layers that carry absolute vertex data sit at the origin, so an instance at
    exactly (0, 0) is skipped here.
    """
    xs = [i[1] for i in scene['instances'] if not (i[1] == 0 and i[2] == 0)]
    zs = [i[2] for i in scene['instances'] if not (i[1] == 0 and i[2] == 0)]
    return (min(xs) - margin, max(xs) + margin, min(zs) - margin, max(zs) + margin)


def footprint(pats=None, cell=CELL, rect=None):
    """Set of `(i, j)` cells of `cell` metres touched by water."""
    if pats is None:
        pats = patches(rect)
    cells = set()
    for _, V, _ in pats:
        ij = np.floor(V[:, [0, 2]] / cell).astype(np.int64)
        cells.update(map(tuple, ij))
    return cells


def dilated(cells, rings=SHORE_SLACK):
    for _ in range(rings):
        more = set()
        for i, j in cells:
            for di, dj in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                more.add((i + di, j + dj))
        cells = cells | more
    return cells


def level_grid(x0, z0, nx, nz, cell=CELL, rect=None):
    """Water level per terrain cell, and which cells hold water.

    Each cell takes the mean of the water triangles falling inside it, so the
    reservoir corner comes out at -125.5 and the downstream stretch at -200.
    """
    pats = patches(rect)
    acc = np.zeros((nx, nz))
    cnt = np.zeros((nx, nz), dtype=np.int32)
    for _, P, F in pats:
        for f in F:
            t = P[f]
            cx, cz = float(t[:, 0].mean()), float(t[:, 2].mean())
            i = int(math.floor((cx - x0) / cell))
            j = int(math.floor((cz - z0) / cell))
            if not (0 <= i < nx and 0 <= j < nz):
                continue
            acc[i, j] += float(t[:, 1].mean())
            cnt[i, j] += 1
    has = cnt > 0
    acc[has] /= cnt[has]
    return acc, has


# --------------------------------------------------------------------------- #
# surface
# --------------------------------------------------------------------------- #

def _blend_level(acc, wet, passes=SMOOTH):
    """Average each wet cell with its wet neighbours.

    Neighbouring sheets meet at slightly different heights (the reservoir is
    flat, the downstream stretch slopes), and an unsmoothed grid turns that
    into a staircase of vertical faces.
    """
    out = acc.copy()
    for _ in range(passes):
        s = out.copy()
        n = np.ones(out.shape)
        for di, dj in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            sh = np.zeros(out.shape)
            m = np.zeros(out.shape, dtype=bool)
            si = slice(max(0, di), out.shape[0] + min(0, di))
            sj = slice(max(0, dj), out.shape[1] + min(0, dj))
            ti = slice(max(0, -di), out.shape[0] + min(0, -di))
            tj = slice(max(0, -dj), out.shape[1] + min(0, -dj))
            sh[ti, tj] = out[si, sj]
            m[ti, tj] = wet[si, sj]
            s = s + np.where(m, sh, 0.0)
            n = n + m
        out = np.where(wet, s / n, out)
    return out


def surface(verbose=True):
    if not os.path.exists(GRID):
        raise SystemExit('water: run terrain.py first, it writes the grid spec')
    spec = json.load(open(GRID, encoding='utf-8'))
    x0, z0, cell = spec['x0'], spec['z0'], spec['cell']
    nx, nz = spec['nx'], spec['nz']

    scene = json.load(open(os.path.join(OUT, 'scene.json'), encoding='utf-8'))
    level, wet = level_grid(x0, z0, nx, nz, cell, board_rect(scene))
    if not wet.any():
        raise SystemExit('water: no water cells inside the board')
    level = _blend_level(level, wet)

    V, N, C, I = [], [], [], []
    up = np.array([0.0, 1.0, 0.0])

    def quad(a, b, c, d):
        base = len(V)
        V.extend([a, b, c, a, c, d])
        N.extend([up] * 6)
        C.extend([C_WATER] * 6)
        I.extend([(base, base + 1, base + 2), (base + 3, base + 4, base + 5)])

    ii, jj = np.nonzero(wet)
    for i, j in zip(ii, jj):
        y = level[i, j]
        xa, xb = x0 + i * cell, x0 + (i + 1) * cell
        za, zb = z0 + j * cell, z0 + (j + 1) * cell
        quad((xa, y, za), (xb, y, za), (xb, y, zb), (xa, y, zb))

    # steps between neighbouring cells, so the river surface is closed
    steps = 0
    for i, j in zip(ii, jj):
        for di, dj in ((1, 0), (0, 1)):
            k, l = i + di, j + dj
            if not (0 <= k < nx and 0 <= l < nz) or not wet[k, l]:
                continue
            ya, yb = level[i, j], level[k, l]
            if abs(ya - yb) < 0.05:
                continue
            if di:
                pa = (x0 + (i + 1) * cell, ya, z0 + j * cell)
                pb = (x0 + (i + 1) * cell, ya, z0 + (j + 1) * cell)
                pc = (x0 + (i + 1) * cell, yb, z0 + (j + 1) * cell)
                pd = (x0 + (i + 1) * cell, yb, z0 + j * cell)
                nrm = np.array([1.0, 0.0, 0.0])
            else:
                pa = (x0 + i * cell, ya, z0 + (j + 1) * cell)
                pb = (x0 + (i + 1) * cell, ya, z0 + (j + 1) * cell)
                pc = (x0 + (i + 1) * cell, yb, z0 + (j + 1) * cell)
                pd = (x0 + i * cell, yb, z0 + (j + 1) * cell)
                nrm = np.array([0.0, 0.0, 1.0])
            base = len(V)
            V.extend([pa, pb, pc, pa, pc, pd])
            N.extend([nrm] * 6)
            C.extend([C_WATER] * 6)
            I.extend([(base, base + 1, base + 2), (base + 3, base + 4, base + 5)])
            steps += 1

    if verbose:
        print('water: %d wet cells, %d step faces, level %.1f .. %.1f m'
              % (int(wet.sum()), steps, level[wet].min(), level[wet].max()))
    return (np.asarray(V, dtype=np.float64), np.asarray(N, dtype=np.float64),
            np.asarray(C, dtype=np.float64), np.asarray(I, dtype=np.int64))


# --------------------------------------------------------------------------- #
# scene update
# --------------------------------------------------------------------------- #

def strip(scene):
    """Drop any previously written water layer, keeping indices consistent."""
    keep_m, keep_i, remap = [], [], {}
    for k, m in enumerate(scene['meshes']):
        if m['file'] in ('water.bin', 'bank.bin'):
            continue
        remap[k] = len(keep_m)
        keep_m.append(m)
    for i in scene['instances']:
        k = remap.get(i[0])
        if k is None:
            continue
        i[0] = k
        keep_i.append(i)
    scene['meshes'], scene['instances'] = keep_m, keep_i


def main():
    scene = json.load(open(os.path.join(OUT, 'scene.json'), encoding='utf-8'))
    strip(scene)
    V, N, C, I = surface()
    info = abstract.write('water', V, N, C, I, os.path.join(OUT, 'm'))
    scene['meshes'].append({
        'file': 'water.bin', 'name': 'water', 'tris': info['tris'], 'src': 0,
        'lo': [round(float(x), 2) for x in V.min(0)],
        'hi': [round(float(x), 2) for x in V.max(0)],
    })
    scene['instances'].append([len(scene['meshes']) - 1, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0])
    scene['stats']['waterTris'] = info['tris']
    scene['stats']['trisUnique'] = sum(m['tris'] for m in scene['meshes'])
    scene['stats']['meshCount'] = len(scene['meshes'])
    json.dump(scene, open(os.path.join(OUT, 'scene.json'), 'w'), separators=(',', ':'))
    print('water: scene now %d meshes / %d instances / %d unique tris'
          % (len(scene['meshes']), len(scene['instances']), scene['stats']['trisUnique']))


if __name__ == '__main__':
    main()
