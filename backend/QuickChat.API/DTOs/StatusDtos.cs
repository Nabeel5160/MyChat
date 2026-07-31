namespace QuickChat.API.DTOs;

public class CreateStatusRequest
{
    public string MediaUrl { get; set; } = string.Empty;
    public string? MimeType { get; set; }
    public string? Caption { get; set; }
}

public class StatusUpdateDto
{
    public Guid Id { get; set; }
    public Guid UserId { get; set; }
    public string MediaUrl { get; set; } = string.Empty;
    public string? MimeType { get; set; }
    public string? Caption { get; set; }
    public DateTime CreatedAt { get; set; }
    public DateTime ExpiresAt { get; set; }
}

public class StatusAuthorDto
{
    public Guid UserId { get; set; }
    public string FullName { get; set; } = string.Empty;
    public string? ProfilePictureUrl { get; set; }
    public List<StatusUpdateDto> Updates { get; set; } = new();
}

public class StatusFeedResponse
{
    public List<StatusAuthorDto> Authors { get; set; } = new();

    /// <summary>
    /// Status media is stored on the server and visible to mutual contacts — not end-to-end encrypted.
    /// Chat DMs/groups remain E2E when enabled. (Production Loop P8 Option A)
    /// </summary>
    public bool EndToEndEncrypted { get; set; } = false;

    public string PrivacyNote { get; set; } =
        "Status photos are stored on QuickChat servers and visible to your contacts. They are not end-to-end encrypted. Chat messages stay E2E when encryption is enabled.";
}
