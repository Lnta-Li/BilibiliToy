"""UE StaticMesh dump -> welded, decimated, flat-shaded low-poly geometry.

Input : dist/ue-lod/raw/<mesh>/{pos.f32,uv.f32,nrm.f32,idx.u32,meta.json}
Output: public/zerodam/data/<mesh>.bin + meta, and public/zerodam/data/scene.json
"""
import json
import os
import math
import numpy as np
import fast_simplification

RAW = os.path.join(os.path.dirname(__file__), 'raw')
OUT = os.path.join(os.path.dirname(__file__), '..', '..', 'public', 'zerodam', 'data')
OUT = os.path.abspath(OUT)

# ---------------------------------------------------------------- palette
# One flat colour per semantic surface type. Colours are deliberately muted
# so the whole board reads as a single stylised set, not a photo texture dump.
PALETTE = [
    ('glass',      '#4c6668'),
    ('window',     '#4c6668'),
    ('steel',      '#6d7a80'),
    ('shelf',      '#6d7a80'),
    ('metal',      '#6d7a80'),
    ('trim',       '#6d6961'),
    ('marble',     '#d6d0c2'),
    ('tile',       '#b3b0a6'),
    ('brick',      '#a76b50'),
    ('wood',       '#8a6a49'),
    ('concrete',   '#9b988e'),
    ('exterwall',  '#cdc5b2'),
    ('wall',       '#c9c1ae'),
    ('layer',      '#bdb6a4'),
    ('roof',       '#76736b'),
]
FALLBACK = '#a9a49a'


def colour_for(mat_name):
    low = mat_name.lower()
    for key, hexv in PALETTE:
        if key in low:
            h = hexv.lstrip('#')
            return np.array([int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)], dtype=np.float32)
    h = FALLBACK.lstrip('#')
    return np.array([int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)], dtype=np.float32)


def load(mesh_dir):
    pos = np.fromfile(os.path.join(mesh_dir, 'pos.f32'), dtype=np.float32).reshape(-1, 3)
    idx = np.fromfile(os.path.join(mesh_dir, 'idx.u32'), dtype=np.uint32).reshape(-1, 3)
    meta = json.load(open(os.path.join(mesh_dir, 'meta.json'), encoding='utf-8'))
    return pos, idx.astype(np.int64), meta


def weld(pos, tri, quantum=0.01):
    """Merge coincident vertices. UE splits verts on every UV/normal seam which
    otherwise pins the quadric decimator to the original topology."""
    key = np.round(pos / quantum).astype(np.int64)
    _, first, inverse = np.unique(key, axis=0, return_index=True, return_inverse=True)
    newpos = pos[first]
    newtri = inverse[tri]
    keep = (newtri[:, 0] != newtri[:, 1]) & (newtri[:, 1] != newtri[:, 2]) & (newtri[:, 0] != newtri[:, 2])
    return newpos, newtri[keep]


def simplify_slot(pos, tri, reduction):
    """Quadric edge collapse with boundary preservation."""
    if len(tri) <= 8:
        return pos, tri
    target = min(max(reduction, 0.0), 0.97)
    try:
        v, f = fast_simplification.simplify(
            pos.astype(np.float32), tri.astype(np.int32),
            target_reduction=target, agg=7, preserve_border=True)
    except Exception:
        return pos, tri
    if f is None or len(f) < 4:
        return pos, tri
    return np.asarray(v, dtype=np.float32), np.asarray(f, dtype=np.int64)


