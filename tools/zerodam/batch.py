"""One command from "the game ships these actors" to "the browser draws them".

Stages, each of which caches so a rerun only does the missing work:

  1. select   pick meshes out of `instances.json` (already world-placed by collect.py)
  2. unpack   DeltaUnpack the .uasset/.uexp/.ubulk for exactly those meshes
  3. geo      DamLod exports LOD0 positions/normals/indices for each
  4. abstract the low-poly pass from abstract.py
  5. pack     scene.json = unique meshes + every instance transform

Usage:
    python tools/zerodam/batch.py                     # everything
    python tools/zerodam/batch.py --min-inst 2        # skip one-off clutter
    python tools/zerodam/batch.py --limit 40          # smoke test
"""
import argparse
import collections
import json
import multiprocessing as mp
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)

GAME = 'C:/WeGameApps/rail_apps/DeltaForce(2001918)'
DF = 'E:/UE Projects/DF'
DAM = os.path.join(ROOT, 'dist/ue-lod/DamLod/bin/Release/net10.0/DamLod.exe')
UNPACK = os.path.join(DF, 'tools/DeltaUnpack/bin/Release/net8.0/DeltaUnpack.exe')
WORK = os.path.join(ROOT, 'dist/ue-lod')
OUT = os.path.join(ROOT, 'public/zerodam/data/map')

# Not every decal is paint. The PCG road generator emits its *surface* as a
# decal mesh -- an asphalt or soil ribbon a few centimetres thick -- and that
# is the only thing telling the viewer where the roads run. Keep those and the
# 3D ramp pieces, drop the wetness overlays and the rest of the paint.
# `Rock_Large_Cliff_*` are 42-57 m cliff-face panels meant to be tiled along a
# wall. Dropped free-standing they read as scattered grey leaves, and the board
# already grows its own gorge walls from the water cut (see water.py).
CLIFF_PROP = re.compile(r'Rock_Large_Cliff', re.I)
ROAD_DECAL = re.compile(r'GenerateRoad_(?!.*Wetness).*PCGMesh_Decal_Mesh', re.I)
ROAD_PIECE = re.compile(r'RoadRampMesh', re.I)
DECAL_LIFT = 0.06        # metres, so the ribbon clears the inferred ground


def sh(cmd, env=None, quiet=False):
    e = dict(os.environ)
    if env:
        e.update(env)
    r = subprocess.run(cmd, capture_output=True, text=True, env=e)
    if r.returncode != 0 and not quiet:
        print(r.stdout[-1500:])
        print(r.stderr[-1500:])
    return r


def stages_select(min_inst, include_pcg, limit):
    data = json.load(open(os.path.join(OUT, 'instances.json'), encoding='utf-8'))
    counts = collections.Counter(i['m'] for i in data['instances'])
    keep = []
    for idx, path in enumerate(data['meshes']):
        if counts[idx] < min_inst:
            continue
        if not include_pcg and path.startswith('/Game/PCG'):
            continue
        keep.append(idx)
    keep.sort(key=lambda i: -counts[i])
    if limit:
        keep = keep[:limit]
    print('select: %d of %d meshes (min-inst %d, pcg %s)'
          % (len(keep), len(data['meshes']), min_inst, 'on' if include_pcg else 'off'))
    return data, counts, keep


def stages_unpack(data, keep):
    indexed = set()
    inv = os.path.join(WORK, 'report/inventory.jsonl')
    for line in open(inv, encoding='utf-8'):
        indexed.add(json.loads(line)['path'].lower())

    want = []
    for idx in keep:
        pkg = 'DeltaForce/Content/' + data['meshes'][idx].split('.')[0][len('/Game/'):]
        for ext in ('.uasset', '.uexp', '.ubulk'):
            if (pkg + ext).lower() in indexed:
                want.append(pkg + ext)
    todo = [p for p in want if not os.path.exists(os.path.join(DF, 'unpacked', p))]
    print('unpack: %d files requested, %d not on disk' % (len(want), len(todo)))
    if not todo:
        return
    lst = os.path.join(WORK, 'extract-map.json')
    json.dump(todo, open(lst, 'w'), indent=0)
    sh([UNPACK, 'extract', GAME, DF],
       env={'DF_EXTRACT_PATHS': lst, 'DF_UNPACK_REPORT': os.path.join(WORK, 'report-map')})


