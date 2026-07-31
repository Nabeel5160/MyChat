using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QuickChat.API.Data;

namespace QuickChat.API.Services;

public interface IPushService
{
    Task SendToUserAsync(Guid userId, string title, string body, object? data = null, string? channelId = null);
}

public class ExpoPushService : IPushService
{
    private readonly QuickChatDbContext _context;
    private readonly IHttpClientFactory _httpClientFactory;
    private readonly ILogger<ExpoPushService> _logger;
    private readonly IConfiguration _configuration;
    private readonly IDiagnosticsWriter _diagnostics;

    public ExpoPushService(
        QuickChatDbContext context,
        IHttpClientFactory httpClientFactory,
        ILogger<ExpoPushService> logger,
        IConfiguration configuration,
        IDiagnosticsWriter diagnostics)
    {
        _context = context;
        _httpClientFactory = httpClientFactory;
        _logger = logger;
        _configuration = configuration;
        _diagnostics = diagnostics;
    }

    public async Task SendToUserAsync(
        Guid userId,
        string title,
        string body,
        object? data = null,
        string? channelId = null)
    {
        if (!_configuration.GetValue("Push:Enabled", true)) return;

        var tokens = await _context.Devices
            .Where(d => d.UserId == userId && d.IsActive && d.PushToken != null && d.PushToken != "")
            .Select(d => d.PushToken!)
            .Distinct()
            .ToListAsync();

        // Legacy fallback: single User.DeviceToken when no per-device tokens yet.
        if (tokens.Count == 0)
        {
            var user = await _context.Users.FindAsync(userId);
            if (user != null && !string.IsNullOrWhiteSpace(user.DeviceToken))
                tokens.Add(user.DeviceToken);
        }

        tokens = tokens
            .Where(t => t.StartsWith("ExponentPushToken", StringComparison.Ordinal) ||
                        t.StartsWith("ExpoPushToken", StringComparison.Ordinal))
            .Distinct()
            .ToList();

        if (tokens.Count == 0) return;

        var isIncomingCall = false;
        var dataMap = new Dictionary<string, object?>();
        if (data != null)
        {
            try
            {
                var json = JsonSerializer.Serialize(data);
                isIncomingCall = json.Contains("incoming_call", StringComparison.OrdinalIgnoreCase);
                using var doc = JsonDocument.Parse(json);
                foreach (var prop in doc.RootElement.EnumerateObject())
                {
                    dataMap[prop.Name] = prop.Value.ValueKind switch
                    {
                        JsonValueKind.String => prop.Value.GetString(),
                        JsonValueKind.Number => prop.Value.TryGetInt64(out var n) ? n : prop.Value.GetDouble(),
                        JsonValueKind.True => true,
                        JsonValueKind.False => false,
                        _ => prop.Value.ToString()
                    };
                }
            }
            catch { /* ignore */ }
        }

        // Messages → messages channel; calls → calls (MAX importance on client).
        var resolvedChannel = !string.IsNullOrWhiteSpace(channelId)
            ? channelId
            : isIncomingCall ? "calls" : "messages";

        var client = _httpClientFactory.CreateClient();
        foreach (var token in tokens)
        {
            try
            {
                Dictionary<string, object?> payload;

                if (isIncomingCall)
                {
                    // Android killed-state: data-only (no top-level title/body) so Expo runs the
                    // background notification task. Put title/body inside data so Expo can still
                    // present a tray notification (see expo PR #32531).
                    dataMap["title"] = title;
                    dataMap["body"] = body;
                    dataMap["categoryId"] = "incoming_call";
                    dataMap["channelId"] = "calls";
                    if (!dataMap.ContainsKey("type"))
                        dataMap["type"] = "incoming_call";

                    payload = new Dictionary<string, object?>
                    {
                        ["to"] = token,
                        ["priority"] = "high",
                        ["channelId"] = "calls",
                        ["_contentAvailable"] = true,
                        ["sticky"] = true,
                        ["data"] = dataMap
                    };
                }
                else
                {
                    // Messages: normal system notification when app is closed/background.
                    payload = new Dictionary<string, object?>
                    {
                        ["to"] = token,
                        ["title"] = title,
                        ["body"] = body,
                        ["sound"] = "default",
                        ["priority"] = "high",
                        ["channelId"] = resolvedChannel,
                        ["data"] = dataMap.Count > 0 ? dataMap : data
                    };
                }

                var response = await client.PostAsJsonAsync("https://exp.host/--/api/v2/push/send", payload);
                if (!response.IsSuccessStatusCode)
                {
                    _logger.LogWarning("Expo push failed: {Status} for user {UserId}", response.StatusCode, userId);
                    await _diagnostics.WriteAsync(
                        "push", "error", "expo_push_failed",
                        userId: userId,
                        detail: new { status = (int)response.StatusCode, channel = resolvedChannel });
                }
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Expo push error for user {UserId}", userId);
                await _diagnostics.WriteAsync(
                    "push", "error", "expo_push_exception",
                    userId: userId,
                    detail: new { type = ex.GetType().Name });
            }
        }
    }
}
