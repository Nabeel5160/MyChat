using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QuickChat.API.Models;

/// <summary>Short-lived code for confirming a secondary device on the same account.</summary>
public class DeviceLinkSession
{
    [Key]
    public Guid Id { get; set; }

    [Required]
    public Guid UserId { get; set; }

    /// <summary>6-character alphanumeric code (uppercase).</summary>
    [Required]
    [StringLength(12)]
    public string Code { get; set; } = string.Empty;

    /// <summary>Primary device that created the link session.</summary>
    [Required]
    [StringLength(64)]
    public string CreatedByClientDeviceId { get; set; } = string.Empty;

    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;

    public DateTime ExpiresAt { get; set; }

    public DateTime? UsedAt { get; set; }

    [StringLength(64)]
    public string? ClaimedClientDeviceId { get; set; }

    [ForeignKey(nameof(UserId))]
    public User User { get; set; } = null!;
}
