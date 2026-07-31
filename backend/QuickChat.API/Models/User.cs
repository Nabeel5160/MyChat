using System.ComponentModel.DataAnnotations;

namespace QuickChat.API.Models;

public class User
{
    [Key]
    public Guid Id { get; set; }

    [Required]
    [StringLength(20)]
    public string PhoneNumber { get; set; } = string.Empty;

    [Required]
    public string FullName { get; set; } = string.Empty;

    public string? ProfilePictureUrl { get; set; }

    public string? Status { get; set; }

    [Required]
    public string PasswordHash { get; set; } = string.Empty;

    public bool IsPhoneVerified { get; set; }

    public string? DeviceToken { get; set; }

    public bool IsOnline { get; set; }

    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;

    public DateTime UpdatedAt { get; set; } = DateTime.UtcNow;

    public DateTime? LastSeenAt { get; set; }

    /// <summary>Soft-delete (P7). Deleted accounts cannot login; PII is scrubbed.</summary>
    public DateTime? DeletedAt { get; set; }

    /// <summary>Moderator ban (P10). Banned users cannot login or send.</summary>
    public bool IsBanned { get; set; }

    public ICollection<Contact> Contacts { get; set; } = new List<Contact>();
    public ICollection<ConversationParticipant> ConversationMemberships { get; set; } = new List<ConversationParticipant>();
    public ICollection<Message> SentMessages { get; set; } = new List<Message>();
    public ICollection<Device> Devices { get; set; } = new List<Device>();
}
