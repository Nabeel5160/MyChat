using Microsoft.EntityFrameworkCore;
using QuickChat.API.Data;
using QuickChat.API.Models;

namespace QuickChat.API.Services;

public interface IUserService
{
    Task<User?> GetUserByIdAsync(Guid userId);
    Task<User?> GetUserByPhoneAsync(string phoneNumber);
    Task<List<User>> SearchUsersAsync(string query, Guid? excludeUserId = null);
    Task<bool> AddContactAsync(Guid userId, Guid contactUserId);
    Task<List<Contact>> GetContactsAsync(Guid userId);
    Task<bool> UpdateUserProfileAsync(Guid userId, string fullName, string? status, string? profilePictureUrl);
    Task<bool> UpdateLastSeenAsync(Guid userId);
    Task SetOnlineAsync(Guid userId, bool isOnline);
    Task RegisterDeviceTokenAsync(Guid userId, string deviceToken, string? clientDeviceId = null);
}

public class UserService : IUserService
{
    private readonly QuickChatDbContext _context;
    private readonly IMediaUrlSigner _mediaUrlSigner;
    private readonly ILogger<UserService> _logger;

    public UserService(QuickChatDbContext context, IMediaUrlSigner mediaUrlSigner, ILogger<UserService> logger)
    {
        _context = context;
        _mediaUrlSigner = mediaUrlSigner;
        _logger = logger;
    }

    public async Task<User?> GetUserByIdAsync(Guid userId)
    {
        try
        {
            return await _context.Users.FirstOrDefaultAsync(u =>
                u.Id == userId && u.DeletedAt == null && !u.IsBanned);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error getting user by ID");
            return null;
        }
    }

    public async Task<User?> GetUserByPhoneAsync(string phoneNumber)
    {
        try
        {
            return await _context.Users
                .FirstOrDefaultAsync(u => u.PhoneNumber == phoneNumber && u.DeletedAt == null);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error getting user by phone");
            return null;
        }
    }

    public async Task<List<User>> SearchUsersAsync(string query, Guid? excludeUserId = null)
    {
        try
        {
            var searchQuery = query.ToLower();
            var users = await _context.Users
                .Where(u =>
                    u.DeletedAt == null &&
                    (u.FullName.ToLower().Contains(searchQuery) ||
                     u.PhoneNumber.Contains(searchQuery)) &&
                    (excludeUserId == null || u.Id != excludeUserId) &&
                    u.IsPhoneVerified)
                .Take(40)
                .ToListAsync();

            if (excludeUserId is Guid me)
            {
                var hide = await _context.UserBlocks
                    .Where(b => b.BlockerId == me || b.BlockedUserId == me)
                    .Select(b => b.BlockerId == me ? b.BlockedUserId : b.BlockerId)
                    .ToListAsync();
                var hideSet = hide.ToHashSet();
                users = users.Where(u => !hideSet.Contains(u.Id)).Take(20).ToList();
            }
            else
            {
                users = users.Take(20).ToList();
            }

            return users;
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error searching users");
            return new List<User>();
        }
    }

    public async Task<bool> AddContactAsync(Guid userId, Guid contactUserId)
    {
        try
        {
            if (contactUserId == Guid.Empty || contactUserId == userId)
                return false;

            if (!await _context.Users.AnyAsync(u => u.Id == contactUserId && u.DeletedAt == null))
                return false;

            if (await _context.UserBlocks.AnyAsync(b =>
                    (b.BlockerId == userId && b.BlockedUserId == contactUserId) ||
                    (b.BlockerId == contactUserId && b.BlockedUserId == userId)))
                return false;

            var changed = false;

            var existingContact = await _context.Contacts
                .FirstOrDefaultAsync(c => c.UserId == userId && c.ContactUserId == contactUserId);

            if (existingContact == null)
            {
                _context.Contacts.Add(new Contact
                {
                    Id = Guid.NewGuid(),
                    UserId = userId,
                    ContactUserId = contactUserId,
                    CreatedAt = DateTime.UtcNow
                });
                changed = true;
            }

            // Mutual contact so Status / peer lists are symmetric
            var reverse = await _context.Contacts
                .FirstOrDefaultAsync(c => c.UserId == contactUserId && c.ContactUserId == userId);
            if (reverse == null)
            {
                _context.Contacts.Add(new Contact
                {
                    Id = Guid.NewGuid(),
                    UserId = contactUserId,
                    ContactUserId = userId,
                    CreatedAt = DateTime.UtcNow
                });
                changed = true;
            }

            if (changed)
                await _context.SaveChangesAsync();

            return true;
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error adding contact");
            return false;
        }
    }