def build(mesh_dir, ratio):
    """Weld the whole mesh, decimate globally, then hand every surviving
    triangle the colour of the nearest original face. Per-slot decimation was
    tried first and it tore cracks along every material boundary."""
    from scipy.spatial import cKDTree

    pos, tri, meta = load(mesh_dir)
    names = [m['name']['PlainText'] if isinstance(m['name'], dict) else m['name']
             for m in meta['materials']]
    face_mat = np.full(len(tri), -1, dtype=np.int64)
    for sec in meta['sections']:
        face_mat[sec['first']:sec['first'] + sec['count']] = int(sec['material'])
    palette = [colour_for(nm) for nm in names]
    face_col = np.stack([palette[i] if 0 <= i < len(palette) else colour_for('') for i in face_mat])

    v, f = weld(pos, tri)
    src_c = v[f].mean(axis=1)
    # outward normals of the source faces, UE clockwise winding
    sa, sb, sd = v[f[:, 0]], v[f[:, 1]], v[f[:, 2]]
    src_n = np.cross(sd - sa, sb - sa)
    ln = np.linalg.norm(src_n, axis=1, keepdims=True)
    ln[ln == 0] = 1.0
    src_n = src_n / ln
    tree = cKDTree(src_c)
    before = len(f)
    v2, f2 = simplify_slot(v, f, ratio)
    dst_c = v2[f2].mean(axis=1)
    _, nearest = tree.query(dst_c, k=1)
    nearest = np.clip(nearest, 0, len(face_col) - 1)
    col = face_col[nearest]
    # a collapse can flip a triangle's winding; shading from the source normal
    # keeps the surface readable instead of punching black holes in it
    nrm = src_n[nearest].copy()
    a2, b2, d2 = v2[f2[:, 0]], v2[f2[:, 1]], v2[f2[:, 2]]
    own = np.cross(d2 - a2, b2 - a2)
    flip = (own * nrm).sum(axis=1) < 0
    nrm[flip] *= -1

    # the source materials do not carry a "this is a roof" flag, so a face that
    # looks up from the top of the silhouette gets an explicit roof tone
    ymax = float(v2[:, 2].max())
    ymin = float(v2[:, 2].min())
    fc_y = v2[f2].mean(axis=1)[:, 2]
    roofish = (nrm[:, 2] > 0.72) & (fc_y > ymin + (ymax - ymin) * 0.72)
    if roofish.any():
        col = col.copy()
        col[roofish] = colour_for('roof')
    return v2, f2, col, nrm, before, meta


def flat(v, f, c, n=None):
    """Explode to per-face vertices so every triangle gets one flat normal.
    `c` already holds one colour per face."""
    a, b, d = v[f[:, 0]], v[f[:, 1]], v[f[:, 2]]
    # UE/D3D wind front faces clockwise, so the outward normal is d-a x b-a
    n = np.cross(d - a, b - a)
    ln = np.linalg.norm(n, axis=1, keepdims=True)
    ln[ln == 0] = 1.0
    n = n / ln
    # per-face tone jitter keeps large flat areas from looking like plastic
    h = (f[:, 0] * 73856093) ^ (f[:, 1] * 19349663) ^ (f[:, 2] * 83492791)
    jitter = (0.965 + 0.07 * ((h & 1023) / 1023.0))[:, None]
    fc = np.clip(c * jitter, 0, 255)
    # UE (X, Y, Z-up) -> Babylon (X, Z-up, Y)
    swap = [0, 2, 1]
    V = np.stack([a, b, d], axis=1).reshape(-1, 3)[:, swap]
    N = np.repeat(n, 3, axis=0)[:, swap]
    C = np.repeat(fc, 3, axis=0)
    I = np.arange(len(V), dtype=np.uint32).reshape(-1, 3)
    return V.astype(np.float32), N.astype(np.float32), C.astype(np.uint8), I


def write(name, V, N, C, I, cx, cy, cz):
    os.makedirs(OUT, exist_ok=True)
    path = os.path.join(OUT, name + '.bin')
    rgba = np.concatenate([C.astype(np.uint8), np.full((len(C), 1), 255, dtype=np.uint8)], axis=1)
    with open(path, 'wb') as fh:
        fh.write(np.array([len(V), len(I)], dtype=np.uint32).tobytes())
        fh.write(V.astype(np.float32).tobytes())
        fh.write(N.astype(np.float32).tobytes())
        fh.write(rgba.tobytes())
        fh.write(I.astype(np.uint32).tobytes())
    return {
        'file': name + '.bin', 'verts': int(len(V)), 'tris': int(len(I)),
        'center': [round(float(cx), 3), round(float(cy), 3), round(float(cz), 3)],
        'bounds': [round(float(V[:, 0].min()), 2), round(float(V[:, 1].min()), 2), round(float(V[:, 2].min()), 2),
                   round(float(V[:, 0].max()), 2), round(float(V[:, 1].max()), 2), round(float(V[:, 2].max()), 2)],
        'bytes': os.path.getsize(path),
    }


