using System.Security.Cryptography;
using System.Text;

namespace QuickChat.API.Services;

/// <summary>
/// Time-limited HMAC download URLs for local (and future object-storage) media.
/// Clients load via GET /api/media/{file}?exp=&amp;sig= without Bearer headers (RN Image-friendly).
/// </summary>
public interface IMediaUrlSigner
{
    /// <summary>Canonical DB key, e.g. /uploads/{guid}.ext — strips query /api/media prefixes.</summary>
    string? ToStorageKey(string? url);

    /// <summary>Opaque file name from a storage key or any media URL.</summary>
    string? GetFileName(string? url);

    /// <summary>Relative signed path: /api/media/{file}?exp=…&amp;sig=…</summary>
    string? ToDownloadUrl(string? storedOrAnyUrl, TimeSpan? ttl = null);

    bool TryValidate(string fileName, long expUnix, string? signature);
}

public class MediaUrlSigner : IMediaUrlSigner
{
    private readonly byte[] _key;
    private readonly TimeSpan _defaultTtl;

    public MediaUrlSigner(IConfiguration config)
    {
        var signingKey = config["Media:SigningKey"];
        if (string.IsNullOrWhiteSpace(signingKey))
            signingKey = config["JwtSettings:SecretKey"];
        if (string.IsNullOrWhiteSpace(signingKey) || signingKey.Length < 16)
            throw new InvalidOperationException(
                "Media signing requires Media:SigningKey or JwtSettings:SecretKey (≥16 chars).");

        _key = Encoding.UTF8.GetBytes(signingKey);
        var minutes = 60;
        if (int.TryParse(config["Media:SignedUrlTtlMinutes"], out var m) && m > 0)
            minutes = Math.Clamp(m, 1, 24 * 60);
        _defaultTtl = TimeSpan.FromMinutes(minutes);
    }

    public string? ToStorageKey(string? url)
    {
        if (string.IsNullOrWhiteSpace(url)) return null;
        url = url.Trim();

        // Strip query (signed URLs)
        var q = url.IndexOf('?', StringComparison.Ordinal);
        if (q >= 0) url = url[..q];

        if (Uri.TryCreate(url, UriKind.Absolute, out var abs))
            url = abs.AbsolutePath;

        url = url.Trim();
        if (url.StartsWith("/api/media/", StringComparison.OrdinalIgnoreCase))
        {
            var file = Path.GetFileName(url);
            return string.IsNullOrWhiteSpace(file) ? null : $"/uploads/{file}";
        }

        if (url.StartsWith("/uploads/", StringComparison.OrdinalIgnoreCase))
            return url;

        if (url.StartsWith("/media/", StringComparison.OrdinalIgnoreCase))
        {
            var file = Path.GetFileName(url);
            return string.IsNullOrWhiteSpace(file) ? null : $"/uploads/{file}";
        }

        // Bare filename
        if (!url.Contains('/') && !url.Contains('\\'))
            return $"/uploads/{Path.GetFileName(url)}";

        return null;
    }

    public string? GetFileName(string? url)
    {
        var key = ToStorageKey(url);
        if (key == null) return null;
        var name = Path.GetFileName(key);
        return string.IsNullOrWhiteSpace(name) ? null : name;
    }

    public string? ToDownloadUrl(string? storedOrAnyUrl, TimeSpan? ttl = null)
    {
        var fileName = GetFileName(storedOrAnyUrl);
        if (fileName == null) return null;

        var exp = DateTimeOffset.UtcNow.Add(ttl ?? _defaultTtl).ToUnixTimeSeconds();
        var sig = Sign(fileName, exp);
        return $"/api/media/{Uri.EscapeDataString(fileName)}?exp={exp}&sig={Uri.EscapeDataString(sig)}";
    }

    public bool TryValidate(string fileName, long expUnix, string? signature)
    {
        if (string.IsNullOrWhiteSpace(fileName) || string.IsNullOrWhiteSpace(signature))
            return false;

        fileName = Path.GetFileName(fileName);
        if (string.IsNullOrWhiteSpace(fileName)) return false;

        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        if (expUnix < now) return false;
        // Reject absurdly long-lived tokens (clock skew / misuse)
        if (expUnix > now + (long)TimeSpan.FromDays(2).TotalSeconds) return false;

        var expected = Sign(fileName, expUnix);
        var provided = signature.Trim();
        if (expected.Length != provided.Length) return false;
        return CryptographicOperations.FixedTimeEquals(
            Encoding.UTF8.GetBytes(expected),
            Encoding.UTF8.GetBytes(provided));
    }

    private string Sign(string fileName, long expUnix)
    {
        var payload = $"{fileName}\n{expUnix}";
        var hash = HMACSHA256.HashData(_key, Encoding.UTF8.GetBytes(payload));
        return Convert.ToHexString(hash).ToLowerInvariant();
    }
}
