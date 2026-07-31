using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QuickChat.API.Models;

public class UserBlock
{
    [Key]
    public Guid Id { get; set; }

    [Required]
    public Guid BlockerId { get; set; }

    [ForeignKey(nameof(BlockerId))]
    public User Blocker { get; set; } = null!;

    [Required]
    public Guid BlockedUserId { get; set; }

    [ForeignKey(nameof(BlockedUserId))]
    public User BlockedUser { get; set; } = null!;

    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}

public class UserReport
{
    [Key]
    public Guid Id { get; set; }

    [Required]
    public Guid ReporterId { get; set; }

    [ForeignKey(nameof(ReporterId))]
    public User Reporter { get; set; } = null!;

    [Required]
    public Guid ReportedUserId { get; set; }

    [ForeignKey(nameof(ReportedUserId))]
    public User ReportedUser { get; set; } = null!;

    public Guid? MessageId { get; set; }

    [MaxLength(500)]
    public string Reason { get; set; } = string.Empty;

    [MaxLength(2000)]
    public string? Details { get; set; }

    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}
