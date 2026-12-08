using System.Text.Json;
using CUE4Parse.FileProvider;
using CUE4Parse.UE4.Versions;
using CUE4Parse.UE4.Assets.Exports;
using CUE4Parse.UE4.Assets.Exports.Material;
using CUE4Parse.UE4.Assets.Exports.StaticMesh;
using CUE4Parse.UE4.Assets.Exports.Texture;
using CUE4Parse_Conversion;
using CUE4Parse_Conversion.Textures;
using CUE4Parse_Conversion.Dto;
using CUE4Parse_Conversion.Options;

if (args.Length < 2) { Console.WriteLine("DamLod <mode> <root> [args...]"); return 1; }
var mode = args[0];
var root = Path.GetFullPath(args[1]);
// GeometryOnly strips bulk data we sometimes need (terrain heightmaps, level
// actor arrays), so the probing modes run with the stock container.
var geometryOnly = mode is "geo" or "ls";
var version = geometryOnly
    ? new VersionContainer(EGame.GAME_DeltaForce,
        optionOverrides: new Dictionary<string, bool> { ["DeltaForce.GeometryOnly"] = true })
    : new VersionContainer(EGame.GAME_DeltaForce);
using var provider = new DefaultFileProvider(Path.Combine(root, "unpacked", "DeltaForce"),
    SearchOption.AllDirectories, version, StringComparer.OrdinalIgnoreCase);
provider.Initialize();

// The terrain lives in the game's own CDLOD plugin, whose assets derive from a
// bare UBinaryAsset. CUE4Parse has no reader for it, so the payload is invisible
// through the normal export objects. Registering a reader that swallows the
// remaining serialized bytes is enough to get the raw heightfield out.
CUE4Parse.UE4.Assets.ObjectTypeRegistry.RegisterClass("BinaryAsset", typeof(UBinaryBlob));

if (mode == "blob")
{
    // blob <root> <outDir> <package...> : dump the raw payload of a BinaryAsset
    var outDir = Path.GetFullPath(args[2]);
    Directory.CreateDirectory(outDir);
    foreach (var reference in args.Skip(3))
    {
        try
        {
            var pkg = provider.LoadPackage(reference);
            var first = pkg.GetExports().FirstOrDefault();
            var e = first as UBinaryBlob;
            if (e?.Data is null)
            {
                Console.WriteLine($"{reference}: no payload (type={first?.GetType().FullName}, props={first?.Properties?.Count})");
                continue;
            }
            var file = Path.Combine(outDir, Path.GetFileName(reference) + ".bin");
            File.WriteAllBytes(file, e.Data);
            Console.WriteLine($"{Path.GetFileName(reference)}: {e.Data.Length} bytes -> {file}");
        }
        catch (Exception ex) { Console.WriteLine($"{reference}: FAILED {ex.Message}"); }
    }
    return 0;
}

if (mode == "oodle")
{
    // oodle <root> <in> <offset> <compSize> <rawSize> <out> : try the Oodle codec
    var src = File.ReadAllBytes(args[2]);
    var offset = int.Parse(args[3]);
    var compSize = int.Parse(args[4]);
    var rawSize = int.Parse(args[5]);
    var dst = new byte[rawSize];
    try
    {
        if (CUE4Parse.Compression.OodleHelper.Instance is null)
            CUE4Parse.Compression.OodleHelper.Initialize(new OodleDotNet.Oodle(args.Length > 7 ? args[7] : "oo2core_8_win64.dll"));
        CUE4Parse.Compression.OodleHelper.Decompress(src, offset, compSize, dst, 0, rawSize);
        File.WriteAllBytes(args[6], dst);
        var head = string.Join(",", Enumerable.Range(0, 8).Select(i => BitConverter.ToUInt16(dst, i * 2)));
        Console.WriteLine($"ok raw={rawSize} first u16: {head}");
    }
    catch (Exception ex) { Console.WriteLine($"oodle failed: {ex.Message}"); }
    return 0;
}

