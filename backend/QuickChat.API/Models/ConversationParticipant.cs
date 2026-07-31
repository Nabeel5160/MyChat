using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QuickChat.API.Models;

public class ConversationParticipant
{
    [Key]
    public Guid Id { get; set; }

    [Required]
    public Guid ConversationId { get; set; }

    [Required]
    public Guid UserId { get; set; }

    public ParticipantRole Role { get; set; } = ParticipantRole.Member;

    public DateTime JoinedAt { get; set; } = DateTime.UtcNow;

    public DateTime? LastReadAt { get; set; }

    public bool IsMuted { get; set; }

    [ForeignKey(nameof(ConversationId))]
    public Conversation Conversation { get; set; } = null!;

    [ForeignKey(nameof(UserId))]
    public User User { get; set; } = null!;
}
