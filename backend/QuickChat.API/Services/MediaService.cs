namespace QuickChat.API.Services;

public interface IMediaService
{
    Task<MediaUploadResult> SaveAsync(IFormFile file, CancellationToken ct = default);
}

public record MediaUploadResult(string Url, string FileName, string MimeType, long SizeBytes);

public class LocalMediaService : IMediaService
{
    private readonly IMediaStorage _storage;
    private readonly IMediaUrlSigner _signer;

    private static readonly HashSet<string> AllowedMime = new(StringComparer.OrdinalIgnoreCase)
    {
        "image/jpeg", "image/png", "image/gif", "image/webp", "image/heic", "image/heif",
        "audio/mpeg", "audio/mp4", "audio/aac", "audio/wav", "audio/x-m4a", "audio/3gpp", "audio/m4a",
        "application/pdf", "text/plain",
        "application/msword",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/vnd.ms-excel",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "application/vnd.ms-powerpoint",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "application/zip"
        // application/octet-stream intentionally omitted — only allowed for .enc ciphertext below
    };

    private static readonly Dictionary<string, string> ExtToMime = new(StringComparer.OrdinalIgnoreCase)
    {
        [".jpg"] = "image/jpeg",
        [".jpeg"] = "image/jpeg",
        [".png"] = "image/png",
        [".gif"] = "image/gif",
        [".webp"] = "image/webp",
        [".heic"] = "image/heic",
        [".heif"] = "image/heif",
        [".m4a"] = "audio/mp4",
        [".mp3"] = "audio/mpeg",
        [".aac"] = "audio/aac",
        [".wav"] = "audio/wav",
        [".3gp"] = "audio/3gpp",
        [".pdf"] = "application/pdf",
        [".txt"] = "text/plain",
        [".doc"] = "application/msword",
        [".docx"] = "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        [".xls"] = "application/vnd.ms-excel",
        [".xlsx"] = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        [".ppt"] = "application/vnd.ms-powerpoint",
        [".pptx"] = "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        [".zip"] = "application/zip",
    };

    private static readonly HashSet<string> AllowedExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".jpg", ".jpeg", ".png", ".gif", ".webp", ".heic", ".heif",
        ".m4a", ".mp3", ".aac", ".wav", ".3gp",
        ".pdf", ".txt", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".zip",
        ".enc" // E2E encrypted media ciphertext only
    };

    public const long MaxUploadBytes = 25 * 1024 * 1024;

    public LocalMediaService(IMediaStorage storage, IMediaUrlSigner signer)
    {
        _storage = storage;
        _signer = signer;
    }

    public async Task<MediaUploadResult> SaveAsync(IFormFile file, CancellationToken ct = default)
    {
        if (file.Length <= 0) throw new InvalidOperationException("Empty file");
        if (file.Length > MaxUploadBytes) throw new InvalidOperationException("File too large (max 25MB)");

        var ext = Path.GetExtension(file.FileName);
        var mime = string.IsNullOrWhiteSpace(file.ContentType) ? "application/octet-stream" : file.ContentType;

        // Encrypted client uploads (.enc): store as opaque ciphertext only (octet-stream OK).
        var isEncryptedBlob =
            (ext != null && ext.Equals(".enc", StringComparison.OrdinalIgnoreCase)) ||
            (file.FileName?.Contains(".enc", StringComparison.OrdinalIgnoreCase) == true);

        if (isEncryptedBlob)
        {
            mime = "application/octet-stream";
            if (string.IsNullOrWhiteSpace(ext) || !ext.Equals(".enc", StringComparison.OrdinalIgnoreCase))
                ext = ".enc";
        }
        else
        {
            // Prefer extension when picker/browser sends generic octet-stream.
            if ((string.IsNullOrWhiteSpace(mime) || mime.Equals("application/octet-stream", StringComparison.OrdinalIgnoreCase))
                && !string.IsNullOrWhiteSpace(ext)
                && ExtToMime.TryGetValue(ext, out var mapped))
            {
                mime = mapped;
            }

            // Bare octet-stream without a known extension is rejected (zip must be .zip).
            if (mime.Equals("application/octet-stream", StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("Unsupported file type");
        }

        var allowedByMime = isEncryptedBlob
            || AllowedMime.Contains(mime)
            || mime.StartsWith("image/", StringComparison.OrdinalIgnoreCase)
            || mime.StartsWith("audio/", StringComparison.OrdinalIgnoreCase);
        var allowedByExt = !string.IsNullOrWhiteSpace(ext) && AllowedExtensions.Contains(ext);

        if (!allowedByMime && !allowedByExt)
            throw new InvalidOperationException("Unsupported file type");

        // Non-encrypted: require allowlisted extension (blocks spoofed zip via odd names).
        if (!isEncryptedBlob && !allowedByExt)
            throw new InvalidOperationException("Unsupported file type");

        if (string.IsNullOrWhiteSpace(ext))
            ext = mime.StartsWith("image/", StringComparison.OrdinalIgnoreCase) ? ".jpg"
                : mime.StartsWith("audio/", StringComparison.OrdinalIgnoreCase) ? ".m4a"
                : ".bin";

        // Opaque stored name — never echo original filename into the public URL.
        var storedName = $"{Guid.NewGuid():N}{ext}";
        await using (var stream = file.OpenReadStream())
        {
            await _storage.SaveAsync(storedName, stream, ct);
        }

        // Stable key for DB; client-facing Url is a time-limited signed download path.
        var storageKey = $"/uploads/{storedName}";
        var downloadUrl = _signer.ToDownloadUrl(storageKey)
            ?? throw new InvalidOperationException("Failed to sign media URL");

        return new MediaUploadResult(
            downloadUrl,
            isEncryptedBlob ? storedName : (file.FileName ?? storedName),
            mime,
            file.Length);
    }
}
