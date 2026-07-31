namespace QuickChat.API.Models;

/// <summary>
/// Persisted process/error diagnostic event for the admin dashboard.
/// Never store OTP, JWT, ciphertext, or signed media URLs in DetailJson.
/// </summary>
public class DiagnosticEvent
{
    public Guid Id { get; set; }
    public DateTime Ts { get; set; }
    /// <summary>dm | group | call | voice | status | auth | push | api</summary>
    public string Module { get; set; } = "api";
    /// <summary>process | error</summary>
    public string Level { get; set; } = "process";
    public string Event { get; set; } = string.Empty;
    /// <summary>mobile | server</summary>
    public string Source { get; set; } = "mobile";
    public Guid? UserId { get; set; }
    public string? UserName { get; set; }
    public string? DeviceId { get; set; }
    public Guid? ConversationId { get; set; }
    public Guid? CallId { get; set; }
    public string? CorrelationId { get; set; }
    public string? DetailJson { get; set; }
}
