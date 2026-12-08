"""Ground for the board, reconstructed from what the level actually places.

The map's own heightfield lives in the CDLOD plugin as `CDLODAsset_Heightmap_*`
payloads compressed with a private codec (verified: not zlib, not LZ4, not
Oodle, ~8 bit/byte entropy), so the samples are not readable offline. What *is*
readable is 17k placed meshes, and every one of them was dropped onto the ground.

So the terrain is inferred: per grid cell take a low percentile of the instance
origins standing in it, bridge the gaps by diffusion, smooth once, and emit a
flat-shaded quad grid only where there is geometry to anchor it. That keeps the
silhouette — the dam shelf, the valley, the plateau edge — without pretending to
be survey accurate.
"""
import json
import math
import os
import sys
import warnings

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)

import abstract                                        # noqa: E402  (shared writer)

OUT = os.path.join(ROOT, 'public/zerodam/data/map')

CELL = 10.0             # metres per terrain cell
PCT = 20                # per-cell percentile of origin heights, i.e. the ground
BRIDGE = 10             # cells of dilation, so the road corridors merge into land
SMOOTH = 2

C_GRASS = np.array([126, 141, 110], dtype=np.float32)
C_ROCK = np.array([152, 152, 146], dtype=np.float32)
C_SILT = np.array([176, 166, 140], dtype=np.float32)

SCENE = None            # set by main(), read by carve_river()
REACH = 12              # cells of bank slope, i.e. 120 m down into the river

# Assets that *are* the ground: pavement, floors, roads, yard slabs. They are
# the only props that tell the truth about ground level, because their geometry
# starts at the surface instead of standing on it.
GROUND_ASSET = ('_ground_', '_floor_', 'road', 'asphalt', 'pavement',
                'sidewalk', 'kerb', 'curb', 'terrain', 'yard', 'plaza')


def samples(scene):
    """Ground samples as (x, z, y), from two classes of anchor.

    Origins are usable because the level author drops an actor on the ground —
    mesh vertices are a trap, a cliff hangs 200 m below its own origin and
    would punch holes through the field.

    But an origin is only the ground when the asset stands *on* it. A ground
    slab or floor plate is authored with its own geometry offset instead: the
    dam's yard slab spans -35..-30 m locally, so its origin sits 30 m above the
    surface it represents, and pooling it with ordinary props lifted the whole
    dam district by ~30 m and left the slab floating. So the two classes are
    kept apart and the surfaces win where they exist.

    Returns `(all_origins, ground_tops)`.
    """
    allv, gro = [], []
    for i in scene['instances']:
        m = scene['meshes'][i[0]]
        allv.append((i[1], i[2], i[3]))
        low = m['name'].lower()
        if any(w in low for w in GROUND_ASSET):
            gro.append((i[1], i[2], i[3] + float(m['hi'][1])))
    return (np.array(allv, dtype=np.float64),
            np.array(gro, dtype=np.float64) if gro else None)


def median3(grid):
    """3x3 median, ignoring the cells that have no sample of their own.

    A 10 m cell in the sparse half of the map holds one or two instance
    origins, so the raw percentile is really "whichever object landed here" --
    a roof, a barrel, a light pole. Pooling nine cells lifts the sample count
    and the median throws the outliers away, which is what turns the ground
    from confetti into a surface.
    """
    pad = np.pad(grid, 1, constant_values=np.nan)
    nx, nz = grid.shape
    stack = np.stack([pad[1 + dy:1 + dy + nx, 1 + dx:1 + dx + nz]
                      for dy in (-1, 0, 1) for dx in (-1, 0, 1)])
    with warnings.catch_warnings():
        warnings.simplefilter('ignore', RuntimeWarning)      # all-NaN windows
        out = np.nanmedian(stack, axis=0)
    return out


