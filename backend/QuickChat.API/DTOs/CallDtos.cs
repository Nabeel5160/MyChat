namespace QuickChat.API.DTOs;

public class StartCallRequest
{
    public Guid CalleeId { get; set; }
    public string Type { get; set; } = "Voice";
    public Guid? ConversationId { get; set; }
}

public class CallSessionDto
{
    public Guid Id { get; set; }
    public Guid CallerId { get; set; }
    public Guid CalleeId { get; set; }
    public Guid? ConversationId { get; set; }
    public string Type { get; set; } = "Voice";
    public string Status { get; set; } = "Ringing";
    public DateTime StartedAt { get; set; }
    public DateTime? AnsweredAt { get; set; }
    public DateTime? EndedAt { get; set; }
    public string? EndReason { get; set; }
    public int? DurationSeconds { get; set; }
    public UserDto? Caller { get; set; }
    public UserDto? Callee { get; set; }
    public UserDto? Peer { get; set; }
    public string Direction { get; set; } = "Outgoing";
}

public class IceServerDto
{
    public string Urls { get; set; } = string.Empty;
    public string? Username { get; set; }
    public string? Credential { get; set; }
}

public class IceServersResponse
{
    public List<IceServerDto> IceServers { get; set; } = new();
    /// <summary>True when at least one credentialed turn:/turns: server is included.</summary>
    public bool HasTurn { get; set; }
}

public class SignalingPayload
{
    public Guid CallId { get; set; }
    public string? Sdp { get; set; }
    public string? Candidate { get; set; }
    public string? SdpMid { get; set; }
    public int? SdpMLineIndex { get; set; }
}
