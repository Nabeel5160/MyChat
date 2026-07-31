using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QuickChat.API.Data;
using QuickChat.API.DTOs;
using QuickChat.API.Models;

namespace QuickChat.API.Services;

public record DeviceRegistrationResult(
    Device Device,
    bool IsNewDevice,
    int OtherActiveDevices,
    bool WarnReplaceIdentity);

public interface IKeysService
{
    Task<DeviceRegistrationResult> RegisterOrUpdateDeviceAsync(Guid userId, RegisterDeviceKeysRequest request);
    Task UploadOneTimePreKeysAsync(Guid userId, UploadOneTimePreKeysRequest request);
    Task<UserDevicesResponse> GetUserDeviceBundlesAsync(Guid userId, Guid? excludeUserId = null, bool consumeOneTimePreKey = true);
    Task<List<DeviceStatusDto>> GetMyDevicesAsync(Guid userId, string? currentClientDeviceId = null);
    Task<bool> UserHasActiveKeysAsync(Guid userId);
    Task<int> CountActiveDevicesAsync(Guid userId);
    Task SetDevicePushTokenAsync(Guid userId, string clientDeviceId, string pushToken);
    Task<bool> RevokeDeviceAsync(Guid userId, string clientDeviceId, string? currentClientDeviceId);
    Task<CreateDeviceLinkResponse> CreateDeviceLinkAsync(Guid userId, string createdByClientDeviceId);
    Task ClaimDeviceLinkAsync(Guid userId, string code, string claimingClientDeviceId);
}

public class KeysService : IKeysService
{
    private readonly QuickChatDbContext _context;
    private readonly ILogger<KeysService> _logger;

    public KeysService(QuickChatDbContext context, ILogger<KeysService> logger)
    {
        _context = context;
        _logger = logger;
    }

    public async Task<DeviceRegistrationResult> RegisterOrUpdateDeviceAsync(Guid userId, RegisterDeviceKeysRequest request)
    {
        if (string.IsNullOrWhiteSpace(request.ClientDeviceId))
            throw new ArgumentException("ClientDeviceId required");
        if (string.IsNullOrWhiteSpace(request.IdentityKeyPublic) ||
            string.IsNullOrWhiteSpace(request.SignedPreKeyPublic) ||
            string.IsNullOrWhiteSpace(request.SignedPreKeySignature))
            throw new ArgumentException("Identity and signed prekey required");

        var clientId = request.ClientDeviceId.Trim();
        var otherActive = await _context.Devices
            .CountAsync(d => d.UserId == userId && d.IsActive && d.ClientDeviceId != clientId);

        var device = await _context.Devices
            .Include(d => d.OneTimePreKeys)
            .FirstOrDefaultAsync(d => d.UserId == userId && d.ClientDeviceId == clientId);

        var isNew = device == null;
        string? previousIdentity = device?.IdentityKeyPublic;

        if (device == null)
        {
            device = new Device
            {
                Id = Guid.NewGuid(),
                UserId = userId,
                ClientDeviceId = clientId,
                CreatedAt = DateTime.UtcNow,
                // First device on the account is auto-linked.
                LinkedAt = otherActive == 0 ? DateTime.UtcNow : null
            };
            _context.Devices.Add(device);
        }

        device.DeviceName = string.IsNullOrWhiteSpace(request.DeviceName) ? device.DeviceName : request.DeviceName.Trim();
        device.RegistrationId = request.RegistrationId;
        device.IdentityKeyPublic = request.IdentityKeyPublic.Trim();
        device.SignedPreKeyId = request.SignedPreKeyId;
        device.SignedPreKeyPublic = request.SignedPreKeyPublic.Trim();
        device.SignedPreKeySignature = request.SignedPreKeySignature.Trim();
        device.IsActive = true;
        device.LastSeenAt = DateTime.UtcNow;

        if (request.OneTimePreKeys?.Count > 0)
            await AddOneTimePreKeysAsync(device, request.OneTimePreKeys);

        await _context.SaveChangesAsync();

        var identityChanged = !string.IsNullOrEmpty(previousIdentity) &&
                              !string.Equals(previousIdentity, device.IdentityKeyPublic, StringComparison.Ordinal);
        var warn = (isNew && otherActive > 0) || identityChanged;

        _logger.LogInformation(
            "Registered device {DeviceId} for user {UserId} (new={IsNew}, otherActive={Other}, warnReplace={Warn})",
            device.ClientDeviceId, userId, isNew, otherActive, warn);

        return new DeviceRegistrationResult(device, isNew, otherActive, warn);
    }

    public async Task UploadOneTimePreKeysAsync(Guid userId, UploadOneTimePreKeysRequest request)
    {
        var device = await _context.Devices
            .FirstOrDefaultAsync(d => d.UserId == userId && d.ClientDeviceId == request.ClientDeviceId && d.IsActive);
        if (device == null)
            throw new InvalidOperationException("Device not found");

        await AddOneTimePreKeysAsync(device, request.OneTimePreKeys ?? new());
        device.LastSeenAt = DateTime.UtcNow;
        await _context.SaveChangesAsync();
    }

