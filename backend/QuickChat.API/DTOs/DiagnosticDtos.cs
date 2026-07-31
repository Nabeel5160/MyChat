namespace QuickChat.API.DTOs;

public class DiagnosticEventIngestItem
{
    public string? Ts { get; set; }
    public string Module { get; set; } = "api";
    public string Level { get; set; } = "process";
    public string Event { get; set; } = string.Empty;
    public string? DeviceId { get; set; }
    public Guid? ConversationId { get; set; }
    public Guid? CallId { get; set; }
    public string? CorrelationId { get; set; }
    public Dictionary<string, object?>? Detail { get; set; }
}

public class DiagnosticEventsIngestRequest
{
    public List<DiagnosticEventIngestItem> Events { get; set; } = new();
}

public class DiagnosticEventDto
{
    public Guid Id { get; set; }
    public DateTime Ts { get; set; }
    public string Module { get; set; } = string.Empty;
    public string Level { get; set; } = string.Empty;
    public string Event { get; set; } = string.Empty;
    public string Source { get; set; } = string.Empty;
    public Guid? UserId { get; set; }
    public string? UserName { get; set; }
    public string? DeviceId { get; set; }
    public Guid? ConversationId { get; set; }
    public Guid? CallId { get; set; }
    public string? CorrelationId { get; set; }
    public string? DetailJson { get; set; }
}

public class DiagnosticModuleCountDto
{
    public string Module { get; set; } = string.Empty;
    public int Process { get; set; }
    public int Error { get; set; }
    public int Total => Process + Error;
}

public class DiagnosticSummaryDto
{
    public int TotalProcess { get; set; }
    public int TotalError { get; set; }
    public List<DiagnosticModuleCountDto> ByModule { get; set; } = new();
}