    public async Task<List<Contact>> GetContactsAsync(Guid userId)
    {
        try
        {
            // Backfill: anyone who already added this user becomes a mutual contact
            var inboundOtherIds = await _context.Contacts
                .Where(c => c.ContactUserId == userId)
                .Select(c => c.UserId)
                .ToListAsync();

            var existingOutbound = await _context.Contacts
                .Where(c => c.UserId == userId)
                .Select(c => c.ContactUserId)
                .ToListAsync();
            var outboundSet = existingOutbound.ToHashSet();

            var added = false;
            foreach (var otherId in inboundOtherIds)
            {
                if (outboundSet.Contains(otherId)) continue;
                _context.Contacts.Add(new Contact
                {
                    Id = Guid.NewGuid(),
                    UserId = userId,
                    ContactUserId = otherId,
                    CreatedAt = DateTime.UtcNow
                });
                outboundSet.Add(otherId);
                added = true;
            }
            if (added)
                await _context.SaveChangesAsync();

            var contacts = await _context.Contacts
                .Where(c => c.UserId == userId)
                .Include(c => c.ContactUser)
                .OrderBy(c => c.ContactUser.FullName)
                .ToListAsync();

            return contacts;
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error getting contacts");
            return new List<Contact>();
        }
    }

    public async Task<bool> UpdateUserProfileAsync(Guid userId, string fullName, string? status, string? profilePictureUrl)
    {
        try
        {
            var user = await _context.Users.FindAsync(userId);
            if (user == null)
            {
                return false;
            }

            user.FullName = fullName;
            user.Status = status;
            if (profilePictureUrl != null)
            {
                user.ProfilePictureUrl = _mediaUrlSigner.ToStorageKey(profilePictureUrl) ?? profilePictureUrl;
            }
            user.UpdatedAt = DateTime.UtcNow;

            await _context.SaveChangesAsync();
            return true;
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error updating user profile");
            return false;
        }
    }

    public async Task<bool> UpdateLastSeenAsync(Guid userId)
    {
        try
        {
            var user = await _context.Users.FindAsync(userId);
            if (user == null)
            {
                return false;
            }

            user.LastSeenAt = DateTime.UtcNow;
            await _context.SaveChangesAsync();
            return true;
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error updating last seen");
            return false;
        }
    }

    public async Task SetOnlineAsync(Guid userId, bool isOnline)
    {
        var user = await _context.Users.FindAsync(userId);
        if (user == null) return;
        user.IsOnline = isOnline;
        user.LastSeenAt = DateTime.UtcNow;
        await _context.SaveChangesAsync();
    }

    public async Task RegisterDeviceTokenAsync(Guid userId, string deviceToken, string? clientDeviceId = null)
    {
        var user = await _context.Users.FindAsync(userId);
        if (user == null) return;
        user.DeviceToken = deviceToken;

        if (!string.IsNullOrWhiteSpace(clientDeviceId))
        {
            var device = await _context.Devices
                .FirstOrDefaultAsync(d => d.UserId == userId && d.ClientDeviceId == clientDeviceId.Trim());
            if (device != null)
            {
                device.PushToken = deviceToken;
                device.LastSeenAt = DateTime.UtcNow;
            }
        }

        await _context.SaveChangesAsync();
    }
}
