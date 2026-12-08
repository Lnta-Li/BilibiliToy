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


def samples(scene):
    """(x, z, y) at each instance origin.

    The origin is where the level author dropped the actor, which for walls,
    roads, rocks and building shells is the ground contact point. Mesh vertices
    are a trap here: a cliff hangs 200 m below its own origin and would punch
    holes straight through the heightfield.
    """
    return np.array([[i[1], i[2], i[3]] for i in scene['instances']], dtype=np.float64)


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
    x0, z0 = a[:, 0].min(), a[:, 1].min()
    nx = int(math.ceil((a[:, 0].max() - x0) / cell)) + 2
    nz = int(math.ceil((a[:, 1].max() - z0) / cell)) + 2
    ix = np.clip(((a[:, 0] - x0) / cell).astype(int), 0, nx - 1)
    iz = np.clip(((a[:, 1] - z0) / cell).astype(int), 0, nz - 1)

    key = ix * nz + iz
    order = np.argsort(key, kind='stable')
    key, h = key[order], a[order, 2]
    uniq, start = np.unique(key, return_index=True)
    ends = np.append(start[1:], len(key))

    grid = np.full(nx * nz, np.nan)
    for u, s, e in zip(uniq, start, ends):
        grid[u] = np.percentile(h[s:e], PCT)
    grid = median3(grid.reshape(nx, nz))

    # dilate the coverage mask so the corridors of placed objects (roads,
    # fences, rocks) fuse into one landmass instead of a row of islands
    mask = np.isfinite(grid)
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
    return grid, fill_holes(mask), x0, z0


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
    # terrain is always the last entry, so re-running replaces it instead of stacking
    while scene['meshes'] and scene['meshes'][-1]['file'] == 'terrain.bin':
        scene['meshes'].pop()
        scene['instances'].pop()
    a = samples(scene)
    print('terrain: %d ground samples' % len(a))
    grid, mask, x0, z0 = heights(a)
    print('terrain: grid %dx%d, covered %d cells'
          % (grid.shape[0], grid.shape[1], int(mask.sum())))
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