    private async Task AddOneTimePreKeysAsync(Device device, List<PreKeyDto> keys)
    {
        foreach (var key in keys)
        {
            if (string.IsNullOrWhiteSpace(key.PublicKey)) continue;
            var exists = await _context.OneTimePreKeys
                .AnyAsync(k => k.DeviceId == device.Id && k.KeyId == key.KeyId);
            if (exists) continue;

            _context.OneTimePreKeys.Add(new OneTimePreKey
            {
                Id = Guid.NewGuid(),
                DeviceId = device.Id,
                KeyId = key.KeyId,
                PublicKey = key.PublicKey.Trim()
            });
        }
    }

    public async Task<UserDevicesResponse> GetUserDeviceBundlesAsync(Guid userId, Guid? excludeUserId = null, bool consumeOneTimePreKey = true)
    {
        // Only active devices — revoked installs are excluded from E2E fan-out.
        var devices = await _context.Devices
            .Where(d => d.UserId == userId && d.IsActive)
            .OrderByDescending(d => d.LastSeenAt)
            .ToListAsync();

        // Single-phone / reinstall: many zombie IsActive rows cause peers to encrypt for dead
        // device ids (mobile E2E envelope_missing_device). If fewer than 2 devices are explicitly
        // linked, only expose the most recently seen device for fan-out.
        var linkedCount = devices.Count(d => d.LinkedAt != null);
        if (linkedCount < 2 && devices.Count > 1)
        {
            devices = devices.Take(1).ToList();
            _logger.LogDebug(
                "E2E fan-out limited to newest device for user {UserId} (unlinked multi-active)",
                userId);
        }

        var bundles = new List<DevicePublicBundleDto>();
        foreach (var device in devices)
        {
            PreKeyDto? opkDto = null;
            if (consumeOneTimePreKey)
            {
                var opk = await _context.OneTimePreKeys
                    .Where(k => k.DeviceId == device.Id && k.ConsumedAt == null)
                    .OrderBy(k => k.KeyId)
                    .FirstOrDefaultAsync();

                if (opk != null)
                {
                    opk.ConsumedAt = DateTime.UtcNow;
                    opkDto = new PreKeyDto { KeyId = opk.KeyId, PublicKey = opk.PublicKey };
                }
            }

            bundles.Add(new DevicePublicBundleDto
            {
                UserId = userId,
                ClientDeviceId = device.ClientDeviceId,
                DeviceName = device.DeviceName,
                RegistrationId = device.RegistrationId,
                IdentityKeyPublic = device.IdentityKeyPublic,
                SignedPreKeyId = device.SignedPreKeyId,
                SignedPreKeyPublic = device.SignedPreKeyPublic,
                SignedPreKeySignature = device.SignedPreKeySignature,
                OneTimePreKey = opkDto
            });
        }

        if (consumeOneTimePreKey && bundles.Count > 0)
            await _context.SaveChangesAsync();

        return new UserDevicesResponse
        {
            UserId = userId,
            HasKeys = bundles.Count > 0,
            Devices = bundles
        };
    }

    public async Task<List<DeviceStatusDto>> GetMyDevicesAsync(Guid userId, string? currentClientDeviceId = null)
    {
        var devices = await _context.Devices
            .Where(d => d.UserId == userId)
            .OrderByDescending(d => d.IsActive)
            .ThenByDescending(d => d.LastSeenAt)
            .Select(d => new DeviceStatusDto
            {
                ClientDeviceId = d.ClientDeviceId,
                DeviceName = d.DeviceName,
                IsActive = d.IsActive,
                IsLinked = d.LinkedAt != null,
                HasPushToken = d.PushToken != null && d.PushToken != "",
                RemainingOneTimePreKeys = d.OneTimePreKeys.Count(k => k.ConsumedAt == null),
                CreatedAt = d.CreatedAt,
                LastSeenAt = d.LastSeenAt,
                IsCurrent = currentClientDeviceId != null && d.ClientDeviceId == currentClientDeviceId
            })
            .ToListAsync();
        return devices;
    }

    public Task<bool> UserHasActiveKeysAsync(Guid userId) =>
        _context.Devices.AnyAsync(d => d.UserId == userId && d.IsActive);

    public Task<int> CountActiveDevicesAsync(Guid userId) =>
        _context.Devices.CountAsync(d => d.UserId == userId && d.IsActive);