def fill_holes(mask):
    """Mark every background cell that cannot reach the border.

    Coverage only exists where the level placed something, so the middle of a
    courtyard or of an empty yard is a hole. Left alone those read as real
    gaps in the ground; they are enclosed, so flood-filling from the border
    separates genuine outside from interior void.
    """
    free = ~mask
    seen = np.zeros_like(free)
    seen[0, :] = free[0, :]
    seen[-1, :] = free[-1, :]
    seen[:, 0] = free[:, 0]
    seen[:, -1] = free[:, -1]
    for _ in range(max(mask.shape)):
        n = seen.copy()
        n[1:, :] |= seen[:-1, :]
        n[:-1, :] |= seen[1:, :]
        n[:, 1:] |= seen[:, :-1]
        n[:, :-1] |= seen[:, 1:]
        n &= free
        if n.sum() == seen.sum():
            break
        seen = n
    return mask | (free & ~seen)


def heights(a, cell=CELL):
    """Ground grid, with real ground surfaces taking precedence over origins."""
    a_all, a_gro = a if isinstance(a, tuple) else (a, None)
    grid, mask, x0, z0 = _grid(a_all, cell)
    if a_gro is not None and len(a_gro):
        g2, m2, _, _ = _grid(a_gro, cell, reducer='median',
                             spec=(x0, z0, grid.shape))
        # a pavement or floor plate is ground truth where it exists
        take = m2 & (np.abs(g2 - np.where(np.isfinite(grid), grid, g2)) < 60.0)
        merged = np.where(take, g2, grid)
        print('terrain: %d cells anchored on real ground surfaces' % int(take.sum()))
        grid = merged
        mask = mask | m2
    return _finish(grid, mask, x0, z0, cell)


def _grid(a, cell=CELL, reducer='pct', spec=None):
    if spec is None:
        x0, z0 = a[:, 0].min(), a[:, 1].min()
        nx = int(math.ceil((a[:, 0].max() - x0) / cell)) + 2
        nz = int(math.ceil((a[:, 1].max() - z0) / cell)) + 2
    else:                                # land on an existing grid
        x0, z0, (nx, nz) = spec
    ix = np.clip(((a[:, 0] - x0) / cell).astype(int), 0, nx - 1)
    iz = np.clip(((a[:, 1] - z0) / cell).astype(int), 0, nz - 1)

    key = ix * nz + iz
    order = np.argsort(key, kind='stable')
    key, h = key[order], a[order, 2]
    uniq, start = np.unique(key, return_index=True)
    ends = np.append(start[1:], len(key))

    grid = np.full(nx * nz, np.nan)
    for u, s, e in zip(uniq, start, ends):
        grid[u] = np.median(h[s:e]) if reducer == 'median' else np.percentile(h[s:e], PCT)
    grid = median3(grid.reshape(nx, nz))
    return grid, np.isfinite(grid), x0, z0


def _finish(grid, mask, x0, z0, cell=CELL):
    # dilate the coverage mask so the corridors of placed objects (roads,
    # fences, rocks) fuse into one landmass instead of a row of islands
    for _ in range(BRIDGE):
        m = mask.copy()
        m[1:, :] |= mask[:-1, :]
        m[:-1, :] |= mask[1:, :]
        m[:, 1:] |= mask[:, :-1]
        m[:, :-1] |= mask[:, 1:]
        mask = m

    grid = np.where(mask, grid, np.nan)
    for _ in range(300):
        if not np.isnan(grid).any():
            break
        pad = np.pad(grid, 1, constant_values=np.nan)
        nb = np.stack([pad[1:-1, :-2], pad[1:-1, 2:], pad[:-2, 1:-1], pad[2:, 1:-1]])
        cnt = np.sum(~np.isnan(nb), axis=0)
        avg = np.nansum(nb, axis=0) / np.maximum(cnt, 1)
        fill = np.isnan(grid) & (cnt > 0)
        if not fill.any():
            break
        grid[fill] = avg[fill]
    grid = np.nan_to_num(grid, nan=float(np.nanmedian(grid)))

    for _ in range(SMOOTH):
        pad = np.pad(grid, 1, mode='edge')
        grid = (pad[1:-1, 1:-1] * 4 + pad[1:-1, :-2] + pad[1:-1, 2:] +
                pad[:-2, 1:-1] + pad[2:, 1:-1]) / 8.0
    mask = fill_holes(mask)
    grid = carve_river(grid, mask, x0, z0, cell)
    return grid, mask, x0, z0


