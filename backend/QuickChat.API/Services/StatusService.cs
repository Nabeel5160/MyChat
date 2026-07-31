using Microsoft.EntityFrameworkCore;
using QuickChat.API.Data;
using QuickChat.API.DTOs;
using QuickChat.API.Models;

namespace QuickChat.API.Services;

public interface IStatusService
{
    Task<StatusUpdateDto?> CreateAsync(Guid userId, CreateStatusRequest request);
    Task<StatusFeedResponse> GetFeedAsync(Guid userId);
    Task<List<StatusUpdateDto>> GetMineAsync(Guid userId);
    Task<bool> DeleteAsync(Guid userId, Guid statusId);
    Task CleanupExpiredAsync(CancellationToken ct = default);
}

public class StatusService : IStatusService
{
    private readonly QuickChatDbContext _db;
    private readonly IMediaStorage _storage;
    private readonly IMediaUrlSigner _signer;
    private readonly ISafetyService _safety;
    private readonly ILogger<StatusService> _logger;
    private static readonly TimeSpan Lifetime = TimeSpan.FromHours(24);

    public StatusService(
        QuickChatDbContext db,
        IMediaStorage storage,
        IMediaUrlSigner signer,
        ISafetyService safety,
        ILogger<StatusService> logger)
    {
        _db = db;
        _storage = storage;
        _signer = signer;
        _safety = safety;
        _logger = logger;
    }

    public async Task<StatusUpdateDto?> CreateAsync(Guid userId, CreateStatusRequest request)
    {
        if (string.IsNullOrWhiteSpace(request.MediaUrl))
            return null;

        var url = request.MediaUrl.Trim();
        // Accept absolute, signed /api/media, or relative /uploads; store stable key.
        var relative = _signer.ToStorageKey(url);
        if (relative == null)
            return null;

        var mime = string.IsNullOrWhiteSpace(request.MimeType) ? "image/jpeg" : request.MimeType.Trim();
        if (mime.Equals("image/jpg", StringComparison.OrdinalIgnoreCase))
            mime = "image/jpeg";
        if (mime.Equals("application/octet-stream", StringComparison.OrdinalIgnoreCase))
        {
            var lower = relative.ToLowerInvariant();
            if (lower.EndsWith(".png")) mime = "image/png";
            else if (lower.EndsWith(".webp")) mime = "image/webp";
            else if (lower.EndsWith(".gif")) mime = "image/gif";
            else if (lower.EndsWith(".heic") || lower.EndsWith(".heif")) mime = "image/heic";
            else if (lower.EndsWith(".jpg") || lower.EndsWith(".jpeg") || lower.Contains("/uploads/"))
                mime = "image/jpeg";
        }
        if (!mime.StartsWith("image/", StringComparison.OrdinalIgnoreCase))
            return null;

        var caption = string.IsNullOrWhiteSpace(request.Caption)
            ? null
            : request.Caption.Trim();
        if (caption != null && caption.Length > 140)
            caption = caption[..140];

        var now = DateTime.UtcNow;
        var entity = new StatusUpdate
        {
            Id = Guid.NewGuid(),
            UserId = userId,
            MediaUrl = relative,
            MimeType = mime,
            Caption = caption,
            CreatedAt = now,
            ExpiresAt = now + Lifetime
        };

        _db.StatusUpdates.Add(entity);
        await _db.SaveChangesAsync();
        return Map(entity);
    }

