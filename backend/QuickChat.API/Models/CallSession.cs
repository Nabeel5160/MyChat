using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QuickChat.API.Models;

public enum CallType
{
    Voice = 0,
    Video = 1
}

public enum CallStatus
{
    Ringing = 0,
    Accepted = 1,
    Rejected = 2,
    Missed = 3,
    Cancelled = 4,
    Ended = 5,
    Failed = 6
}

public class CallSession
{
    [Key]
    public Guid Id { get; set; }

    [Required]
    public Guid CallerId { get; set; }

    [Required]
    public Guid CalleeId { get; set; }

    public Guid? ConversationId { get; set; }

    public CallType Type { get; set; } = CallType.Voice;

    public CallStatus Status { get; set; } = CallStatus.Ringing;

    public DateTime StartedAt { get; set; } = DateTime.UtcNow;

    public DateTime? AnsweredAt { get; set; }

    public DateTime? EndedAt { get; set; }

    [StringLength(100)]
    public string? EndReason { get; set; }

    [ForeignKey(nameof(CallerId))]
    public User Caller { get; set; } = null!;

    [ForeignKey(nameof(CalleeId))]
    public User Callee { get; set; } = null!;

    [ForeignKey(nameof(ConversationId))]
    public Conversation? Conversation { get; set; }
}
