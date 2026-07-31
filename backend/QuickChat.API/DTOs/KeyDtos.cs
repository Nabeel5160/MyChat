namespace QuickChat.API.DTOs;

public class PreKeyDto
{
    public int KeyId { get; set; }
    public string PublicKey { get; set; } = string.Empty;
}

public class RegisterDeviceKeysRequest
{
    public string ClientDeviceId { get; set; } = string.Empty;
    public string? DeviceName { get; set; }
    public int RegistrationId { get; set; }
    public string IdentityKeyPublic { get; set; } = string.Empty;
    public int SignedPreKeyId { get; set; }
    public string SignedPreKeyPublic { get; set; } = string.Empty;
    public string SignedPreKeySignature { get; set; } = string.Empty;
    public List<PreKeyDto> OneTimePreKeys { get; set; } = new();
}

public class UploadOneTimePreKeysRequest
{
    public string ClientDeviceId { get; set; } = string.Empty;
    public List<PreKeyDto> OneTimePreKeys { get; set; } = new();
}

public class DevicePublicBundleDto
{
    public Guid UserId { get; set; }
    public string ClientDeviceId { get; set; } = string.Empty;
    public string? DeviceName { get; set; }
    public int RegistrationId { get; set; }
    public string IdentityKeyPublic { get; set; } = string.Empty;
    public int SignedPreKeyId { get; set; }
    public string SignedPreKeyPublic { get; set; } = string.Empty;
    public string SignedPreKeySignature { get; set; } = string.Empty;
    public PreKeyDto? OneTimePreKey { get; set; }
}

public class UserDevicesResponse
{
    public Guid UserId { get; set; }
    public bool HasKeys { get; set; }
    public List<DevicePublicBundleDto> Devices { get; set; } = new();
}

public class DeviceStatusDto
{
    public string ClientDeviceId { get; set; } = string.Empty;
    public string? DeviceName { get; set; }
    public int RemainingOneTimePreKeys { get; set; }
    public bool IsActive { get; set; }
    public bool IsLinked { get; set; }
    public bool IsCurrent { get; set; }
    public bool HasPushToken { get; set; }
    public DateTime CreatedAt { get; set; }
    public DateTime LastSeenAt { get; set; }
}

public class RegisterDevicePushTokenRequest
{
    public string DeviceToken { get; set; } = string.Empty;
    public string? ClientDeviceId { get; set; }
}

public class CreateDeviceLinkRequest
{
    public string ClientDeviceId { get; set; } = string.Empty;
}

public class CreateDeviceLinkResponse
{
    public string Code { get; set; } = string.Empty;
    public DateTime ExpiresAt { get; set; }
    /// <summary>JSON payload for QR / share (v=1).</summary>
    public string QrPayload { get; set; } = string.Empty;
}

public class ClaimDeviceLinkRequest
{
    public string Code { get; set; } = string.Empty;
    public string ClientDeviceId { get; set; } = string.Empty;
}
