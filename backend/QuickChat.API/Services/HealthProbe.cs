using Microsoft.EntityFrameworkCore;
using QuickChat.API.Data;

namespace QuickChat.API.Services;

public record HealthCheckResult(
    string Status,
    DateTime Timestamp,
    Dictionary<string, object> Checks);

public interface IHealthProbe
{
    Task<HealthCheckResult> ProbeAsync(CancellationToken ct = default);
}

public class HealthProbe : IHealthProbe
{
    private readonly QuickChatDbContext _db;
    private readonly IMediaStorage _media;
    private readonly IHostEnvironment _env;

    public HealthProbe(QuickChatDbContext db, IMediaStorage media, IHostEnvironment env)
    {
        _db = db;
        _media = media;
        _env = env;
    }

    public async Task<HealthCheckResult> ProbeAsync(CancellationToken ct = default)
    {
        var checks = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
        var healthy = true;

        try
        {
            var canConnect = await _db.Database.CanConnectAsync(ct);
            checks["database"] = new { status = canConnect ? "ok" : "fail" };
            if (!canConnect) healthy = false;
        }
        catch (Exception ex)
        {
            checks["database"] = new { status = "fail", error = ex.GetType().Name };
            healthy = false;
        }

        try
        {
            var mediaOk = _media.ProbeWritable();
            checks["media"] = new { status = mediaOk ? "ok" : "fail", provider = "Local" };
            if (!mediaOk) healthy = false;
        }
        catch (Exception ex)
        {
            checks["media"] = new { status = "fail", error = ex.GetType().Name };
            healthy = false;
        }

        checks["environment"] = _env.EnvironmentName;

        return new HealthCheckResult(
            healthy ? "healthy" : "unhealthy",
            DateTime.UtcNow,
            checks);
    }
}