if (mode == "inst")
{
    // inst <root> <out.jsonl> <package...> | inst <root> <out.jsonl> @list.json
    // Every static mesh placement in the level, one JSON object per line. This
    // is the map's ground truth: the level ships as tiles of
    // StaticMeshComponents, not as a scene file.
    var outPath = Path.GetFullPath(args[2]);
    // 300 tile packages overflow the Windows command line, so a @-prefixed
    // argument names a JSON array of package paths instead.
    var refs = args.Skip(3).ToList();
    if (refs.Count == 1 && refs[0].StartsWith('@'))
        refs = JsonSerializer.Deserialize<string[]>(File.ReadAllText(refs[0][1..]))!.ToList();
    using var w = new StreamWriter(outPath, false, System.Text.Encoding.UTF8);
    var total = 0;
    var failed = 0;
    foreach (var reference in refs)
    {
        try
        {
            var pkg = provider.LoadPackage(reference);
            var tile = Path.GetFileNameWithoutExtension(reference);
            foreach (var e in pkg.GetExports())
            {
                // `StaticMeshComponent` covers the authored layout, but the map
                // also ships custom subclasses (`MultiSubboundsStaticMeshComponent`
                // carries the generated river surface). Anything ending in
                // StaticMeshComponent exposes the same StaticMesh /
                // RelativeLocation / RelativeScale3D triple, so take them all.
                if (!e.ExportType.EndsWith("StaticMeshComponent")) continue;
                var mesh = e.GetOrDefault<CUE4Parse.UE4.Objects.UObject.FPackageIndex?>("StaticMesh");
                var meshPath = mesh?.ResolvedObject?.GetPathName();
                if (string.IsNullOrEmpty(meshPath)) continue;
                var loc = e.GetOrDefault<CUE4Parse.UE4.Objects.Core.Math.FVector?>("RelativeLocation");
                var rot = e.GetOrDefault<CUE4Parse.UE4.Objects.Core.Math.FRotator?>("RelativeRotation");
                var scl = e.GetOrDefault<CUE4Parse.UE4.Objects.Core.Math.FVector?>("RelativeScale3D");
                w.Write(JsonSerializer.Serialize(new
                {
                    tile,
                    name = e.Name,
                    mesh = meshPath,
                    loc = new[] { loc?.X ?? 0f, loc?.Y ?? 0f, loc?.Z ?? 0f },
                    rot = new[] { rot?.Roll ?? 0f, rot?.Pitch ?? 0f, rot?.Yaw ?? 0f },
                    scale = new[] { scl?.X ?? 1f, scl?.Y ?? 1f, scl?.Z ?? 1f },
                }));
                w.Write('\n');
                total++;
            }
        }
        catch (Exception ex) { Console.Error.WriteLine($"{reference}: FAILED {ex.Message}"); failed++; }
    }
    Console.WriteLine($"instances: {total} from {refs.Count} packages ({failed} failed)");
    return 0;
}

if (mode == "exp")
{
    // exp <root> <package path> : what is inside this asset, and how big is it
    var pkg = provider.LoadPackage(args[2]);
    var exports = pkg.GetExports().ToList();
    Console.WriteLine($"package {pkg.Name}: {exports.Count} exports");
    for (var i = 0; i < exports.Count; i++)
    {
        var e = exports[i];
        Console.WriteLine($"  [{i}] {e.ExportType,-34} {e.Name,-40} props={e.Properties?.Count ?? 0}");
    }
    return 0;
}

if (mode == "props")
{
    // props <root> <package path> [export index] : tagged properties as text
    var pkg = provider.LoadPackage(args[2]);
    var want = args.Length > 3 ? int.Parse(args[3]) : -1;
    var list = pkg.GetExports().ToList();
    for (var i = 0; i < list.Count; i++)
    {
        if (want >= 0 && i != want) continue;
        var e = list[i];
        Console.WriteLine($"=== [{i}] {e.ExportType} {e.Name}");
        foreach (var p in e.Properties ?? new())
            Console.WriteLine($"  {p.Name.Text} ({p.PropertyType.Text}, {p.Size}B) = {Describe(p.Tag?.GenericValue)}");
    }
    return 0;
}

if (mode == "ls")
{
    var filter = args[2];
    var keys = provider.Files.Keys.Where(k => k.Contains(filter, StringComparison.OrdinalIgnoreCase)).Take(8).ToArray();
    Console.WriteLine($"total files: {provider.Files.Count}, matched {keys.Length}");
    foreach (var k in keys) Console.WriteLine("  " + k);
    var any = provider.Files.Keys.FirstOrDefault();
    Console.WriteLine("first: " + any);
    return 0;
}

