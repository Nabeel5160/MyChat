using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using QuickChat.API.Data;
using QuickChat.API.DTOs;
using QuickChat.API.Models;

namespace QuickChat.API.Services;

public interface IDiagnosticsWriter
{
    Task WriteAsync(
        string module,
        string level,
        string eventName,
        Guid? userId = null,
        string? userName = null,
        string? deviceId = null,
        Guid? conversationId = null,
        Guid? callId = null,
        string? correlationId = null,
        object? detail = null,
        string source = "server",
        CancellationToken ct = default);
}

public interface IDiagnosticsService : IDiagnosticsWriter
{
    Task<(int accepted, int rejected)> IngestAsync(
        Guid userId,
        string? userName,
        IEnumerable<DiagnosticEventIngestItem> items,
        CancellationToken ct = default);

    Task<(List<DiagnosticEventDto> items, int total)> QueryAsync(
        string? module,
        string? level,
        Guid? userId,
        string? q,
        DateTime? from,
        DateTime? to,
        int skip,
        int take,
        CancellationToken ct = default);

    Task<DiagnosticEventDto?> GetByIdAsync(Guid id, CancellationToken ct = default);

    Task<DiagnosticSummaryDto> SummaryAsync(DateTime? from, DateTime? to, CancellationToken ct = default);
}

public class DiagnosticsService : IDiagnosticsService
{
    public const int MaxBatchSize = 100;
    public const int MaxEventLength = 200;
    public const int MaxDetailChars = 8000;

    private static readonly HashSet<string> AllowedModules = new(StringComparer.OrdinalIgnoreCase)
    {
        "dm", "group", "call", "voice", "status", "auth", "push", "api"
    };

    private static readonly HashSet<string> AllowedLevels = new(StringComparer.OrdinalIgnoreCase)
    {
        "process", "error"
    };

    private static readonly HashSet<string> ForbiddenDetailKeys = new(StringComparer.OrdinalIgnoreCase)
    {
        "otp", "code", "token", "jwt", "password", "secret", "authorization",
        "ciphertext", "content", "plaintext", "envelope", "preKey", "signedPreKey",
        "identityKey", "senderKey", "mediaUrl", "url", "sig", "Authorization"
    };