    public async Task SetDevicePushTokenAsync(Guid userId, string clientDeviceId, string pushToken)
    {
        var device = await _context.Devices
            .FirstOrDefaultAsync(d => d.UserId == userId && d.ClientDeviceId == clientDeviceId);
        if (device == null)
            throw new InvalidOperationException("Register E2E device keys before push token");

        device.PushToken = pushToken.Trim();
        device.LastSeenAt = DateTime.UtcNow;

        // Keep legacy User.DeviceToken as last-known fallback for older clients.
        var user = await _context.Users.FindAsync(userId);
        if (user != null) user.DeviceToken = device.PushToken;

        await _context.SaveChangesAsync();
    }

    public async Task<bool> RevokeDeviceAsync(Guid userId, string clientDeviceId, string? currentClientDeviceId)
    {
        if (!string.IsNullOrWhiteSpace(currentClientDeviceId) &&
            string.Equals(clientDeviceId, currentClientDeviceId, StringComparison.Ordinal))
            throw new ArgumentException("Cannot revoke the device you are using. Log out on that device instead.");

        var device = await _context.Devices
            .FirstOrDefaultAsync(d => d.UserId == userId && d.ClientDeviceId == clientDeviceId);
        if (device == null) return false;

        device.IsActive = false;
        device.PushToken = null;
        device.LastSeenAt = DateTime.UtcNow;
        await _context.SaveChangesAsync();
        _logger.LogInformation("Revoked device {DeviceId} for user {UserId}", clientDeviceId, userId);
        return true;
    }

    public async Task<CreateDeviceLinkResponse> CreateDeviceLinkAsync(Guid userId, string createdByClientDeviceId)
    {
        if (string.IsNullOrWhiteSpace(createdByClientDeviceId))
            throw new ArgumentException("ClientDeviceId required");

        var creator = await _context.Devices
            .FirstOrDefaultAsync(d => d.UserId == userId && d.ClientDeviceId == createdByClientDeviceId && d.IsActive);
        if (creator == null)
            throw new InvalidOperationException("Active device required to create a link code");

        // Expire prior unused codes for this user.
        var open = await _context.DeviceLinkSessions
            .Where(s => s.UserId == userId && s.UsedAt == null && s.ExpiresAt > DateTime.UtcNow)
            .ToListAsync();
        foreach (var s in open)
            s.ExpiresAt = DateTime.UtcNow.AddMinutes(-1);

        var code = GenerateLinkCode();
        var expires = DateTime.UtcNow.AddMinutes(10);
        var session = new DeviceLinkSession
        {
            Id = Guid.NewGuid(),
            UserId = userId,
            Code = code,
            CreatedByClientDeviceId = createdByClientDeviceId.Trim(),
            CreatedAt = DateTime.UtcNow,
            ExpiresAt = expires
        };
        _context.DeviceLinkSessions.Add(session);
        await _context.SaveChangesAsync();

        var qrPayload = JsonSerializer.Serialize(new
        {
            v = 1,
            type = "qc_device_link",
            code,
            exp = expires.ToString("O")
        });

        return new CreateDeviceLinkResponse
        {
            Code = code,
            ExpiresAt = expires,
            QrPayload = qrPayload
        };
    }

    public async Task ClaimDeviceLinkAsync(Guid userId, string code, string claimingClientDeviceId)
    {
        if (string.IsNullOrWhiteSpace(code) || string.IsNullOrWhiteSpace(claimingClientDeviceId))
            throw new ArgumentException("Code and ClientDeviceId required");

        var normalized = code.Trim().ToUpperInvariant();
        var session = await _context.DeviceLinkSessions
            .Where(s => s.UserId == userId && s.Code == normalized && s.UsedAt == null)
            .OrderByDescending(s => s.CreatedAt)
            .FirstOrDefaultAsync();

        if (session == null || session.ExpiresAt < DateTime.UtcNow)
            throw new InvalidOperationException("Link code is invalid or expired");

        if (string.Equals(session.CreatedByClientDeviceId, claimingClientDeviceId.Trim(), StringComparison.Ordinal))
            throw new InvalidOperationException("Enter this code on the new device, not this one");

        var device = await _context.Devices
            .FirstOrDefaultAsync(d => d.UserId == userId && d.ClientDeviceId == claimingClientDeviceId.Trim());
        if (device == null)
            throw new InvalidOperationException("Register this device's encryption keys first, then enter the link code");

        device.IsActive = true;
        device.LinkedAt = DateTime.UtcNow;
        device.LastSeenAt = DateTime.UtcNow;
        session.UsedAt = DateTime.UtcNow;
        session.ClaimedClientDeviceId = device.ClientDeviceId;
        await _context.SaveChangesAsync();
    }

    private static string GenerateLinkCode()
    {
        const string alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        Span<byte> bytes = stackalloc byte[6];
        RandomNumberGenerator.Fill(bytes);
        var chars = new char[6];
        for (var i = 0; i < 6; i++)
            chars[i] = alphabet[bytes[i] % alphabet.Length];
        return new string(chars);
    }
}
