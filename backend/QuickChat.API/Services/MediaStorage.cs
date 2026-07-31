namespace QuickChat.API.Services;

/// <summary>
/// Object-storage abstraction. Local disk today; S3/R2/Azure Blob can implement later (Media:Provider).
/// </summary>
public interface IMediaStorage
{
    /// <summary>Persists bytes; <paramref name="storedFileName"/> is the opaque name only (no path).</summary>
    Task SaveAsync(string storedFileName, Stream content, CancellationToken ct = default);

    /// <summary>Opens a read stream, or null if missing. Caller disposes the stream.</summary>
    Task<Stream?> OpenReadAsync(string storedFileName, CancellationToken ct = default);

    Task DeleteAsync(string storedFileName, CancellationToken ct = default);

    bool Exists(string storedFileName);

    /// <summary>True if the storage root is writable (health probe).</summary>
    bool ProbeWritable();
}

/// <summary>
/// Private local disk under App_Data/media (not wwwroot). Falls back to legacy wwwroot/uploads for reads.
/// </summary>
public class LocalMediaStorage : IMediaStorage
{
    private readonly string _root;
    private readonly string _legacyRoot;

    public LocalMediaStorage(IWebHostEnvironment env, IConfiguration config)
    {
        var configured = config["Media:LocalRoot"];
        _root = string.IsNullOrWhiteSpace(configured)
            ? Path.Combine(env.ContentRootPath, "App_Data", "media")
            : Path.GetFullPath(configured);
        _legacyRoot = Path.Combine(env.ContentRootPath, "wwwroot", "uploads");
        Directory.CreateDirectory(_root);
    }

    public async Task SaveAsync(string storedFileName, Stream content, CancellationToken ct = default)
    {
        var name = SafeFileName(storedFileName);
        var path = Path.Combine(_root, name);
        await using var fs = new FileStream(path, FileMode.Create, FileAccess.Write, FileShare.None);
        await content.CopyToAsync(fs, ct);
    }

    public Task<Stream?> OpenReadAsync(string storedFileName, CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();
        var name = SafeFileName(storedFileName);
        var primary = Path.Combine(_root, name);
        if (File.Exists(primary))
            return Task.FromResult<Stream?>(new FileStream(primary, FileMode.Open, FileAccess.Read, FileShare.Read));

        var legacy = Path.Combine(_legacyRoot, name);
        if (File.Exists(legacy))
            return Task.FromResult<Stream?>(new FileStream(legacy, FileMode.Open, FileAccess.Read, FileShare.Read));

        return Task.FromResult<Stream?>(null);
    }

    public Task DeleteAsync(string storedFileName, CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();
        var name = SafeFileName(storedFileName);
        TryDelete(Path.Combine(_root, name));
        TryDelete(Path.Combine(_legacyRoot, name));
        return Task.CompletedTask;
    }

    public bool Exists(string storedFileName)
    {
        var name = SafeFileName(storedFileName);
        return File.Exists(Path.Combine(_root, name)) || File.Exists(Path.Combine(_legacyRoot, name));
    }

    public bool ProbeWritable()
    {
        try
        {
            Directory.CreateDirectory(_root);
            var probe = Path.Combine(_root, $".health_{Guid.NewGuid():N}");
            File.WriteAllText(probe, "ok");
            File.Delete(probe);
            return true;
        }
        catch
        {
            return false;
        }
    }

    private static void TryDelete(string path)
    {
        try
        {
            if (File.Exists(path)) File.Delete(path);
        }
        catch
        {
            /* best-effort */
        }
    }

    internal static string SafeFileName(string storedFileName)
    {
        var name = Path.GetFileName(storedFileName?.Trim() ?? "");
        if (string.IsNullOrWhiteSpace(name) || name.Contains("..", StringComparison.Ordinal))
            throw new InvalidOperationException("Invalid media file name");
        return name;
    }
}
