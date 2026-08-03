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
    /// <summary>Matches CallRingTimeoutService — a later delivery would ring a dead call.</summary>
    private const int CallPushTtlSeconds = 45;
    private const int MessagePushTtlSeconds = 86400;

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
                    dataMap["title"] = title;
                    dataMap["body"] = body;
                    dataMap["categoryId"] = "incoming_call";
                    dataMap["channelId"] = "calls";
                    if (!dataMap.ContainsKey("type"))
                        dataMap["type"] = "incoming_call";

                    // Top-level title/body are required: on a killed app the OS renders
                    // this itself, whereas a data-only push draws nothing at all if the
                    // headless JS task never runs (common on OEM battery-managed devices).
                    // _contentAvailable still wakes the task to upgrade it to a
                    // full-screen call UI when JS is alive.
                    payload = new Dictionary<string, object?>
                    {
                        ["to"] = token,
                        ["title"] = title,
                        ["body"] = body,
                        ["sound"] = "default",
                        ["priority"] = "high",
                        ["channelId"] = "calls",
                        ["categoryId"] = "incoming_call",
                        ["_contentAvailable"] = true,
                        ["sticky"] = true,
                        // Ring timeout is 45s — a call delivered after that is noise.
                        ["ttl"] = CallPushTtlSeconds,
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
                        ["ttl"] = MessagePushTtlSeconds,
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
                    continue;
                }

                // HTTP 200 does not mean delivered — a per-ticket error such as
                // MismatchSenderId (wrong FCM credentials) or DeviceNotRegistered
                // is only visible in the response body.
                await InspectTicketAsync(response, userId, resolvedChannel, isIncomingCall);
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

    private async Task InspectTicketAsync(
        HttpResponseMessage response,
        Guid userId,
        string channel,
        bool isIncomingCall)
    {
        try
        {
            var body = await response.Content.ReadAsStringAsync();
            using var doc = JsonDocument.Parse(body);
            if (!doc.RootElement.TryGetProperty("data", out var dataEl)) return;

            foreach (var ticket in dataEl.ValueKind == JsonValueKind.Array
                         ? dataEl.EnumerateArray().ToList()
                         : new List<JsonElement> { dataEl })
            {
                var status = ticket.TryGetProperty("status", out var s) ? s.GetString() : null;
                if (string.Equals(status, "ok", StringComparison.OrdinalIgnoreCase)) continue;

                var message = ticket.TryGetProperty("message", out var m) ? m.GetString() : null;
                string? errorCode = null;
                if (ticket.TryGetProperty("details", out var details) &&
                    details.TryGetProperty("error", out var err))
                {
                    errorCode = err.GetString();
                }

                _logger.LogError(
                    "Expo push ticket error for user {UserId}: {Error} — {Message}",
                    userId, errorCode ?? status, message);

                await _diagnostics.WriteAsync(
                    "push", "error", "expo_push_ticket_error",
                    userId: userId,
                    detail: new
                    {
                        error = errorCode,
                        status,
                        message,
                        channel,
                        isCall = isIncomingCall
                    });
            }
        }
        catch
        {
            /* ticket inspection is best-effort */
        }
    }
}
