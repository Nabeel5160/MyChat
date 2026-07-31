using StackExchange.Redis;

namespace QuickChat.API.Services
{
    /// <summary>
    /// Rate limiting service using Redis for distributed rate limiting
    /// Implements token bucket algorithm
    /// </summary>
    public interface IRateLimitingService
    {
        Task<bool> IsAllowedAsync(string key, int maxRequests, TimeSpan window);
        Task<RateLimitInfo> GetLimitInfoAsync(string key, int maxRequests, TimeSpan window);
        Task ResetAsync(string key);
    }

    public class RateLimitingService : IRateLimitingService
    {
        private readonly IConnectionMultiplexer _redis;
        private readonly ILogger<RateLimitingService> _logger;

        public RateLimitingService(IConnectionMultiplexer redis, ILogger<RateLimitingService> logger)
        {
            _redis = redis;
            _logger = logger;
        }

        /// <summary>
        /// Check if request is allowed under rate limit
        /// </summary>
        public async Task<bool> IsAllowedAsync(string key, int maxRequests, TimeSpan window)
        {
            try
            {
                var db = _redis.GetDatabase();
                var current = await db.StringIncrementAsync(key);

                if (current == 1)
                {
                    // First request, set expiration
                    await db.KeyExpireAsync(key, window);
                }

                var allowed = current <= maxRequests;
                _logger.LogDebug($"Rate limit check for {key}: {current}/{maxRequests} - {(allowed ? "Allowed" : "Denied")}");

                return allowed;
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error checking rate limit for {key}: {ex.Message}");
                // Allow request if Redis is down (fail open)
                return true;
            }
        }

        /// <summary>
        /// Get rate limit information
        /// </summary>
        public async Task<RateLimitInfo> GetLimitInfoAsync(string key, int maxRequests, TimeSpan window)
        {
            try
            {
                var db = _redis.GetDatabase();
                var current = await db.StringGetAsync(key);
                var ttl = await db.KeyTimeToLiveAsync(key);

                var count = current.HasValue ? (int)current : 0;
                var remaining = Math.Max(0, maxRequests - count);
                var resetTime = ttl.HasValue ? DateTime.UtcNow.Add(ttl.Value) : DateTime.UtcNow.Add(window);

                return new RateLimitInfo
                {
                    Limit = maxRequests,
                    Remaining = remaining,
                    Reset = resetTime,
                    RetryAfter = !remaining > 0 ? (int)ttl?.TotalSeconds ?? (int)window.TotalSeconds : 0
                };
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error getting rate limit info for {key}: {ex.Message}");
                return new RateLimitInfo
                {
                    Limit = maxRequests,
                    Remaining = maxRequests,
                    Reset = DateTime.UtcNow.Add(window)
                };
            }
        }

        /// <summary>
        /// Reset rate limit for a key
        /// </summary>
        public async Task ResetAsync(string key)
        {
            try
            {
                var db = _redis.GetDatabase();
                await db.KeyDeleteAsync(key);
                _logger.LogDebug($"Rate limit reset for {key}");
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error resetting rate limit for {key}: {ex.Message}");
            }
        }
    }

    /// <summary>
    /// Rate limit information
    /// </summary>
    public class RateLimitInfo
    {
        public int Limit { get; set; }
        public int Remaining { get; set; }
        public DateTime Reset { get; set; }
        public int RetryAfter { get; set; }
    }
}

