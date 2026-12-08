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
var version = new VersionContainer(EGame.GAME_DeltaForce,
    optionOverrides: new Dictionary<string, bool> { ["DeltaForce.GeometryOnly"] = true });
using var provider = new DefaultFileProvider(Path.Combine(root, "unpacked", "DeltaForce"),
    SearchOption.AllDirectories, version, StringComparer.OrdinalIgnoreCase);
provider.Initialize();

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
