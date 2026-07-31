namespace QuickChat.API.Services
{
    /// <summary>
    /// User service with Redis caching for scalability
    /// Caches user data, contacts, and online status
    /// </summary>
    public interface IUserServiceCached
    {
        Task<UserDto?> GetUserByIdAsync(int userId);
        Task<UserDto?> GetUserByPhoneAsync(string phone);
        Task<List<UserDto>> SearchUsersAsync(string query, int limit = 10);
        Task<List<UserDto>> GetUserContactsAsync(int userId);
        Task<bool> SetUserOnlineStatusAsync(int userId, bool isOnline);
        Task<bool> IsUserOnlineAsync(int userId);
        Task InvalidateUserCacheAsync(int userId);
        Task UpdateUserStatusAsync(int userId, string status);
        Task<Dictionary<int, bool>> GetUsersOnlineStatusAsync(List<int> userIds);
    }

    public class UserServiceCached : IUserServiceCached
    {
        private readonly QuickChatDbContext _context;
        private readonly ICacheService _cacheService;
        private readonly ILogger<UserServiceCached> _logger;
        private const int UserCacheTtlMinutes = 60;
        private const int OnlineStatusTtlMinutes = 5;

        public UserServiceCached(
            QuickChatDbContext context,
            ICacheService cacheService,
            ILogger<UserServiceCached> logger)
        {
            _context = context;
            _cacheService = cacheService;
            _logger = logger;
        }

        /// <summary>
        /// Get user by ID with caching
        /// </summary>
        public async Task<UserDto?> GetUserByIdAsync(int userId)
        {
            try
            {
                var cacheKey = CacheKeys.GetUserKey(userId);

                // Try to get from cache
                var cachedUser = await _cacheService.GetAsync<UserDto>(cacheKey);
                if (cachedUser != null)
                {
                    _logger.LogDebug($"User {userId} retrieved from cache");
                    return cachedUser;
                }

                // Get from database
                var user = await _context.Users
                    .Where(u => u.Id == userId)
                    .Select(u => new UserDto
                    {
                        Id = u.Id,
                        Phone = u.Phone,
                        Name = u.Name,
                        Status = u.Status,
                        AvatarUrl = u.AvatarUrl,
                        LastSeen = u.LastSeen,
                        CreatedAt = u.CreatedAt
                    })
                    .FirstOrDefaultAsync();

                if (user != null)
                {
                    // Cache the user
                    await _cacheService.SetAsync(
                        cacheKey,
                        user,
                        TimeSpan.FromMinutes(UserCacheTtlMinutes));
                    _logger.LogDebug($"User {userId} cached");
                }

                return user;
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error getting user {userId}: {ex.Message}");
                return null;
            }
        }

        /// <summary>
        /// Get user by phone number
        /// </summary>
        public async Task<UserDto?> GetUserByPhoneAsync(string phone)
        {
            try
            {
                var user = await _context.Users
                    .Where(u => u.Phone == phone)
                    .Select(u => new UserDto
                    {
                        Id = u.Id,
                        Phone = u.Phone,
                        Name = u.Name,
                        Status = u.Status,
                        AvatarUrl = u.AvatarUrl,
                        LastSeen = u.LastSeen,
                        CreatedAt = u.CreatedAt
                    })
                    .FirstOrDefaultAsync();

                if (user != null)
                {
                    // Cache by ID
                    var cacheKey = CacheKeys.GetUserKey(user.Id);
                    await _cacheService.SetAsync(
                        cacheKey,
                        user,
                        TimeSpan.FromMinutes(UserCacheTtlMinutes));
                }

                return user;
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error getting user by phone {phone}: {ex.Message}");
                return null;
            }
        }

        /// <summary>
        /// Search users by name or phone
        /// </summary>
        public async Task<List<UserDto>> SearchUsersAsync(string query, int limit = 10)
        {
            try
            {
                var users = await _context.Users
                    .Where(u => u.Name.Contains(query) || u.Phone.Contains(query))
                    .Take(limit)
                    .Select(u => new UserDto
                    {
                        Id = u.Id,
                        Phone = u.Phone,
                        Name = u.Name,
                        Status = u.Status,
                        AvatarUrl = u.AvatarUrl,
                        LastSeen = u.LastSeen,
                        CreatedAt = u.CreatedAt
                    })
                    .ToListAsync();

                // Cache each user
                foreach (var user in users)
                {
                    var cacheKey = CacheKeys.GetUserKey(user.Id);
                    await _cacheService.SetAsync(
                        cacheKey,
                        user,
                        TimeSpan.FromMinutes(UserCacheTtlMinutes));
                }

                return users;
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error searching users: {ex.Message}");
                return new List<UserDto>();
            }
        }

        /// <summary>
        /// Get user's contacts
        /// </summary>
        public async Task<List<UserDto>> GetUserContactsAsync(int userId)
        {
            try
            {
                var cacheKey = CacheKeys.GetUserContactsPrefix + userId;

                // Try to get from cache
                var cachedContacts = await _cacheService.GetAsync<List<UserDto>>(cacheKey);
                if (cachedContacts != null)
                {
                    _logger.LogDebug($"Contacts for user {userId} retrieved from cache");
                    return cachedContacts;
                }

                // Get from database
                var contacts = await _context.Contacts
                    .Where(c => c.UserId == userId)
                    .Include(c => c.ContactUser)
                    .Select(c => new UserDto
                    {
                        Id = c.ContactUser.Id,
                        Phone = c.ContactUser.Phone,
                        Name = c.ContactUser.Name,
                        Status = c.ContactUser.Status,
                        AvatarUrl = c.ContactUser.AvatarUrl,
                        LastSeen = c.ContactUser.LastSeen,
                        CreatedAt = c.ContactUser.CreatedAt
                    })
                    .ToListAsync();

                // Cache the contacts
                await _cacheService.SetAsync(
                    cacheKey,
                    contacts,
                    TimeSpan.FromMinutes(UserCacheTtlMinutes));

                return contacts;
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error getting contacts for user {userId}: {ex.Message}");
                return new List<UserDto>();
            }
        }

        /// <summary>
        /// Set user online status
        /// </summary>
        public async Task<bool> SetUserOnlineStatusAsync(int userId, bool isOnline)
        {
            try
            {
                var cacheKey = CacheKeys.GetUserOnlineKey(userId);

                if (isOnline)
                {
                    await _cacheService.SetAsync(
                        cacheKey,
                        true,
                        TimeSpan.FromMinutes(OnlineStatusTtlMinutes));
                }
                else
                {
                    await _cacheService.RemoveAsync(cacheKey);
                }

                _logger.LogDebug($"User {userId} online status set to {isOnline}");
                return true;
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error setting online status for user {userId}: {ex.Message}");
                return false;
            }
        }

        /// <summary>
        /// Check if user is online
        /// </summary>
        public async Task<bool> IsUserOnlineAsync(int userId)
        {
            try
            {
                var cacheKey = CacheKeys.GetUserOnlineKey(userId);
                return await _cacheService.ExistsAsync(cacheKey);
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error checking online status for user {userId}: {ex.Message}");
                return false;
            }
        }

        /// <summary>
        /// Invalidate user cache
        /// </summary>
        public async Task InvalidateUserCacheAsync(int userId)
        {
            try
            {
                var userCacheKey = CacheKeys.GetUserKey(userId);
                var contactsCacheKey = CacheKeys.GetUserContactsPrefix + userId;
                var statusCacheKey = CacheKeys.GetUserStatusKey(userId);

                await _cacheService.RemoveAsync(userCacheKey);
                await _cacheService.RemoveAsync(contactsCacheKey);
                await _cacheService.RemoveAsync(statusCacheKey);

                _logger.LogDebug($"Cache invalidated for user {userId}");
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error invalidating cache for user {userId}: {ex.Message}");
            }
        }

        /// <summary>
        /// Update user status
        /// </summary>
        public async Task UpdateUserStatusAsync(int userId, string status)
        {
            try
            {
                var user = await _context.Users.FindAsync(userId);
                if (user != null)
                {
                    user.Status = status;
                    user.LastSeen = DateTime.UtcNow;
                    await _context.SaveChangesAsync();

                    // Invalidate cache
                    await InvalidateUserCacheAsync(userId);

                    _logger.LogDebug($"User {userId} status updated to {status}");
                }
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error updating user status for {userId}: {ex.Message}");
            }
        }

        /// <summary>
        /// Get online status for multiple users
        /// </summary>
        public async Task<Dictionary<int, bool>> GetUsersOnlineStatusAsync(List<int> userIds)
        {
            try
            {
                var result = new Dictionary<int, bool>();

                foreach (var userId in userIds)
                {
                    var isOnline = await IsUserOnlineAsync(userId);
                    result[userId] = isOnline;
                }

                return result;
            }
            catch (Exception ex)
            {
                _logger.LogError($"Error getting online status for users: {ex.Message}");
                return new Dictionary<int, bool>();
            }
        }
    }

    /// <summary>
    /// User DTO
    /// </summary>
    public class UserDto
    {
        public int Id { get; set; }
        public string Phone { get; set; }
        public string Name { get; set; }
        public string? Status { get; set; }
        public string? AvatarUrl { get; set; }
        public DateTime? LastSeen { get; set; }
        public DateTime CreatedAt { get; set; }
    }
}

