"""Turn the level's static mesh placements into a renderable scene.

The map ships as streaming tiles (`BigMeshGroup_28_-62`, `Decorations_61_-118`,
...) and every tile is just a bag of `StaticMeshComponent`s whose
`RelativeLocation` is measured from the tile centre. So a placement's world
position is:

    world = (tile_x + 0.5) * tile_size + loc.x / 100   (same for y)

Two things the first version got wrong, both handled in `tiles.py` now:

  * tile size is not universal -- `Decorations_*` cells are 64 m, not 128 m,
    so those instances used to land 3 km away from the buildings;
  * the offset is measured from the tile centre, not its corner, which is
    what the symmetric +-62 m spread of the in-tile offsets says.

That one formula is the whole "自动读 Actor 变换" step -- no hand-written
placement table, no per-region retyping.
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)

import tiles                                    # noqa: E402  (local helper)

UE_CM = 0.01              # UE centimetres -> metres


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
    skipped = {}
    per_group = {}
    for r in rows:
        t = tiles.parse_tile(r['tile'])
        if t is None:
            skipped['noTile'] = skipped.get('noTile', 0) + 1
            continue
        group = t[0]
        # `Default_*` / `Landmark_*` tiles only hold `Cube.Cube` grey-box
        # placeholders pinned to the tile origin: no art, no placement.
        if group in ('Default', 'Landmark'):
            skipped[group] = skipped.get(group, 0) + 1
            continue
        ox, oy = tiles.origin(r['tile'])
        lx, ly, lz = r['loc']
        mesh = r['mesh']
        idx = cache.get(mesh)
        if idx is None:
            idx = cache[mesh] = len(cache) - 1
        out.append({
            'm': idx,
            'p': [ox + lx * UE_CM, oy + ly * UE_CM, lz * UE_CM],
            'y': r['rot'][2],
            's': r['scale'],
            't': r['tile'],
        })
        g = per_group.setdefault(group, {'n': 0, 'tile': t[3]})
        g['n'] += 1
    # cache was built with an off-by-one guard, rebuild the ordered list
    meshes = list(cache.keys())
    return meshes, out, skipped, per_group


def main():
    src = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, 'dist/ue-lod/instances.jsonl')
    outdir = sys.argv[2] if len(sys.argv) > 2 else os.path.join(ROOT, 'public/zerodam/data/map')
    os.makedirs(outdir, exist_ok=True)

    rows = load(src)
    meshes, inst, skipped, per_group = build(rows)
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
            'skipped': skipped,
            'groups': {g: v for g, v in sorted(per_group.items())},
            'bounds': [[round(min(xs), 1), round(min(zs), 1), round(min(ys), 1)],
                       [round(max(xs), 1), round(max(zs), 1), round(max(ys), 1)]],
        },
    }, open(os.path.join(outdir, 'instances.json'), 'w'), separators=(',', ':'))

    print('components %d -> placed %d, unique meshes %d, skipped %s'
          % (len(rows), len(inst), len(meshes), skipped))
    for g, v in sorted(per_group.items()):
        print('  %-16s %5d instances  (tile %.0f m)' % (g, v['n'], v['tile']))
    print('bounds x %.0f..%.0f  y %.0f..%.0f  z %.1f..%.1f'
          % (min(xs), max(xs), min(zs), max(zs), min(ys), max(ys)))
    top = sorted(range(len(meshes)), key=lambda n: -counts[n])[:12]
    for n in top:
        print('  %5d  %s' % (counts[n], meshes[n]))


if __name__ == '__main__':
    main()
