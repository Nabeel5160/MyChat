using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QuickChat.API.Models;

/// <summary>Per-user client device. Private keys never leave the device.</summary>
public class Device
{
    [Key]
    public Guid Id { get; set; }

    [Required]
    public Guid UserId { get; set; }

    /// <summary>Client-generated stable device id (SecureStore).</summary>
    [Required]
    [StringLength(64)]
    public string ClientDeviceId { get; set; } = string.Empty;

    [StringLength(120)]
    public string? DeviceName { get; set; }

    /// <summary>Signal registration id (uint32 range).</summary>
    public int RegistrationId { get; set; }

    /// <summary>Base64 Curve25519 identity public key.</summary>
    [Required]
    [StringLength(128)]
    public string IdentityKeyPublic { get; set; } = string.Empty;

    public int SignedPreKeyId { get; set; }

    [Required]
    [StringLength(128)]
    public string SignedPreKeyPublic { get; set; } = string.Empty;

    /// <summary>Base64 Ed25519 signature of signed prekey.</summary>
    [Required]
    [StringLength(256)]
    public string SignedPreKeySignature { get; set; } = string.Empty;

    public bool IsActive { get; set; } = true;

    /// <summary>Expo push token for this install (per-device; replaces User.DeviceToken).</summary>
    [StringLength(512)]
    public string? PushToken { get; set; }

    /// <summary>When set, this device was confirmed via link code or is the account's first device.</summary>
    public DateTime? LinkedAt { get; set; }

    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;

    public DateTime LastSeenAt { get; set; } = DateTime.UtcNow;

    [ForeignKey(nameof(UserId))]
    public User User { get; set; } = null!;

    public ICollection<OneTimePreKey> OneTimePreKeys { get; set; } = new List<OneTimePreKey>();
}