def carve_river(grid, mask, x0, z0, cell=CELL):
    """Slope the ground down into the river instead of cutting a slot in it.

    The water is 125 m below the plateau (reservoir) and 200 m below it
    downstream. The anchors in the gorge are all standing on its banks, so the
    inferred surface floats above the water and buries it. Cutting the water
    footprint out produces black slits — a 10 m grid cannot hold a gorge that
    narrow.

    So the ground is pulled toward the water level over REACH cells: full water
    level at the shore, untouched ground at REACH and beyond. That makes a
    valley the grid can actually represent, the water sits in it, and the walls
    are the terrain rather than an extra mesh.
    """
    try:
        import water
        rect = water.board_rect(SCENE) if SCENE else None
        wl, wet = water.level_grid(x0, z0, grid.shape[0], grid.shape[1], cell, rect)
    except Exception:
        return grid
    if not wet.any():
        return grid

    dist = np.full(grid.shape, 1 << 20, dtype=np.int32)
    dist[wet] = 0
    for step in range(1, REACH + 2):
        grow = dist == step - 1
        if not grow.any():
            break
        for di, dj in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            nb = np.full(grid.shape, False)
            si = slice(max(0, di), grid.shape[0] + min(0, di))
            sj = slice(max(0, dj), grid.shape[1] + min(0, dj))
            ti = slice(max(0, -di), grid.shape[0] + min(0, -di))
            tj = slice(max(0, -dj), grid.shape[1] + min(0, -dj))
            nb[ti, tj] = grow[si, sj]
            dist[nb & (dist > step)] = step

    # nearest water level, spread outward
    level = wl.copy()
    for _ in range(REACH + 1):
        pad = np.pad(level, 1, constant_values=np.nan)
        nb = np.stack([pad[1:-1, :-2], pad[1:-1, 2:], pad[:-2, 1:-1], pad[2:, 1:-1]])
        fill = np.isnan(level) & ~np.all(np.isnan(nb), axis=0)
        if not fill.any():
            break
        level[fill] = np.nanmean(nb[:, fill], axis=0)
    level = np.where(np.isnan(level), np.nanmedian(wl[wet]), level)

    near = (dist <= REACH) & mask
    t = np.clip(dist / float(REACH + 1), 0.0, 1.0)
    # smoothstep so the bank eases into the plateau instead of creasing
    t = t * t * (3.0 - 2.0 * t)
    shaped = level * (1.0 - t) + grid * t
    grid = np.where(near, np.minimum(grid, shaped), grid)
    # under the water itself the ground is only there to close the surface
    grid = np.where(wet, level - 2.0, grid)
    print('terrain: river valley carved over %d cells (%d wet)' % (int(near.sum()), int(wet.sum())))
    return grid


def water_cells(x0, z0, nx, nz, cell=CELL):
    """Terrain cells occupied by the river, from `water.py`'s footprint.

    The same clip rectangle `water.py` renders with is used here, so ground is
    only cut where water will actually appear.
    """
    try:
        import water
        rect = water.board_rect(SCENE) if SCENE else None
        cells = water.dilated(water.footprint(cell=cell, rect=rect))
    except Exception:
        return np.zeros((nx, nz), dtype=bool)
    out = np.zeros((nx, nz), dtype=bool)
    if not cells:
        return out
    ij = np.array(sorted(cells), dtype=np.int64)
    i = ij[:, 0] - int(math.floor(x0 / cell))
    j = ij[:, 1] - int(math.floor(z0 / cell))
    ok = (i >= 0) & (i < nx) & (j >= 0) & (j < nz)
    out[i[ok], j[ok]] = True
    print('terrain: %d cells cut for water' % int(out.sum()))
    return out