if (mode == "geo")
{
    var output = Path.GetFullPath(args[2]);
    Directory.CreateDirectory(output);
    var manifest = new List<object>();
    foreach (var reference in args.Skip(3))
    {
        var row = new Dictionary<string, object?> { ["asset"] = reference };
        try
        {
            var pkg = reference.StartsWith("/Game/") ? "DeltaForce/Content/" + reference[6..] : reference;
            var mesh = provider.LoadPackageObject<UStaticMesh>(pkg.Split('.')[0]);
            using var dto = new StaticMeshDto(mesh, EMeshQuality.Highest);
            var lod = dto.LODs.First();
            var name = mesh.Name;
            var dir = Path.Combine(output, name);
            Directory.CreateDirectory(dir);
            var verts = lod.Vertices;
            var pos = new float[verts.Length * 3];
            var uv = new float[verts.Length * 2];
            var nrm = new float[verts.Length * 3];
            for (var i = 0; i < verts.Length; i++)
            {
                pos[i * 3] = verts[i].Position.X; pos[i * 3 + 1] = verts[i].Position.Y; pos[i * 3 + 2] = verts[i].Position.Z;
                uv[i * 2] = verts[i].Uv.U; uv[i * 2 + 1] = verts[i].Uv.V;
                nrm[i * 3] = verts[i].Normal.X; nrm[i * 3 + 1] = verts[i].Normal.Y; nrm[i * 3 + 2] = verts[i].Normal.Z;
            }
            var idx = lod.Indices;
            var sections = lod.Sections.OrderBy(s => s.FirstIndex).Select(s => new
            {
                material = s.MaterialIndex, first = s.FirstIndex, count = s.NumFaces
            }).ToArray();
            var mats = mesh.StaticMaterials.Select((m, i) => new
            {
                slot = i, name = m.MaterialSlotName, material = m.MaterialInterface?.ResolvedObject?.GetPathName()
            }).ToArray();
            File.WriteAllBytes(Path.Combine(dir, "pos.f32"), ToBytes(pos));
            File.WriteAllBytes(Path.Combine(dir, "uv.f32"), ToBytes(uv));
            File.WriteAllBytes(Path.Combine(dir, "nrm.f32"), ToBytes(nrm));
            File.WriteAllBytes(Path.Combine(dir, "idx.u32"), ToU32(idx));
            var bounds = lod.CalculateLodBounds();
            File.WriteAllText(Path.Combine(dir, "meta.json"), JsonSerializer.Serialize(new
            {
                asset = reference, name, vertices = verts.Length, indices = idx.Length,
                triangles = idx.Length / 3, sections, materials = mats,
                min = new[] { bounds.Min.X, bounds.Min.Y, bounds.Min.Z },
                max = new[] { bounds.Max.X, bounds.Max.Y, bounds.Max.Z }
            }, new JsonSerializerOptions { WriteIndented = true }));
            row["dir"] = dir; row["vertices"] = verts.Length; row["triangles"] = idx.Length / 3;
            row["success"] = true;
            Console.WriteLine($"{name}: {verts.Length} verts / {idx.Length / 3} tris / {mats.Length} slots");
        }
        catch (Exception ex) { row["success"] = false; row["error"] = ex.ToString(); Console.WriteLine($"{reference}: FAILED {ex.Message}"); }
        manifest.Add(row);
    }
    File.WriteAllText(Path.Combine(output, "manifest.json"), JsonSerializer.Serialize(manifest, new JsonSerializerOptions { WriteIndented = true }));
    return manifest.All(r => ((Dictionary<string, object?>)r)["success"] is true) ? 0 : 1;
}