    public async Task<StatusFeedResponse> GetFeedAsync(Guid userId)
    {
        var now = DateTime.UtcNow;
        // People I added
        var outgoing = await _db.Contacts
            .Where(c => c.UserId == userId)
            .Select(c => c.ContactUserId)
            .ToListAsync();
        // People who added me (one-way contact from their side still surfaces their status)
        var incoming = await _db.Contacts
            .Where(c => c.ContactUserId == userId)
            .Select(c => c.UserId)
            .ToListAsync();
        // Direct-chat peers (messaging without an explicit contact row)
        var myConversationIds = await _db.ConversationParticipants
            .Where(p => p.UserId == userId)
            .Select(p => p.ConversationId)
            .ToListAsync();
        var chatPeers = myConversationIds.Count == 0
            ? new List<Guid>()
            : await _db.ConversationParticipants
                .Where(p => myConversationIds.Contains(p.ConversationId) && p.UserId != userId)
                .Select(p => p.UserId)
                .Distinct()
                .ToListAsync();

        var authorIds = outgoing
            .Concat(incoming)
            .Concat(chatPeers)
            .Append(userId)
            .Distinct()
            .ToList();
        var blocked = await _safety.GetBlockedUserIdsAsync(userId);
        // Also hide authors who blocked me
        var blockedBy = await _db.UserBlocks
            .Where(b => b.BlockedUserId == userId)
            .Select(b => b.BlockerId)
            .ToListAsync();
        var hide = blocked.Concat(blockedBy).ToHashSet();
        authorIds = authorIds.Where(id => id == userId || !hide.Contains(id)).ToList();

        // Filter expiry in memory — SQLite DateTime Kind/format can break ExpiresAt > now in SQL.
        var rows = await _db.StatusUpdates
            .AsNoTracking()
            .Include(s => s.User)
            .Where(s => authorIds.Contains(s.UserId))
            .OrderByDescending(s => s.CreatedAt)
            .ToListAsync();

        var updates = rows
            .Where(s => DateTime.SpecifyKind(s.ExpiresAt, DateTimeKind.Utc) > now)
            .ToList();

        var authors = updates
            .GroupBy(s => s.UserId)
            .Select(g =>
            {
                var user = g.First().User;
                return new StatusAuthorDto
                {
                    UserId = g.Key,
                    FullName = user?.FullName ?? "",
                    ProfilePictureUrl = _signer.ToDownloadUrl(user?.ProfilePictureUrl) ?? user?.ProfilePictureUrl,
                    Updates = g.OrderBy(s => s.CreatedAt).Select(Map).ToList()
                };
            })
            .OrderByDescending(a => a.UserId == userId)
            .ThenBy(a => a.FullName)
            .ToList();

        return new StatusFeedResponse { Authors = authors };
    }

    public async Task<List<StatusUpdateDto>> GetMineAsync(Guid userId)
    {
        var now = DateTime.UtcNow;
        var list = await _db.StatusUpdates
            .AsNoTracking()
            .Where(s => s.UserId == userId)
            .OrderBy(s => s.CreatedAt)
            .ToListAsync();
        return list
            .Where(s => DateTime.SpecifyKind(s.ExpiresAt, DateTimeKind.Utc) > now)
            .Select(Map)
            .ToList();
    }

    public async Task<bool> DeleteAsync(Guid userId, Guid statusId)
    {
        var entity = await _db.StatusUpdates.FirstOrDefaultAsync(s => s.Id == statusId);
        if (entity == null || entity.UserId != userId)
            return false;

        var mediaUrl = entity.MediaUrl;
        _db.StatusUpdates.Remove(entity);
        await _db.SaveChangesAsync();
        await TryDeleteMediaFileAsync(mediaUrl);
        return true;
    }

    public async Task CleanupExpiredAsync(CancellationToken ct = default)
    {
        var now = DateTime.UtcNow;
        var all = await _db.StatusUpdates.ToListAsync(ct);
        var expired = all
            .Where(s => DateTime.SpecifyKind(s.ExpiresAt, DateTimeKind.Utc) <= now)
            .ToList();

        if (expired.Count == 0) return;

        var urls = expired.Select(s => s.MediaUrl).Distinct().ToList();
        _db.StatusUpdates.RemoveRange(expired);
        await _db.SaveChangesAsync(ct);

        foreach (var url in urls)
            await TryDeleteMediaFileAsync(url);

        _logger.LogInformation("Cleaned up {Count} expired status updates", expired.Count);
    }

    private async Task TryDeleteMediaFileAsync(string mediaUrl)
    {
        try
        {
            var fileName = _signer.GetFileName(mediaUrl);
            if (string.IsNullOrWhiteSpace(fileName)) return;

            var stillReferenced =
                _db.StatusUpdates.Any(s => s.MediaUrl.Contains(fileName))
                || _db.Messages.Any(m => m.MediaUrl != null && m.MediaUrl.Contains(fileName));
            if (stillReferenced) return;

            await _storage.DeleteAsync(fileName);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to delete status media {Url}", mediaUrl);
        }
    }

    private StatusUpdateDto Map(StatusUpdate s) => new()
    {
        Id = s.Id,
        UserId = s.UserId,
        MediaUrl = _signer.ToDownloadUrl(s.MediaUrl) ?? s.MediaUrl,
        MimeType = s.MimeType,
        Caption = s.Caption,
        // SQLite often returns Unspecified Kind — treat as UTC so clients don't mis-parse expiry.
        CreatedAt = DateTime.SpecifyKind(s.CreatedAt, DateTimeKind.Utc),
        ExpiresAt = DateTime.SpecifyKind(s.ExpiresAt, DateTimeKind.Utc)
    };
}
