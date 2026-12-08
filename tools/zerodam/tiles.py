"""Which level tiles to scan, and how big each one is.

The tile *index* in a package name only means something once you know the
tile size, and the level does not use one size for everything. Reading the
local (in-tile) placement offsets tells us directly, because components are
pivoted around the tile centre:

    group                 half-width of local offsets    tile edge
    BigMeshGroup          +-62 m                          128 m
    MidMeshGroup          +-60 m                          128 m
    SmallMeshGroup        +-46 m                          128 m
    Decorations           +-31 m                           64 m   <- half
    Default / Landmark    all exactly 0,0                 blockout cubes

So `Decorations_51_-125` is *not* at x = 51 * 128 = 6528 m; it is at
51 * 64 = 3264 m, right on top of the built-up tiles. Treating every group
as 128 m shifted the entire decoration layer 3 km away, which is why the
scene used to look like three unrelated clusters.

`Default_*` and `Landmark_*` hold nothing but `Cube.Cube` placeholders at the
tile origin (grey-box blocks from the level's dev phase). They collapse into
one point per tile and carry no art, so they are excluded by default.
"""
import json
import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))

TILE_NAME_RE = re.compile(r'^(?P<group>.+?)_(?P<x>-?\d+)_(?P<y>-?\d+)$')

# tile edge in metres, keyed by the package name prefix
GROUP_TILE = {
    'BigMeshGroup': 128.0,
    'MidMeshGroup': 128.0,
    'SmallMeshGroup': 128.0,
    'Decorations': 64.0,
    'Decorations_HQ': 64.0,
    'Decorations_SQ': 64.0,
    'Decorations_SSQ': 64.0,
}

# what the scene actually needs: visible geometry, one copy of each detail tier
DEFAULT_GROUPS = ('BigMeshGroup', 'MidMeshGroup', 'SmallMeshGroup', 'Decorations')

# streaming proxies that would only add invisble mass or duplicate geometry
SKIP_GROUPS = ('PhysicsProxy', 'Effect', 'HLOD', 'Landmark', 'Default',
               'Decorations_HQ', 'Decorations_SQ', 'Decorations_SSQ')


def parse_tile(name):
    """`BigMeshGroup_28_-62` -> ('BigMeshGroup', 28, -62, 128.0) or None."""
    m = TILE_NAME_RE.match(name)
    if not m:
        return None
    group = m.group('group')
    return group, int(m.group('x')), int(m.group('y')), GROUP_TILE.get(group, 128.0)


def origin(name):
    """World position of the tile's centre, in metres."""
    t = parse_tile(name)
    if t is None:
        return None
    group, tx, ty, size = t
    half = size * 0.5
    return tx * size + half, ty * size + half


def packages(inventory, groups=DEFAULT_GROUPS):
    """Every tile package of the wanted groups, deduplicated and sorted.

    `inventory` is the JSONL the unpacker writes: one `{"path": ...}` per file
    it found inside the game's pak files. Streaming tiles are `.umap`
    packages, so that is what we key on.
    """
    seen = {}
    with open(inventory, encoding='utf-8') as fh:
        for line in fh:
            path = json.loads(line)['path']
            if not path.lower().endswith('.umap'):
                continue
            if 'Dam_Iris_Long3/Runtime' not in path:
                continue
            stem = path.split('.')[0]
            t = parse_tile(stem.rsplit('/', 1)[-1])
            if t is None or t[0] not in groups:
                continue
            seen[stem] = t
    return sorted(seen), seen


def extent(tiles):
    """World box covered by a set of tiles, in metres."""
    lo = [1e18, 1e18]
    hi = [-1e18, -1e18]
    for name in tiles:
        x, y = origin(name)
        size = parse_tile(name)[3]
        lo = [min(lo[0], x - size * .5), min(lo[1], y - size * .5)]
        hi = [max(hi[0], x + size * .5), max(hi[1], y + size * .5)]
    return lo, hi


def main():
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument('--inventory', default=os.path.join(ROOT, 'dist/ue-lod/report/inventory.jsonl'))
    ap.add_argument('--groups', default=','.join(DEFAULT_GROUPS))
    ap.add_argument('--out', default=os.path.join(ROOT, 'dist/ue-lod/tiles-all.json'))
    args = ap.parse_args()

    groups = tuple(g.strip() for g in args.groups.split(',') if g.strip())
    names, info = packages(args.inventory, groups)
    json.dump(names, open(args.out, 'w'), indent=0)

    stems = [n.rsplit('/', 1)[-1] for n in names]
    lo, hi = extent(stems)
    by_group = {}
    for n in stems:
        by_group.setdefault(parse_tile(n)[0], []).append(n)
    print('tiles: %d  -> %s' % (len(names), args.out))
    for g in sorted(by_group):
        print('  %-16s %3d tiles  %5.0f m' % (g, len(by_group[g]), GROUP_TILE.get(g, 128.0)))
    print('extent x %.0f..%.0f  y %.0f..%.0f  (%.2f x %.2f km)'
          % (lo[0], hi[0], lo[1], hi[1], (hi[0] - lo[0]) / 1000, (hi[1] - lo[1]) / 1000))


if __name__ == '__main__':
    main()
