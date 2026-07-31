using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QuickChat.API.Models;

public enum MessageStatus
{
    Sent = 0,
    Delivered = 1,
    Read = 2
}

public class Message
{
    [Key]
    public Guid Id { get; set; }

    [Required]
    public Guid ConversationId { get; set; }

    [Required]
    public Guid SenderId { get; set; }

    /// <summary>For direct chats; null in groups.</summary>
    public Guid? ReceiverId { get; set; }

    [Required]
    public string Content { get; set; } = string.Empty;

    /// <summary>When true, Content is an opaque E2E envelope (JSON/base64), never plaintext.</summary>
    public bool IsEncrypted { get; set; }

    /// <summary>Sending client device id (matches Device.ClientDeviceId).</summary>
    [StringLength(64)]
    public string? SenderDeviceId { get; set; }

    public MessageStatus Status { get; set; } = MessageStatus.Sent;

    public Guid? ReplyToMessageId { get; set; }

    public bool IsDeleted { get; set; }

    public bool DeletedForEveryone { get; set; }

    /// <summary>Comma-separated user IDs who hid this message (delete for me).</summary>
    [StringLength(2000)]
    public string? HiddenForUserIds { get; set; }

    public MediaType MediaType { get; set; } = MediaType.None;

    [StringLength(1000)]
    public string? MediaUrl { get; set; }

    [StringLength(200)]
    public string? MimeType { get; set; }

    [StringLength(255)]
    public string? FileName { get; set; }

    public int? DurationMs { get; set; }

    [StringLength(1000)]
    public string? ThumbnailUrl { get; set; }

    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;

    public DateTime? DeliveredAt { get; set; }

    public DateTime? ReadAt { get; set; }

    [ForeignKey(nameof(ConversationId))]
    public Conversation Conversation { get; set; } = null!;

    [ForeignKey(nameof(SenderId))]
    public User Sender { get; set; } = null!;

    [ForeignKey(nameof(ReceiverId))]
    public User? Receiver { get; set; }

    [ForeignKey(nameof(ReplyToMessageId))]
    public Message? ReplyToMessage { get; set; }
}