def stages_geo(data, keep):
    geo_dir = os.path.join(WORK, 'map-geo')
    os.makedirs(geo_dir, exist_ok=True)
    todo = []
    for idx in keep:
        name = data['meshes'][idx].split('.')[0].rsplit('/', 1)[-1]
        if not os.path.exists(os.path.join(geo_dir, name, 'pos.f32')):
            todo.append(data['meshes'][idx].split('.')[0])
    print('geo: %d meshes to export' % len(todo))
    for i in range(0, len(todo), 40):
        sh([DAM, 'geo', DF, geo_dir] + todo[i:i + 40])
    return geo_dir


def _abstract_chunk(args):
    """Worker: run the low-poly pass for a slice of meshes."""
    import abstract                      # imported per worker, not per mesh
    import numpy as np
    items, geo_dir, out_dir = args
    rows = []
    for name in items:
        src = os.path.join(geo_dir, name)
        if os.path.exists(os.path.join(out_dir, name + '.bin')):
            rows.append((name, None))
            continue
        try:
            V, N, C, I, stats, meta = abstract.abstract(src, verbose=False)
            if len(I) == 0:
                rows.append((name, None))
                continue
            lo = V.min(0)
            hi = V.max(0)
            abstract.write(name, V, N, C, I, out_dir)
            rows.append((name, {'tris': int(len(I)), 'src': stats['srcTris'],
                                'lo': [round(float(x), 2) for x in lo],
                                'hi': [round(float(x), 2) for x in hi]}))
        except Exception as exc:                      # noqa: BLE001 - keep going
            print('  ! %s: %s' % (name, exc))
            rows.append((name, None))
    return rows


def stages_repack():
    """Rewrite blobs from the old float32 layout into the quantised one."""
    import abstract
    d = os.path.join(OUT, 'm')
    if not os.path.isdir(d):
        return
    n = 0
    saved = 0
    for f in os.listdir(d):
        if not f.endswith('.bin'):
            continue
        p = os.path.join(d, f)
        with open(p, 'rb') as fh:
            if fh.read(4) == abstract.MAGIC_V2:
                continue
        before = os.path.getsize(p)
        V, N, C, I = abstract.read(p)
        abstract.write(f[:-4], V, N, C, I, d)
        saved += before - os.path.getsize(p)
        n += 1
    if n:
        print('repack: %d legacy blobs quantised, %.1f MB reclaimed' % (n, saved / 1e6))


