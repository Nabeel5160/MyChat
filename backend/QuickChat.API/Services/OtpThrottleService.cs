using System.Collections.Concurrent;

namespace QuickChat.API.Services;

/// <summary>In-process OTP throttle (per phone). Pair with IP middleware in Program.cs.</summary>
public interface IOtpThrottleService
{
    bool TryAcquire(string phoneNumber, int maxRequests, TimeSpan window);
}

public class OtpThrottleService : IOtpThrottleService
{
    private readonly ConcurrentDictionary<string, (int Count, DateTime WindowStart)> _buckets = new();

    public bool TryAcquire(string phoneNumber, int maxRequests, TimeSpan window)
    {
        var key = Normalize(phoneNumber);
        if (string.IsNullOrEmpty(key)) return false;

        var now = DateTime.UtcNow;
        var entry = _buckets.AddOrUpdate(
            key,
            _ => (1, now),
            (_, prev) => now - prev.WindowStart > window ? (1, now) : (prev.Count + 1, prev.WindowStart));

        return entry.Count <= maxRequests;
    }

    private static string Normalize(string phone) =>
        new string((phone ?? string.Empty).Where(char.IsDigit).ToArray());
}