    private static readonly Regex SignedUrlPattern = new(
        @"[?&]sig=",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    private readonly QuickChatDbContext _db;
    private readonly ILogger<DiagnosticsService> _logger;

    public DiagnosticsService(QuickChatDbContext db, ILogger<DiagnosticsService> logger)
    {
        _db = db;
        _logger = logger;
    }

    public async Task WriteAsync(
        string module,
        string level,
        string eventName,
        Guid? userId = null,
        string? userName = null,
        string? deviceId = null,
        Guid? conversationId = null,
        Guid? callId = null,
        string? correlationId = null,
        object? detail = null,
        string source = "server",
        CancellationToken ct = default)
    {
        try
        {
            var row = BuildRow(
                module,
                level,
                eventName,
                source,
                userId,
                userName,
                deviceId,
                conversationId,
                callId,
                correlationId,
                detail is null ? null : ToDetailDict(detail),
                clientTs: null);
            if (row == null) return;
            _db.DiagnosticEvents.Add(row);
            await _db.SaveChangesAsync(ct);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to write diagnostic event {Event}", eventName);
        }
    }

    public async Task<(int accepted, int rejected)> IngestAsync(
        Guid userId,
        string? userName,
        IEnumerable<DiagnosticEventIngestItem> items,
        CancellationToken ct = default)
    {
        var accepted = 0;
        var rejected = 0;
        var list = items?.Take(MaxBatchSize).ToList() ?? new List<DiagnosticEventIngestItem>();
        foreach (var item in list)
        {
            var row = BuildRow(
                item.Module,
                item.Level,
                item.Event,
                "mobile",
                userId,
                userName,
                item.DeviceId,
                item.ConversationId,
                item.CallId,
                item.CorrelationId,
                item.Detail,
                item.Ts);
            if (row == null)
            {
                rejected++;
                continue;
            }
            _db.DiagnosticEvents.Add(row);
            accepted++;
        }

        if (accepted > 0)
            await _db.SaveChangesAsync(ct);

        return (accepted, rejected);
    }

    public async Task<(List<DiagnosticEventDto> items, int total)> QueryAsync(
        string? module,
        string? level,
        Guid? userId,
        string? q,
        DateTime? from,
        DateTime? to,
        int skip,
        int take,
        CancellationToken ct = default)
    {
        take = Math.Clamp(take <= 0 ? 100 : take, 1, 500);
        skip = Math.Max(0, skip);

        var query = _db.DiagnosticEvents.AsNoTracking().AsQueryable();
        if (!string.IsNullOrWhiteSpace(module))
            query = query.Where(e => e.Module == module.Trim().ToLowerInvariant());
        if (!string.IsNullOrWhiteSpace(level))
            query = query.Where(e => e.Level == level.Trim().ToLowerInvariant());
        if (userId.HasValue)
            query = query.Where(e => e.UserId == userId);
        if (from.HasValue)
            query = query.Where(e => e.Ts >= from.Value);
        if (to.HasValue)
            query = query.Where(e => e.Ts <= to.Value);
        if (!string.IsNullOrWhiteSpace(q))
        {
            var term = q.Trim();
            query = query.Where(e =>
                e.Event.Contains(term) ||
                (e.UserName != null && e.UserName.Contains(term)) ||
                (e.DetailJson != null && e.DetailJson.Contains(term)) ||
                (e.CorrelationId != null && e.CorrelationId.Contains(term)) ||
                (e.DeviceId != null && e.DeviceId.Contains(term)));
        }

        var total = await query.CountAsync(ct);
        var rows = await query
            .OrderByDescending(e => e.Ts)
            .Skip(skip)
            .Take(take)
            .ToListAsync(ct);

        return (rows.Select(ToDto).ToList(), total);
    }

    public async Task<DiagnosticEventDto?> GetByIdAsync(Guid id, CancellationToken ct = default)
    {
        var row = await _db.DiagnosticEvents.AsNoTracking().FirstOrDefaultAsync(e => e.Id == id, ct);
        return row == null ? null : ToDto(row);
    }

    public async Task<DiagnosticSummaryDto> SummaryAsync(DateTime? from, DateTime? to, CancellationToken ct = default)
    {
        var query = _db.DiagnosticEvents.AsNoTracking().AsQueryable();
        if (from.HasValue)
            query = query.Where(e => e.Ts >= from.Value);
        if (to.HasValue)
            query = query.Where(e => e.Ts <= to.Value);

        var groups = await query
            .GroupBy(e => new { e.Module, e.Level })
            .Select(g => new { g.Key.Module, g.Key.Level, Count = g.Count() })
            .ToListAsync(ct);

        var byModule = new Dictionary<string, DiagnosticModuleCountDto>(StringComparer.OrdinalIgnoreCase);
        foreach (var m in AllowedModules)
        {
            byModule[m] = new DiagnosticModuleCountDto { Module = m };
        }

        var totalProcess = 0;
        var totalError = 0;
        foreach (var g in groups)
        {
            if (!byModule.TryGetValue(g.Module, out var card))
            {
                card = new DiagnosticModuleCountDto { Module = g.Module };
                byModule[g.Module] = card;
            }
            if (string.Equals(g.Level, "error", StringComparison.OrdinalIgnoreCase))
            {
                card.Error += g.Count;
                totalError += g.Count;
            }
            else
            {
                card.Process += g.Count;
                totalProcess += g.Count;
            }
        }

        return new DiagnosticSummaryDto
        {
            TotalProcess = totalProcess,
            TotalError = totalError,
            ByModule = byModule.Values.OrderBy(m => m.Module).ToList()
        };
    }

    private DiagnosticEvent? BuildRow(
        string? module,
        string? level,
        string? eventName,
        string source,
        Guid? userId,
        string? userName,
        string? deviceId,
        Guid? conversationId,
        Guid? callId,
        string? correlationId,
        Dictionary<string, object?>? detail,
        string? clientTs)
    {
        if (string.IsNullOrWhiteSpace(eventName))
            return null;

        var mod = (module ?? "api").Trim().ToLowerInvariant();
        if (!AllowedModules.Contains(mod))
            mod = "api";

        var lvl = (level ?? "process").Trim().ToLowerInvariant();
        if (!AllowedLevels.Contains(lvl))
            lvl = "process";

        var ev = eventName.Trim();
        if (ev.Length > MaxEventLength)
            ev = ev[..MaxEventLength];

        DateTime ts = DateTime.UtcNow;
        if (!string.IsNullOrWhiteSpace(clientTs) && DateTime.TryParse(clientTs, out var parsed))
        {
            ts = parsed.Kind == DateTimeKind.Unspecified
                ? DateTime.SpecifyKind(parsed, DateTimeKind.Utc)
                : parsed.ToUniversalTime();
            // Reject absurd future timestamps
            if (ts > DateTime.UtcNow.AddMinutes(5))
                ts = DateTime.UtcNow;
            if (ts < DateTime.UtcNow.AddDays(-30))
                ts = DateTime.UtcNow;
        }

        return new DiagnosticEvent
        {
            Id = Guid.NewGuid(),
            Ts = ts,
            Module = mod,
            Level = lvl,
            Event = ev,
            Source = source == "server" ? "server" : "mobile",
            UserId = userId,
            UserName = Truncate(userName, 120),
            DeviceId = Truncate(deviceId, 128),
            ConversationId = conversationId,
            CallId = callId,
            CorrelationId = Truncate(correlationId, 128),
            DetailJson = RedactDetail(detail)
        };
    }

    private static Dictionary<string, object?>? ToDetailDict(object detail)
    {
        try
        {
            if (detail is Dictionary<string, object?> d)
                return d;
            var json = JsonSerializer.Serialize(detail);
            return JsonSerializer.Deserialize<Dictionary<string, object?>>(json);
        }
        catch
        {
            return new Dictionary<string, object?> { ["note"] = "unserializable_detail" };
        }
    }

    private static string? RedactDetail(Dictionary<string, object?>? detail)
    {
        if (detail == null || detail.Count == 0)
            return null;

        var clean = new Dictionary<string, object?>();
        foreach (var (key, value) in detail)
        {
            if (ForbiddenDetailKeys.Contains(key))
                continue;
            if (key.Contains("token", StringComparison.OrdinalIgnoreCase) ||
                key.Contains("secret", StringComparison.OrdinalIgnoreCase) ||
                key.Contains("cipher", StringComparison.OrdinalIgnoreCase) ||
                key.Contains("otp", StringComparison.OrdinalIgnoreCase))
                continue;

            clean[key] = RedactValue(value);
        }

        if (clean.Count == 0)
            return null;

        var json = JsonSerializer.Serialize(clean);
        if (json.Length > MaxDetailChars)
            json = json[..MaxDetailChars] + "…";
        return json;
    }

    private static object? RedactValue(object? value)
    {
        if (value is null) return null;
        if (value is JsonElement je)
        {
            return je.ValueKind switch
            {
                JsonValueKind.String => RedactString(je.GetString()),
                JsonValueKind.Number => je.TryGetInt64(out var l) ? l : je.GetDouble(),
                JsonValueKind.True => true,
                JsonValueKind.False => false,
                JsonValueKind.Null => null,
                JsonValueKind.Array => "[…]",
                JsonValueKind.Object => "{…}",
                _ => je.ToString()
            };
        }

        if (value is string s)
            return RedactString(s);

        return value;
    }

    private static string? RedactString(string? s)
    {
        if (string.IsNullOrEmpty(s)) return s;
        if (SignedUrlPattern.IsMatch(s) || s.Contains("/api/media/", StringComparison.OrdinalIgnoreCase))
            return "[redacted-url]";
        if (s.Length > 500)
            return s[..500] + "…";
        return s;
    }

    private static string? Truncate(string? s, int max)
    {
        if (string.IsNullOrEmpty(s)) return s;
        return s.Length <= max ? s : s[..max];
    }

    private static DiagnosticEventDto ToDto(DiagnosticEvent e) => new()
    {
        Id = e.Id,
        Ts = e.Ts,
        Module = e.Module,
        Level = e.Level,
        Event = e.Event,
        Source = e.Source,
        UserId = e.UserId,
        UserName = e.UserName,
        DeviceId = e.DeviceId,
        ConversationId = e.ConversationId,
        CallId = e.CallId,
        CorrelationId = e.CorrelationId,
        DetailJson = e.DetailJson
    };
}
