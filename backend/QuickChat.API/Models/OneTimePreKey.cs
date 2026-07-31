using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QuickChat.API.Models;

public class OneTimePreKey
{
    [Key]
    public Guid Id { get; set; }

    [Required]
    public Guid DeviceId { get; set; }

    public int KeyId { get; set; }

    /// <summary>Base64 Curve25519 one-time prekey public key.</summary>
    [Required]
    [StringLength(128)]
    public string PublicKey { get; set; } = string.Empty;

    public DateTime? ConsumedAt { get; set; }

    [ForeignKey(nameof(DeviceId))]
    public Device Device { get; set; } = null!;
}
