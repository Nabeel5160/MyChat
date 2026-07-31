using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;
using QuickChat.API.Data;
using QuickChat.API.Models;

namespace QuickChat.API.Services;

public interface ISafetyService
{
    Task<bool> IsBlockedEitherWayAsync(Guid userA, Guid userB, CancellationToken ct = default);
    Task<bool> BlockAsync(Guid blockerId, Guid blockedUserId, CancellationToken ct = default);
    Task<bool> UnblockAsync(Guid blockerId, Guid blockedUserId, CancellationToken ct = default);
    Task<List<Guid>> GetBlockedUserIdsAsync(Guid blockerId, CancellationToken ct = default);
    Task<(bool Success, string Message)> ReportAsync(
        Guid reporterId, Guid reportedUserId, string reason, string? details, Guid? messageId, CancellationToken ct = default);
    Task<(bool Success, string Message)> DeleteAccountAsync(Guid userId, CancellationToken ct = default);
    Task<List<object>> ListRecentReportsAsync(int take = 50, CancellationToken ct = default);
    Task<(bool Success, string Message)> SetBannedAsync(Guid userId, bool banned, CancellationToken ct = default);
}

public class SafetyService : ISafetyService
{
    private readonly QuickChatDbContext _db;
    private readonly IRefreshTokenService _refresh;
    private readonly ILogger<SafetyService> _logger;

    public SafetyService(QuickChatDbContext db, IRefreshTokenService refresh, ILogger<SafetyService> logger)
    {
        _db = db;
        _refresh = refresh;
        _logger = logger;
    }

    public async Task<bool> IsBlockedEitherWayAsync(Guid userA, Guid userB, CancellationToken ct = default)
    {
        if (userA == userB) return false;
        return await _db.UserBlocks.AnyAsync(b =>
            (b.BlockerId == userA && b.BlockedUserId == userB) ||
            (b.BlockerId == userB && b.BlockedUserId == userA), ct);
    }

    public async Task<bool> BlockAsync(Guid blockerId, Guid blockedUserId, CancellationToken ct = default)
    {
        if (blockerId == blockedUserId) return false;
        if (!await _db.Users.AnyAsync(u => u.Id == blockedUserId && u.DeletedAt == null, ct))
            return false;

        var exists = await _db.UserBlocks.AnyAsync(
            b => b.BlockerId == blockerId && b.BlockedUserId == blockedUserId, ct);
        if (exists) return true;

        _db.UserBlocks.Add(new UserBlock
        {
            Id = Guid.NewGuid(),
            BlockerId = blockerId,
            BlockedUserId = blockedUserId,
            CreatedAt = DateTime.UtcNow
        });

        // Drop mutual contact rows so status/search stay consistent
        var contacts = await _db.Contacts
            .Where(c =>
                (c.UserId == blockerId && c.ContactUserId == blockedUserId) ||
                (c.UserId == blockedUserId && c.ContactUserId == blockerId))
            .ToListAsync(ct);
        if (contacts.Count > 0) _db.Contacts.RemoveRange(contacts);

        await _db.SaveChangesAsync(ct);
        return true;
    }

    public async Task<bool> UnblockAsync(Guid blockerId, Guid blockedUserId, CancellationToken ct = default)
    {
        var row = await _db.UserBlocks
            .FirstOrDefaultAsync(b => b.BlockerId == blockerId && b.BlockedUserId == blockedUserId, ct);
        if (row == null) return false;
        _db.UserBlocks.Remove(row);
        await _db.SaveChangesAsync(ct);
        return true;
    }

    public async Task<List<Guid>> GetBlockedUserIdsAsync(Guid blockerId, CancellationToken ct = default)
    {
        return await _db.UserBlocks
            .Where(b => b.BlockerId == blockerId)
            .Select(b => b.BlockedUserId)
            .ToListAsync(ct);
    }

