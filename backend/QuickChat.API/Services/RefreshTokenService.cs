using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;
using QuickChat.API.Data;
using QuickChat.API.Models;

namespace QuickChat.API.Services;

public interface IRefreshTokenService
{
    Task<string> IssueAsync(Guid userId, CancellationToken ct = default);
    Task<(User User, string AccessToken, string RefreshToken)?> RotateAsync(string refreshToken, CancellationToken ct = default);
    Task RevokeAsync(string refreshToken, CancellationToken ct = default);
    Task RevokeAllForUserAsync(Guid userId, CancellationToken ct = default);
}

public class RefreshTokenService : IRefreshTokenService
{
    private readonly QuickChatDbContext _db;
    private readonly IJwtTokenService _jwt;
    private readonly IConfiguration _config;
    private readonly ILogger<RefreshTokenService> _logger;

    public RefreshTokenService(
        QuickChatDbContext db,
        IJwtTokenService jwt,
        IConfiguration config,
        ILogger<RefreshTokenService> logger)
    {
        _db = db;
        _jwt = jwt;
        _config = config;
        _logger = logger;
    }

    public async Task<string> IssueAsync(Guid userId, CancellationToken ct = default)
    {
        var days = int.Parse(_config["JwtSettings:RefreshExpirationDays"] ?? "30");
        var plain = Convert.ToBase64String(RandomNumberGenerator.GetBytes(48));
        var hash = Hash(plain);

        _db.RefreshTokens.Add(new RefreshToken
        {
            Id = Guid.NewGuid(),
            UserId = userId,
            TokenHash = hash,
            CreatedAt = DateTime.UtcNow,
            ExpiresAt = DateTime.UtcNow.AddDays(days)
        });
        await _db.SaveChangesAsync(ct);
        return plain;
    }

    public async Task<(User User, string AccessToken, string RefreshToken)?> RotateAsync(
        string refreshToken,
        CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(refreshToken)) return null;
        var hash = Hash(refreshToken);

        var existing = await _db.RefreshTokens
            .Include(t => t.User)
            .FirstOrDefaultAsync(t => t.TokenHash == hash, ct);

        if (existing == null || !existing.IsActive)
        {
            // Reuse of revoked token → revoke family (theft detection lite)
            if (existing?.RevokedAt != null)
            {
                await RevokeAllForUserAsync(existing.UserId, ct);
                _logger.LogWarning("Refresh token reuse detected for user {UserId}; revoked all sessions", existing.UserId);
            }
            return null;
        }

        var newPlain = Convert.ToBase64String(RandomNumberGenerator.GetBytes(48));
        var newHash = Hash(newPlain);
        var days = int.Parse(_config["JwtSettings:RefreshExpirationDays"] ?? "30");

        existing.RevokedAt = DateTime.UtcNow;
        existing.ReplacedByTokenHash = newHash;

        _db.RefreshTokens.Add(new RefreshToken
        {
            Id = Guid.NewGuid(),
            UserId = existing.UserId,
            TokenHash = newHash,
            CreatedAt = DateTime.UtcNow,
            ExpiresAt = DateTime.UtcNow.AddDays(days)
        });

        existing.User.LastSeenAt = DateTime.UtcNow;
        await _db.SaveChangesAsync(ct);

        var access = _jwt.GenerateToken(existing.User);
        return (existing.User, access, newPlain);
    }

    public async Task RevokeAsync(string refreshToken, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(refreshToken)) return;
        var hash = Hash(refreshToken);
        var existing = await _db.RefreshTokens.FirstOrDefaultAsync(t => t.TokenHash == hash, ct);
        if (existing == null || existing.RevokedAt != null) return;
        existing.RevokedAt = DateTime.UtcNow;
        await _db.SaveChangesAsync(ct);
    }

    public async Task RevokeAllForUserAsync(Guid userId, CancellationToken ct = default)
    {
        var active = await _db.RefreshTokens
            .Where(t => t.UserId == userId && t.RevokedAt == null)
            .ToListAsync(ct);
        var now = DateTime.UtcNow;
        foreach (var t in active) t.RevokedAt = now;
        await _db.SaveChangesAsync(ct);
    }

    private static string Hash(string plain)
    {
        var bytes = SHA256.HashData(Encoding.UTF8.GetBytes(plain));
        return Convert.ToHexString(bytes).ToLowerInvariant();
    }
}