def stages_abstract(data, keep, geo_dir, workers):
    out_dir = os.path.join(OUT, 'm')
    os.makedirs(out_dir, exist_ok=True)
    names = [data['meshes'][idx].split('.')[0].rsplit('/', 1)[-1] for idx in keep]
    names = [n for n in names if os.path.isdir(os.path.join(geo_dir, n))]
    print('abstract: %d meshes on %d workers' % (len(names), workers))
    chunk = max(1, (len(names) + workers - 1) // workers)
    jobs = [(names[i:i + chunk], geo_dir, out_dir) for i in range(0, len(names), chunk)]
    info = {}
    done = 0
    with mp.Pool(workers) as pool:
        for rows in pool.imap_unordered(_abstract_chunk, jobs):
            for name, meta in rows:
                if meta:
                    info[name] = meta
            done += len(rows)
            print('  %d / %d' % (done, len(names)), flush=True)
    return info


def stages_pack(data, keep, info):
    meshes, inst = [], []
    remap = {}
    skipped = collections.Counter()
    # A mesh with no vertical extent is a plane in the source data, not a
    # solid: tunnel-mouth masks, paved-yard sheets, terrain patches. On the
    # board they land as large single-colour plates lying across the model,
    # and the biggest one (a 47 x 73 m "entrance") is placed 250 times.
    for idx in keep:
        name = data['meshes'][idx].split('.')[0].rsplit('/', 1)[-1]
        meta = info.get(name)
        if not meta:
            continue
        if meta['hi'][1] - meta['lo'][1] < 0.05:
            skipped['sheet'] += 1
            continue
        remap[idx] = len(meshes)
        meshes.append({'file': name + '.bin', 'name': name,
                       'tris': meta['tris'], 'src': meta['src'],
                       'lo': meta['lo'], 'hi': meta['hi']})
    for i in data['instances']:
        m = remap.get(i['m'])
        if m is None:
            continue
        raw = data['meshes'][i['m']].lower()
        name = data['meshes'][i['m']].split('.')[-2].rsplit('/', 1)[-1]
        low = name.lower()
        lift = 0.0
        # Decals are flat overlays pasted on a surface; on a flat-shaded board
        # they render as large single-colour sheets that swamp the geometry.
        # The whole `/Terrain/Decal/` folder counts -- its assets are ground
        # patches with no "decal" in the name, and they float above the
        # inferred terrain as pale green plates.
        if 'decal' in low or '/decal/' in raw:
            if ROAD_DECAL.search(name) or ROAD_PIECE.search(name):
                lift = DECAL_LIFT
                skipped['roadKept'] += 1
            else:
                skipped['decal'] += 1
                continue
        # Collision hulls are invisible in game and are usually enormous slabs.
        if 'collision' in low or 'occluder' in low:
            skipped['collision'] += 1
            continue
        if CLIFF_PROP.search(name):
            skipped['cliffProp'] += 1
            continue
        # A handful of level actors are stretched proxies (a 2 m cabinet scaled
        # 190x to fake a wall). They read as giant slabs, so drop them.
        if max(abs(v) for v in i['s']) > 20:
            skipped['stretched'] += 1
            continue
        inst.append([m, round(i['p'][0], 2), round(i['p'][1], 2), round(i['p'][2] + lift, 2),
                     round(i['y'], 1), round(i['s'][0], 3), round(i['s'][1], 3), round(i['s'][2], 3)])
    if skipped:
        print('pack: dropped %s' % dict(skipped))
    tris = sum(m['tris'] for m in meshes)
    scene = {'meshes': meshes, 'instances': inst,
             'stats': {'meshCount': len(meshes), 'instances': len(inst),
                       'trisUnique': tris, 'trisDrawn': tris}}
    json.dump(scene, open(os.path.join(OUT, 'scene.json'), 'w'), separators=(',', ':'))
    print('pack: %d meshes / %d instances / %d unique tris (%.1f MB)'
          % (len(meshes), len(inst), tris,
             sum(os.path.getsize(os.path.join(OUT, 'm', m['file'])) for m in meshes) / 1e6))
    return scene


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--min-inst', type=int, default=1)
    ap.add_argument('--pcg', action='store_true', help='include PCG road/decal meshes')
    ap.add_argument('--limit', type=int, default=0)
    ap.add_argument('--workers', type=int, default=max(2, (os.cpu_count() or 4) - 2))
    ap.add_argument('--skip', default='', help='comma separated stages to skip')
    args = ap.parse_args()
    skip = set(args.skip.split(',')) if args.skip else set()

    data, counts, keep = stages_select(args.min_inst, args.pcg, args.limit)
    if 'unpack' not in skip:
        stages_unpack(data, keep)
    geo_dir = os.path.join(WORK, 'map-geo')
    if 'geo' not in skip:
        stages_geo(data, keep)
    if 'repack' not in skip:
        stages_repack()
    info = {}
    cache = os.path.join(WORK, 'map-abstract.json')
    if os.path.exists(cache):
        info = json.load(open(cache, encoding='utf-8'))
    if 'abstract' not in skip:
        info.update(stages_abstract(data, keep, geo_dir, args.workers))
        json.dump(info, open(cache, 'w'))
    stages_pack(data, keep, info)


if __name__ == '__main__':
    main()
