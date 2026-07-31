using StackExchange.Redis;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace QuickChat.API.Services
{
    /// <summary>
    /// Redis caching service for distributed caching
    /// Supports user data, conversations, messages, and online status
    /// </summary>
    public interface ICacheService
    {
        Task<T?> GetAsync<T>(string key);
        Task SetAsync<T>(string key, T value, TimeSpan? expiration = null);
        Task RemoveAsync(string key);
        Task RemoveByPatternAsync(string pattern);
        Task<bool> ExistsAsync(string key);
        Task IncrementAsync(string key, long value = 1);
        Task DecrementAsync(string key, long value = 1);
        Task<long> GetCounterAsync(string key);
        Task SetHashAsync(string key, string field, string value);
        Task<string?> GetHashAsync(string key, string field);
        Task<Dictionary<string, string>> GetAllHashAsync(string key);
        Task RemoveHashFieldAsync(string key, string field);
        Task PublishAsync(string channel, string message);
        Task SubscribeAsync(string channel, Action<string> handler);
    }

    public class RedisCacheService : ICacheService
    {
        private readonly IConnectionMultiplexer _redis;
        private readonly ILogger<RedisCacheService> _logger;
        private readonly JsonSerializerOptions _jsonOptions;

        public RedisCacheService(IConnectionMultiplexer redis, ILogger<RedisCacheService> logger)
        {
            _redis = redis;
            _logger = logger;
            _jsonOptions = new JsonSerializerOptions
            {
                PropertyNameCaseInsensitive = true,
                DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
            };
        }

        /// <summary>
        /// Get value from cache
        /// </summary>
        public async Task<T?> GetAsync<T>(string key)
        {
            try
            {
                var db = _redis.GetDatabase();
                var value = await db.StringGetAsync(key);

                if (!value.HasValue)
                {
                    _logger.LogDebug($"Cache miss for key: {key}");
                    return default;
                }

                _logger.LogDebug($"Cache hit for key: {key}");
                return JsonSerializer.Deserialize<T>(value.ToString(), _jsonOptions);
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error getting cache key {key}: {ex.Message}");
                return default;
            }
        }

        /// <summary>
        /// Set value in cache with optional expiration
        /// </summary>
        public async Task SetAsync<T>(string key, T value, TimeSpan? expiration = null)
        {
            try
            {
                var db = _redis.GetDatabase();
                var json = JsonSerializer.Serialize(value, _jsonOptions);
                await db.StringSetAsync(key, json, expiration);
                _logger.LogDebug($"Cache set for key: {key} with expiration: {expiration?.TotalSeconds}s");
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error setting cache key {key}: {ex.Message}");
            }
        }

        /// <summary>
        /// Remove value from cache
        /// </summary>
        public async Task RemoveAsync(string key)
        {
            try
            {
                var db = _redis.GetDatabase();
                await db.KeyDeleteAsync(key);
                _logger.LogDebug($"Cache removed for key: {key}");
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error removing cache key {key}: {ex.Message}");
            }
        }

        /// <summary>
        /// Remove multiple keys by pattern
        /// </summary>
        public async Task RemoveByPatternAsync(string pattern)
        {
            try
            {
                var server = _redis.GetServer(_redis.GetEndPoints().First());
                var keys = server.Keys(pattern: pattern);
                var db = _redis.GetDatabase();

                foreach (var key in keys)
                {
                    await db.KeyDeleteAsync(key);
                }

                _logger.LogDebug($"Cache removed for pattern: {pattern}");
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error removing cache pattern {pattern}: {ex.Message}");
            }
        }

        /// <summary>
        /// Check if key exists
        /// </summary>
        public async Task<bool> ExistsAsync(string key)
        {
            try
            {
                var db = _redis.GetDatabase();
                return await db.KeyExistsAsync(key);
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error checking cache key {key}: {ex.Message}");
                return false;
            }
        }

        /// <summary>
        /// Increment counter
        /// </summary>
        public async Task IncrementAsync(string key, long value = 1)
        {
            try
            {
                var db = _redis.GetDatabase();
                await db.StringIncrementAsync(key, value);
                _logger.LogDebug($"Cache incremented for key: {key} by {value}");
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error incrementing cache key {key}: {ex.Message}");
            }
        }

        /// <summary>
        /// Decrement counter
        /// </summary>
        public async Task DecrementAsync(string key, long value = 1)
        {
            try
            {
                var db = _redis.GetDatabase();
                await db.StringDecrementAsync(key, value);
                _logger.LogDebug($"Cache decremented for key: {key} by {value}");
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error decrementing cache key {key}: {ex.Message}");
            }
        }

        /// <summary>
        /// Get counter value
        /// </summary>
        public async Task<long> GetCounterAsync(string key)
        {
            try
            {
                var db = _redis.GetDatabase();
                var value = await db.StringGetAsync(key);
                return value.HasValue ? (long)value : 0;
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error getting counter {key}: {ex.Message}");
                return 0;
            }
        }

        /// <summary>
        /// Set hash field
        /// </summary>
        public async Task SetHashAsync(string key, string field, string value)
        {
            try
            {
                var db = _redis.GetDatabase();
                await db.HashSetAsync(key, field, value);
                _logger.LogDebug($"Hash set for key: {key}, field: {field}");
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error setting hash {key}:{field}: {ex.Message}");
            }
        }

        /// <summary>
        /// Get hash field
        /// </summary>
        public async Task<string?> GetHashAsync(string key, string field)
        {
            try
            {
                var db = _redis.GetDatabase();
                var value = await db.HashGetAsync(key, field);
                return value.HasValue ? value.ToString() : null;
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error getting hash {key}:{field}: {ex.Message}");
                return null;
            }
        }

        /// <summary>
        /// Get all hash fields
        /// </summary>
        public async Task<Dictionary<string, string>> GetAllHashAsync(string key)
        {
            try
            {
                var db = _redis.GetDatabase();
                var entries = await db.HashGetAllAsync(key);
                return entries.ToDictionary(x => x.Name.ToString(), x => x.Value.ToString());
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error getting all hash {key}: {ex.Message}");
                return new Dictionary<string, string>();
            }
        }

        /// <summary>
        /// Remove hash field
        /// </summary>
        public async Task RemoveHashFieldAsync(string key, string field)
        {
            try
            {
                var db = _redis.GetDatabase();
                await db.HashDeleteAsync(key, field);
                _logger.LogDebug($"Hash field removed for key: {key}, field: {field}");
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error removing hash field {key}:{field}: {ex.Message}");
            }
        }

        /// <summary>
        /// Publish message to channel
        /// </summary>
        public async Task PublishAsync(string channel, string message)
        {
            try
            {
                var pub = _redis.GetSubscriber();
                await pub.PublishAsync(channel, message);
                _logger.LogDebug($"Message published to channel: {channel}");
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error publishing to channel {channel}: {ex.Message}");
            }
        }

        /// <summary>
        /// Subscribe to channel
        /// </summary>
        public async Task SubscribeAsync(string channel, Action<string> handler)
        {
            try
            {
                var pub = _redis.GetSubscriber();
                await pub.SubscribeAsync(channel, (ch, msg) =>
                {
                    if (!msg.IsNullOrEmpty)
                    {
                        handler(msg.ToString());
                    }
                });
                _logger.LogDebug($"Subscribed to channel: {channel}");
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error subscribing to channel {channel}: {ex.Message}");
            }
        }
    }

    /// <summary>
    /// Cache key constants
    /// </summary>
    public static class CacheKeys
    {
        // User cache keys
        public const string UserPrefix = "user:";
        public const string UserStatusPrefix = "user:status:";
        public const string UserOnlinePrefix = "user:online:";
        public const string UserContactsPrefix = "user:contacts:";

        // Conversation cache keys
        public const string ConversationPrefix = "conversation:";
        public const string ConversationListPrefix = "conversation:list:";
        public const string ConversationUnreadPrefix = "conversation:unread:";

        // Message cache keys
        public const string MessagePrefix = "message:";
        public const string MessagesPrefix = "messages:";
        public const string MessageCountPrefix = "message:count:";

        // Rate limiting keys
        public const string RateLimitPrefix = "ratelimit:";
        public const string RateLimitApiPrefix = "ratelimit:api:";

        // Session keys
        public const string SessionPrefix = "session:";
        public const string TokenPrefix = "token:";

        // Pub/Sub channels
        public const string ChatChannel = "chat:";
        public const string TypingChannel = "typing:";
        public const string OnlineChannel = "online:";
        public const string NotificationChannel = "notification:";

        // Helper methods
        public static string GetUserKey(int userId) => $"{UserPrefix}{userId}";
        public static string GetUserStatusKey(int userId) => $"{UserStatusPrefix}{userId}";
        public static string GetUserOnlineKey(int userId) => $"{UserOnlinePrefix}{userId}";
        public static string GetConversationKey(int conversationId) => $"{ConversationPrefix}{conversationId}";
        public static string GetConversationListKey(int userId) => $"{ConversationListPrefix}{userId}";
        public static string GetMessagesKey(int conversationId) => $"{MessagesPrefix}{conversationId}";
        public static string GetRateLimitKey(int userId) => $"{RateLimitPrefix}{userId}";
        public static string GetChatChannel(int conversationId) => $"{ChatChannel}{conversationId}";
        public static string GetTypingChannel(int conversationId) => $"{TypingChannel}{conversationId}";
    }
}

