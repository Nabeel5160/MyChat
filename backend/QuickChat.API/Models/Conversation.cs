using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QuickChat.API.Models;

public class Conversation
{
    [Key]
    public Guid Id { get; set; }

    public ConversationType Type { get; set; } = ConversationType.Direct;

    /// <summary>Plaintext for legacy; E2E stores ciphertext-only message bodies.</summary>
    public EncryptionMode EncryptionMode { get; set; } = EncryptionMode.Plaintext;

    [StringLength(200)]
    public string? Title { get; set; }

    [StringLength(500)]
    public string? AvatarUrl { get; set; }

    public Guid? CreatedById { get; set; }

    /// <summary>Legacy direct-chat fields kept nullable for compatibility.</summary>
    public Guid? User1Id { get; set; }

    public Guid? User2Id { get; set; }

    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;

    public DateTime UpdatedAt { get; set; } = DateTime.UtcNow;

    public string? LastMessage { get; set; }

    public DateTime? LastMessageAt { get; set; }

    [ForeignKey(nameof(CreatedById))]
    public User? CreatedBy { get; set; }

    [ForeignKey(nameof(User1Id))]
    public User? User1 { get; set; }

    [ForeignKey(nameof(User2Id))]
    public User? User2 { get; set; }

    public ICollection<Message> Messages { get; set; } = new List<Message>();
    public ICollection<ConversationParticipant> Participants { get; set; } = new List<ConversationParticipant>();
}