    public async Task<(bool Success, string Message)> ReportAsync(
        Guid reporterId, Guid reportedUserId, string reason, string? details, Guid? messageId, CancellationToken ct = default)
    {
        if (reporterId == reportedUserId)
            return (false, "Cannot report yourself");
        if (string.IsNullOrWhiteSpace(reason) || reason.Trim().Length < 3)
            return (false, "Reason is required");
        if (!await _db.Users.AnyAsync(u => u.Id == reportedUserId && u.DeletedAt == null, ct))
            return (false, "User not found");

        // Rate: max 10 reports / day
        var dayAgo = DateTime.UtcNow.AddDays(-1);
        var recent = await _db.UserReports.CountAsync(r => r.ReporterId == reporterId && r.CreatedAt >= dayAgo, ct);
        if (recent >= 10)
            return (false, "Too many reports. Try again later.");

        _db.UserReports.Add(new UserReport
        {
            Id = Guid.NewGuid(),
            ReporterId = reporterId,
            ReportedUserId = reportedUserId,
            MessageId = messageId,
            Reason = reason.Trim()[..Math.Min(reason.Trim().Length, 500)],
            Details = string.IsNullOrWhiteSpace(details) ? null : details.Trim()[..Math.Min(details.Trim().Length, 2000)],
            CreatedAt = DateTime.UtcNow
        });
        await _db.SaveChangesAsync(ct);
        _logger.LogInformation("User report filed by {Reporter} against {Reported}", reporterId, reportedUserId);
        return (true, "Report submitted. Thank you.");
    }

    public async Task<(bool Success, string Message)> DeleteAccountAsync(Guid userId, CancellationToken ct = default)
    {
        var user = await _db.Users.FirstOrDefaultAsync(u => u.Id == userId, ct);
        if (user == null) return (false, "User not found");
        if (user.DeletedAt != null) return (true, "Account already deleted");

        await _refresh.RevokeAllForUserAsync(userId, ct);

        var devices = await _db.Devices.Where(d => d.UserId == userId).ToListAsync(ct);
        foreach (var d in devices)
        {
            d.IsActive = false;
            d.PushToken = null;
        }

        // Scrub PII; keep row for FK integrity of historical ciphertext
        var tombstone = $"deleted_{userId:N}"[..20];
        user.PhoneNumber = tombstone;
        user.FullName = "Deleted User";
        user.ProfilePictureUrl = null;
        user.Status = null;
        user.DeviceToken = null;
        user.PasswordHash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(Guid.NewGuid().ToString())));
        user.IsPhoneVerified = false;
        user.IsOnline = false;
        user.DeletedAt = DateTime.UtcNow;
        user.UpdatedAt = DateTime.UtcNow;

        // Remove own status + contacts + blocks as blocker
        var statuses = await _db.StatusUpdates.Where(s => s.UserId == userId).ToListAsync(ct);
        _db.StatusUpdates.RemoveRange(statuses);

        var contacts = await _db.Contacts
            .Where(c => c.UserId == userId || c.ContactUserId == userId)
            .ToListAsync(ct);
        _db.Contacts.RemoveRange(contacts);

        var blocks = await _db.UserBlocks
            .Where(b => b.BlockerId == userId || b.BlockedUserId == userId)
            .ToListAsync(ct);
        _db.UserBlocks.RemoveRange(blocks);

        await _db.SaveChangesAsync(ct);
        _logger.LogInformation("Account soft-deleted {UserId}", userId);
        return (true, "Account deleted");
    }

    public async Task<List<object>> ListRecentReportsAsync(int take = 50, CancellationToken ct = default)
    {
        take = Math.Clamp(take, 1, 200);
        var rows = await _db.UserReports
            .AsNoTracking()
            .OrderByDescending(r => r.CreatedAt)
            .Take(take)
            .Select(r => new
            {
                r.Id,
                r.ReporterId,
                r.ReportedUserId,
                r.Reason,
                r.Details,
                r.MessageId,
                r.CreatedAt
            })
            .ToListAsync(ct);
        return rows.Cast<object>().ToList();
    }

    public async Task<(bool Success, string Message)> SetBannedAsync(Guid userId, bool banned, CancellationToken ct = default)
    {
        var user = await _db.Users.FirstOrDefaultAsync(u => u.Id == userId && u.DeletedAt == null, ct);
        if (user == null) return (false, "User not found");
        user.IsBanned = banned;
        user.UpdatedAt = DateTime.UtcNow;
        if (banned)
            await _refresh.RevokeAllForUserAsync(userId, ct);
        await _db.SaveChangesAsync(ct);
        _logger.LogInformation("User {UserId} ban={Banned}", userId, banned);
        return (true, banned ? "User banned" : "User unbanned");
    }
}