if (mode == "mat")
{
    var material = provider.LoadPackageObject<UMaterialInterface>(args[2].StartsWith("/Game/") ? "DeltaForce/Content/" + args[2][6..].Split('.')[0] : args[2]);
    var seen = new HashSet<string>();
    var level = 0;
    UMaterialInterface? cur = material;
    while (cur != null && level < 6)
    {
        Console.WriteLine($"[{level}] {cur.Name} ({cur.GetType().Name}) {cur.GetPathName()}");
        if (cur is UMaterialInstanceConstant mi)
        {
            foreach (var tp in mi.TextureParameterValues)
                Console.WriteLine($"     texparam {tp.Name} = {tp.ParameterValue?.ResolvedObject?.GetPathName()}");
            foreach (var sp in mi.ScalarParameterValues)
                Console.WriteLine($"     scalar   {sp.Name} = {sp.ParameterValue}");
            Console.WriteLine($"     parent = {mi.Parent?.GetPathName()}");
            cur = mi.Parent as UMaterialInterface;
        }
        else if (cur is UMaterial m)
        {
            break;
        }
        else break;
        level++;
    }
    return 0;
}

if (mode == "tex")
{
    var output = Path.GetFullPath(args[2]);
    Directory.CreateDirectory(output);
    foreach (var reference in args.Skip(3))
    {
        try
        {
            var pkg = reference.StartsWith("/Game/") ? "DeltaForce/Content/" + reference[6..] : reference;
            var tex = provider.LoadPackageObject<UTexture>(pkg.Split('.')[0]);
            var bitmap = tex.Decode(4096) ?? throw new InvalidOperationException("decode returned null");
            var bytes = bitmap.Encode(ETextureFormat.Png, false, out var ext);
            var file = Path.Combine(output, tex.Name + ext);
            File.WriteAllBytes(file, bytes);
            Console.WriteLine($"{tex.Name}: {bitmap.Width}x{bitmap.Height} -> {file}");
        }
        catch (Exception ex) { Console.WriteLine($"{reference}: FAILED {ex.Message}"); }
    }
    return 0;
}

Console.WriteLine("unknown mode");
return 1;

static byte[] ToBytes(float[] v)
{
    var b = new byte[v.Length * 4];
    Buffer.BlockCopy(v, 0, b, 0, b.Length);
    return b;
}

static byte[] ToU32(uint[] v)
{
    var b = new byte[v.Length * 4];
    Buffer.BlockCopy(v, 0, b, 0, b.Length);
    return b;
}

static string Describe(object? v, int depth = 0)
{
    if (v is null) return "null";
    if (depth > 3) return v.GetType().Name;
    switch (v)
    {
        case string s: return "\"" + s + "\"";
        case Array arr:
        {
            var parts = arr.Cast<object?>().Take(24).Select(x => Describe(x, depth + 1));
            var tail = arr.Length > 24 ? $", ... ({arr.Length})" : "";
            return "[" + string.Join(", ", parts) + tail + "]";
        }
        case System.Collections.IDictionary d:
        {
            var parts = new List<string>();
            var n = 0;
            foreach (System.Collections.DictionaryEntry kv in d)
            {
                if (n++ >= 16) { parts.Add("..."); break; }
                parts.Add($"{kv.Key}={Describe(kv.Value, depth + 1)}");
            }
            return "{" + string.Join(", ", parts) + "}";
        }
        case CUE4Parse.UE4.Objects.UObject.FPackageIndex idx:
            return idx.ResolvedObject?.GetPathName() ?? $"index({idx.Index})";
    }
    var t = v.GetType();
    var fields = t.GetFields(System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Instance);
    if (fields.Length is > 0 and <= 8)
        return t.Name + "(" + string.Join(", ", fields.Select(f => $"{f.Name}:{Describe(f.GetValue(v), depth + 1)}")) + ")";
    return v.ToString() ?? t.Name;
}


/// <summary>Raw payload carrier for exports whose class has no CUE4Parse reader.</summary>
public class UBinaryBlob : CUE4Parse.UE4.Assets.Exports.UObject
{
    public byte[]? Data;

    public override void Deserialize(CUE4Parse.UE4.Assets.Readers.FAssetArchive Ar, long validPos)
    {
        // Take the whole export body, not just what base parsing leaves behind:
        // these assets carry no tagged properties, so the generic reader walks
        // straight over the payload as if it were an empty property list.
        var start = Ar.Position;
        var length = (int)(validPos - start);
        if (length > 0) Data = Ar.ReadBytesAt(start, length);
        base.Deserialize(Ar, validPos);
    }
}