def emit(grid, mask, x0, z0, cell=CELL):
    nx, nz = grid.shape
    ii, jj = np.nonzero(mask[:-1, :-1] & mask[1:, :-1] & mask[:-1, 1:] & mask[1:, 1:])
    print('terrain cells: %d quads' % len(ii))
    V = np.zeros((len(ii) * 6, 3), dtype=np.float32)
    N = np.zeros((len(ii) * 6, 3), dtype=np.float32)
    C = np.zeros((len(ii) * 6, 3), dtype=np.float32)
    I = np.zeros((len(ii) * 2, 3), dtype=np.int64)

    for q, (i, j) in enumerate(zip(ii, jj)):
        p00 = (x0 + i * cell, grid[i, j], z0 + j * cell)
        p10 = (x0 + (i + 1) * cell, grid[i + 1, j], z0 + j * cell)
        p11 = (x0 + (i + 1) * cell, grid[i + 1, j + 1], z0 + (j + 1) * cell)
        p01 = (x0 + i * cell, grid[i, j + 1], z0 + (j + 1) * cell)
        ax, ay, az = p10[0] - p00[0], p10[1] - p00[1], p10[2] - p00[2]
        bx, by, bz = p01[0] - p00[0], p01[1] - p00[1], p01[2] - p00[2]
        n = np.array([ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx])
        ln = np.linalg.norm(n)
        if ln < 1e-9:
            continue
        n /= ln
        if n[1] < 0:
            n = -n
        slope = math.degrees(math.acos(max(-1.0, min(1.0, float(n[1])))))
        avg = (p00[1] + p10[1] + p11[1] + p01[1]) * 0.25
        col = C_ROCK if slope > 34 else (C_SILT if avg < -14 else C_GRASS)
        b = q * 6
        V[b + 0], V[b + 1], V[b + 2] = p00, p11, p10
        V[b + 3], V[b + 4], V[b + 5] = p00, p01, p11
        N[b:b + 6] = n
        C[b:b + 6] = col
        I[q * 2] = (b, b + 1, b + 2)
        I[q * 2 + 1] = (b + 3, b + 4, b + 5)
    return V, N, C, I


def write(V, N, C, I):
    """Store the grid through the shared quantised writer (format v2)."""
    info = abstract.write('terrain', V, N, C, I, os.path.join(OUT, 'm'))
    return {'file': 'terrain.bin', 'name': 'terrain', 'tris': info['tris'], 'src': 0,
            'lo': [round(float(x), 2) for x in V.min(0)],
            'hi': [round(float(x), 2) for x in V.max(0)]}


def main():
    scene = json.load(open(os.path.join(OUT, 'scene.json'), encoding='utf-8'))
    # terrain and the water layer are always the trailing entries; drop both so
    # a re-run replaces them instead of stacking. water.py must run afterwards.
    while scene['meshes'] and scene['meshes'][-1]['file'] in ('terrain.bin', 'water.bin', 'bank.bin'):
        scene['meshes'].pop()
        scene['instances'].pop()
    global SCENE
    SCENE = scene
    a = samples(scene)
    print('terrain: %d origins, %d ground surfaces'
          % (len(a[0]), 0 if a[1] is None else len(a[1])))
    grid, mask, x0, z0 = heights(a)
    print('terrain: grid %dx%d, covered %d cells'
          % (grid.shape[0], grid.shape[1], int(mask.sum())))
    json.dump({'x0': float(x0), 'z0': float(z0), 'nx': int(grid.shape[0]),
               'nz': int(grid.shape[1]), 'cell': CELL},
              open(os.path.join(ROOT, 'dist/ue-lod/terrain-grid.json'), 'w'))
    V, N, C, I = emit(grid, mask, x0, z0)
    entry = write(V, N, C, I)
    scene['meshes'].append(entry)
    scene['instances'].append([len(scene['meshes']) - 1, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0])
    scene['stats']['terrainTris'] = entry['tris']
    scene['stats']['trisUnique'] = sum(m['tris'] for m in scene['meshes'])
    scene['stats']['meshCount'] = len(scene['meshes'])
    json.dump(scene, open(os.path.join(OUT, 'scene.json'), 'w'), separators=(',', ':'))
    print('terrain: %d tris, height %.1f .. %.1f m'
          % (entry['tris'], V[:, 1].min(), V[:, 1].max()))


if __name__ == '__main__':
    main()