SITE = 'SM_M_Government_Office_'
PLACEMENT = {
    # name: (x, y, z, yaw) world metres from the map dump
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
ANCHOR = (3659.21, -7855.89)     # east block corner, becomes local origin


def main(ratio=0.88):
    base_y = min(v[2] for v in PLACEMENT.values())
    items = []
    total_src = total_dst = 0
    for key, (wx, wy, wz, yaw) in PLACEMENT.items():
        name = SITE + key
        d = os.path.join(RAW, name)
        if not os.path.isdir(d):
            print('missing', name)
            continue
        v, f, c, n, before, meta = build(d, ratio)
        V, N, C, I = flat(v, f, c, n)
        src = meta['triangles']
        total_src += src
        total_dst += len(I)
        # local placement: centre the mesh on its own XZ centre so instances
        # can be rotated about their own axis
        cx = (V[:, 0].min() + V[:, 0].max()) / 2
        cz = (V[:, 2].min() + V[:, 2].max()) / 2
        cy = V[:, 1].min()
        # keep the mesh in its own local space: the actor transform already
        # carries the pivot, so any recentring would double the offset
        V = V * 0.01
        info = write(name, V, N, C, I, cx, cy, cz)
        info.update(place=[round(float(wx - ANCHOR[0]), 3), round(float(wz - base_y), 3), round(float(wy - ANCHOR[1]), 3)],
                    yaw=yaw, src_tris=src)
        items.append(info)
        print(f'{key:26s} {src:6d} -> {len(I):5d} tris  ({before} welded)')
    scene = {'anchor': list(ANCHOR), 'parts': items,
             'stats': {'srcTris': total_src, 'tris': total_dst}}
    json.dump(scene, open(os.path.join(OUT, 'scene.json'), 'w'), indent=1)
    print(f'total {total_src} -> {total_dst} tris  ({total_dst / max(total_src,1)*100:.1f}%)')


def one(mesh_name, ratio, raw_dir=None, out_dir=None):
    """Render a single asset centred on the origin — used to eyeball one model."""
    raw_dir = raw_dir or RAW
    out_dir = out_dir or os.path.join(OUT, 'probe', mesh_name)
    os.makedirs(out_dir, exist_ok=True)
    d = os.path.join(raw_dir, mesh_name)
    v, f, c, n, before, meta = build(d, ratio)
    V, N, C, I = flat(v, f, c, n)
    cx = (V[:, 0].min() + V[:, 0].max()) / 2
    cz = (V[:, 2].min() + V[:, 2].max()) / 2
    cy = V[:, 1].min()
    V = (V - np.array([cx, cy, cz], dtype=np.float32)) * 0.01
    path = os.path.join(out_dir, mesh_name + '.bin')
    rgba = np.concatenate([C.astype(np.uint8), np.full((len(C), 1), 255, dtype=np.uint8)], axis=1)
    with open(path, 'wb') as fh:
        fh.write(np.array([len(V), len(I)], dtype=np.uint32).tobytes())
        fh.write(V.astype(np.float32).tobytes())
        fh.write(N.astype(np.float32).tobytes())
        fh.write(rgba.tobytes())
        fh.write(I.astype(np.uint32).tobytes())
    size = [round(float(V[:, i].max() - V[:, i].min()), 2) for i in range(3)]
    scene = {'anchor': [0, 0], 'parts': [{
        'file': mesh_name + '.bin', 'tris': int(len(I)), 'verts': int(len(V)),
        'place': [0, 0, 0], 'yaw': 0.0, 'size': size, 'src_tris': meta['triangles']
    }], 'stats': {'srcTris': meta['triangles'], 'tris': int(len(I))}}
    scene['base'] = './'
    json.dump(scene, open(os.path.join(out_dir, 'scene.json'), 'w'), indent=1)
    print(f'{mesh_name}: {meta["triangles"]} -> {len(I)} tris, size {size} m, {os.path.getsize(path)//1024} KB')


if __name__ == '__main__':
    import sys
    if len(sys.argv) > 1 and sys.argv[1] == 'single':
        one(sys.argv[2], float(sys.argv[3]) if len(sys.argv) > 3 else 0.88,
            raw_dir=sys.argv[4] or None if len(sys.argv) > 4 else None,
            out_dir=sys.argv[5] or None if len(sys.argv) > 5 else None)
    else:
        main(float(sys.argv[1]) if len(sys.argv) > 1 else 0.88)
