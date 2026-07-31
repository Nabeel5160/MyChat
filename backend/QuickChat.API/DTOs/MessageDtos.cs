namespace QuickChat.API.DTOs;

public class MessageDto
{
    public Guid Id { get; set; }
    public Guid ConversationId { get; set; }
    public Guid SenderId { get; set; }
    public Guid? ReceiverId { get; set; }
    public string Content { get; set; } = string.Empty;
    public bool IsEncrypted { get; set; }
    public string? SenderDeviceId { get; set; }
    public string Status { get; set; } = string.Empty;
    public Guid? ReplyToMessageId { get; set; }
    public MessageDto? ReplyTo { get; set; }
    public bool IsDeleted { get; set; }
    public bool DeletedForEveryone { get; set; }
    public string MediaType { get; set; } = "None";
    public string? MediaUrl { get; set; }
    public string? MimeType { get; set; }
    public string? FileName { get; set; }
    public int? DurationMs { get; set; }
    public string? ThumbnailUrl { get; set; }
    public string? SenderName { get; set; }
    public DateTime CreatedAt { get; set; }
    public DateTime? DeliveredAt { get; set; }
    public DateTime? ReadAt { get; set; }
}

public class SendMessageRequest
{
    public Guid? ConversationId { get; set; }
    public Guid? ReceiverId { get; set; }
    /// <summary>Fallback when ReceiverId is missing/stale — looked up in Users by exact phone.</summary>
    public string? ReceiverPhone { get; set; }
    public string Content { get; set; } = string.Empty;
    /// <summary>True when Content is an E2E ciphertext envelope (server must not treat as plaintext).</summary>
    public bool IsEncrypted { get; set; }
    public string? SenderDeviceId { get; set; }
    /// <summary>
    /// Server-only call lifecycle lines (Missed/Declined/…). Allowed as plaintext in E2E chats.
    /// Clients must not set this for user messages.
    /// </summary>
    public bool IsSystemMessage { get; set; }
    public Guid? ReplyToMessageId { get; set; }
    public string MediaType { get; set; } = "None";
    public string? MediaUrl { get; set; }
    public string? MimeType { get; set; }
    public string? FileName { get; set; }
    public int? DurationMs { get; set; }
    public string? ThumbnailUrl { get; set; }
}

public class ConversationDto
{
    public Guid Id { get; set; }
    public string Type { get; set; } = "Direct";
    public string EncryptionMode { get; set; } = "Plaintext";
    public string? Title { get; set; }
    public string? AvatarUrl { get; set; }
    public UserDto? User1 { get; set; }
    public UserDto? User2 { get; set; }
    public UserDto? Peer { get; set; }
    public List<UserDto> Participants { get; set; } = new();
    public string? LastMessage { get; set; }
    public DateTime? LastMessageAt { get; set; }
    public DateTime UpdatedAt { get; set; }
    public int UnreadCount { get; set; }
}

public class ConversationMessagesResponse
{
    public Guid ConversationId { get; set; }
    public List<MessageDto> Messages { get; set; } = new();
}

public class CreateGroupRequest
{
    public string Title { get; set; } = string.Empty;
    public List<Guid> MemberIds { get; set; } = new();
    public string? AvatarUrl { get; set; }
}

public class UpdateGroupRequest
{
    public string? Title { get; set; }
    public string? AvatarUrl { get; set; }
}

public class AddGroupMembersRequest
{
    public List<Guid> MemberIds { get; set; } = new();
}

public class DeleteMessageRequest
{
    public bool ForEveryone { get; set; }
}

public class RegisterDeviceTokenRequest
{
    public string DeviceToken { get; set; } = string.Empty;
    /// <summary>When set, stores the token on this Device row (preferred). Falls back to User.DeviceToken.</summary>
    public string? ClientDeviceId { get; set; }
}

public class MediaUploadResponse
{
    public string Url { get; set; } = string.Empty;
    public string FileName { get; set; } = string.Empty;
    public string MimeType { get; set; } = string.Empty;
    public long SizeBytes { get; set; }
}
