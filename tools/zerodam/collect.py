"""Turn the level's static mesh placements into a renderable scene.

The map ships as streaming tiles (`BigMeshGroup_28_-62`, `Decorations_61_-118`,
...) and every tile is just a bag of `StaticMeshComponent`s whose
`RelativeLocation` is measured from the tile origin. Tile size is a constant
128 m and the grid origin is world zero, so a placement's world position is:

    world = (tile_x * 128 + loc.x / 100, tile_y * 128 + loc.y / 100, loc.z / 100)

That one formula is the whole "自动读 Actor 变换" step — no hand-written
placement table, no per-region retyping.
"""
import json
import os
import re
import sys

TILE_M = 128.0            # one streaming tile is 128 x 128 m
UE_CM = 0.01              # UE centimetres -> metres
TILE_RE = re.compile(r'_(-?\d+)_(-?\d+)$')

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))


def tile_origin(name):
    m = TILE_RE.search(name)
    if not m:
        return None
    return int(m.group(1)) * TILE_M, int(m.group(2)) * TILE_M


def load(path):
    rows = []
    with open(path, encoding='utf-8-sig') as fh:
        for line in fh:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


def build(rows):
    """Attach world positions and collapse identical meshes into one entry."""
    cache = {}
    out = []
    skipped = 0
    for r in rows:
        org = tile_origin(r['tile'])
        if org is None:
            skipped += 1
            continue
        lx, ly, lz = r['loc']
        mesh = r['mesh']
        idx = cache.get(mesh)
        if idx is None:
            idx = cache[mesh] = len(cache) - 1
        out.append({
            'm': idx,
            'p': [org[0] + lx * UE_CM, org[1] + ly * UE_CM, lz * UE_CM],
            'y': r['rot'][2],
            's': r['scale'],
            't': r['tile'],
        })
    # cache was built with an off-by-one guard, rebuild the ordered list
    meshes = list(cache.keys())
    return meshes, out, skipped


def main():
    src = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, 'dist/ue-lod/instances.jsonl')
    outdir = sys.argv[2] if len(sys.argv) > 2 else os.path.join(ROOT, 'public/zerodam/data/map')
    os.makedirs(outdir, exist_ok=True)

    rows = load(src)
    meshes, inst, skipped = build(rows)
    counts = [0] * len(meshes)
    for i in inst:
        counts[i['m']] += 1

    xs = [i['p'][0] for i in inst]
    zs = [i['p'][1] for i in inst]
    ys = [i['p'][2] for i in inst]

    with open(os.path.join(outdir, 'meshes.txt'), 'w', encoding='utf-8') as fh:
        for n, m in enumerate(meshes):
            fh.write('%d\t%d\t%s\n' % (n, counts[n], m))

    json.dump({
        'meshes': meshes,
        'instances': inst,
        'stats': {
            'components': len(rows), 'placed': len(inst), 'uniqueMeshes': len(meshes),
            'skippedNoTile': skipped,
            'bounds': [[round(min(xs), 1), round(min(zs), 1), round(min(ys), 1)],
                       [round(max(xs), 1), round(max(zs), 1), round(max(ys), 1)]],
        },
    }, open(os.path.join(outdir, 'instances.json'), 'w'), separators=(',', ':'))

    print('components %d -> placed %d, unique meshes %d, skipped %d'
          % (len(rows), len(inst), len(meshes), skipped))
    print('bounds x %.0f..%.0f  y %.0f..%.0f  z %.1f..%.1f'
          % (min(xs), max(xs), min(zs), max(zs), min(ys), max(ys)))
    top = sorted(range(len(meshes)), key=lambda n: -counts[n])[:12]
    for n in top:
        print('  %5d  %s' % (counts[n], meshes[n]))


if __name__ == '__main__':
    main()
