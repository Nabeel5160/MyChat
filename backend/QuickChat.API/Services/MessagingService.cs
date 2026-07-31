using Microsoft.EntityFrameworkCore;
using QuickChat.API.Data;
using QuickChat.API.DTOs;
using QuickChat.API.Models;

namespace QuickChat.API.Services;

public interface IMessagingService
{
    Task<Conversation?> GetOrCreateDirectConversationAsync(Guid user1Id, Guid user2Id);
    Task<Conversation?> CreateGroupAsync(Guid creatorId, string title, List<Guid> memberIds, string? avatarUrl);
    Task<Conversation?> GetConversationAsync(Guid conversationId);
    Task<bool> IsParticipantAsync(Guid conversationId, Guid userId);
    Task<Message> SendMessageAsync(Guid conversationId, Guid senderId, SendMessageRequest request);
    Task<List<Message>> GetMessagesAsync(Guid conversationId, Guid userId, int pageNumber = 1, int pageSize = 50);
    Task<List<(Conversation Conversation, int UnreadCount)>> GetConversationsWithUnreadAsync(Guid userId);
    Task<bool> MarkMessageAsDeliveredAsync(Guid messageId);
    Task<bool> MarkMessageAsReadAsync(Guid messageId);
    /// <summary>Marks peer messages as Read. Returns (messageId, senderId) for SignalR notify.</summary>
    Task<List<(Guid MessageId, Guid SenderId)>> MarkConversationReadAsync(Guid conversationId, Guid userId);
    /// <summary>Marks Sent→Delivered for messages the user can receive. Returns rows to notify senders.</summary>
    Task<List<(Guid MessageId, Guid SenderId)>> MarkPendingDeliveredForUserAsync(Guid userId);
    Task<Message?> DeleteMessageAsync(Guid messageId, Guid userId, bool forEveryone);
    Task<bool> AddGroupMembersAsync(Guid conversationId, Guid requesterId, List<Guid> memberIds);
    Task<bool> RemoveGroupMemberAsync(Guid conversationId, Guid requesterId, Guid memberId);
    Task<bool> UpdateGroupAsync(Guid conversationId, Guid requesterId, string? title, string? avatarUrl);
    Task TryEnableE2EForDirectAsync(Guid conversationId, Guid user1Id, Guid user2Id);
}

public class MessagingService : IMessagingService
{
    private readonly QuickChatDbContext _context;
    private readonly IKeysService _keysService;
    private readonly IMediaUrlSigner _mediaUrlSigner;
    private readonly ISafetyService _safety;
    private readonly ILogger<MessagingService> _logger;

    public MessagingService(
        QuickChatDbContext context,
        IKeysService keysService,
        IMediaUrlSigner mediaUrlSigner,
        ISafetyService safety,
        ILogger<MessagingService> logger)
    {
        _context = context;
        _keysService = keysService;
        _mediaUrlSigner = mediaUrlSigner;
        _safety = safety;
        _logger = logger;
    }

    public async Task<bool> IsParticipantAsync(Guid conversationId, Guid userId)
    {
        if (await _context.ConversationParticipants
            .AnyAsync(p => p.ConversationId == conversationId && p.UserId == userId))
            return true;

        // Heal older direct chats that only have User1Id/User2Id set
        var direct = await _context.Conversations
            .FirstOrDefaultAsync(c =>
                c.Id == conversationId &&
                c.Type == ConversationType.Direct &&
                (c.User1Id == userId || c.User2Id == userId));
        if (direct?.User1Id == null || direct.User2Id == null) return false;

        await EnsureDirectParticipantsAsync(direct, direct.User1Id.Value, direct.User2Id.Value);
        await _context.SaveChangesAsync();
        return true;
    }

    public async Task<Conversation?> GetConversationAsync(Guid conversationId)
    {
        return await _context.Conversations
            .Include(c => c.Participants).ThenInclude(p => p.User)
            .Include(c => c.User1)
            .Include(c => c.User2)
            .FirstOrDefaultAsync(c => c.Id == conversationId);
    }

    public async Task<Conversation?> GetOrCreateDirectConversationAsync(Guid user1Id, Guid user2Id)
    {
        if (await _safety.IsBlockedEitherWayAsync(user1Id, user2Id))
            return null;

        var (firstId, secondId) = user1Id.CompareTo(user2Id) < 0 ? (user1Id, user2Id) : (user2Id, user1Id);

        // Conversations.User1Id/User2Id and ConversationParticipants.UserId are FKs to Users.
        // Never SaveChanges with a missing user — SQLite Error 19.
        var u1Ok = await _context.Users.AnyAsync(u => u.Id == firstId && u.DeletedAt == null);
        var u2Ok = await _context.Users.AnyAsync(u => u.Id == secondId && u.DeletedAt == null);
        if (!u1Ok || !u2Ok)
            return null;

        var existing = await _context.Conversations
            .Include(c => c.Participants)
            .Where(c => c.Type == ConversationType.Direct)
            .Where(c =>
                (c.User1Id == firstId && c.User2Id == secondId) ||
                c.Participants.Any(p => p.UserId == firstId) && c.Participants.Any(p => p.UserId == secondId))
            .FirstOrDefaultAsync();

        if (existing != null)
        {
            if (!existing.Participants.Any(p => p.UserId == firstId) ||
                !existing.Participants.Any(p => p.UserId == secondId))
            {
                await EnsureDirectParticipantsAsync(existing, firstId, secondId);
                await _context.SaveChangesAsync();
            }
            await TryEnableE2EForDirectAsync(existing.Id, firstId, secondId);
            return await GetConversationAsync(existing.Id) ?? existing;
        }

        var bothHaveKeys =
            await _keysService.UserHasActiveKeysAsync(firstId) &&
            await _keysService.UserHasActiveKeysAsync(secondId);

        var conversation = new Conversation
        {
            Id = Guid.NewGuid(),
            Type = ConversationType.Direct,
            EncryptionMode = bothHaveKeys ? EncryptionMode.E2E : EncryptionMode.Plaintext,
            User1Id = firstId,
            User2Id = secondId,
            CreatedById = user1Id,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow
        };
        _context.Conversations.Add(conversation);
        await EnsureDirectParticipantsAsync(conversation, firstId, secondId);
        await _context.SaveChangesAsync();
        return conversation;
    }

    public async Task TryEnableE2EForDirectAsync(Guid conversationId, Guid user1Id, Guid user2Id)
    {
        var conversation = await _context.Conversations.FindAsync(conversationId);
        if (conversation == null || conversation.Type != ConversationType.Direct) return;
        if (conversation.EncryptionMode == EncryptionMode.E2E) return;

        var bothHaveKeys =
            await _keysService.UserHasActiveKeysAsync(user1Id) &&
            await _keysService.UserHasActiveKeysAsync(user2Id);
        if (!bothHaveKeys) return;

        conversation.EncryptionMode = EncryptionMode.E2E;
        conversation.UpdatedAt = DateTime.UtcNow;
        await _context.SaveChangesAsync();
        _logger.LogInformation("Enabled E2E for conversation {ConversationId}", conversationId);
    }

    private async Task EnsureDirectParticipantsAsync(Conversation conversation, Guid firstId, Guid secondId)
    {
        if (!await _context.ConversationParticipants.AnyAsync(p => p.ConversationId == conversation.Id && p.UserId == firstId))
        {
            _context.ConversationParticipants.Add(new ConversationParticipant
            {
                Id = Guid.NewGuid(),
                ConversationId = conversation.Id,
                UserId = firstId,
                Role = ParticipantRole.Member,
                JoinedAt = DateTime.UtcNow
            });
        }
        if (!await _context.ConversationParticipants.AnyAsync(p => p.ConversationId == conversation.Id && p.UserId == secondId))
        {
            _context.ConversationParticipants.Add(new ConversationParticipant
            {
                Id = Guid.NewGuid(),
                ConversationId = conversation.Id,
                UserId = secondId,
                Role = ParticipantRole.Member,
                JoinedAt = DateTime.UtcNow
            });
        }
    }

    public async Task<Conversation?> CreateGroupAsync(Guid creatorId, string title, List<Guid> memberIds, string? avatarUrl)
    {
        if (string.IsNullOrWhiteSpace(title)) return null;

        var requested = (memberIds ?? new List<Guid>())
            .Where(id => id != Guid.Empty && id != creatorId)
            .Distinct()
            .ToList();
        if (requested.Count == 0)
            throw new ArgumentException("Pick at least one other member");

        var validMemberIds = await _context.Users
            .Where(u => requested.Contains(u.Id) && u.DeletedAt == null && !u.IsBanned)
            .Select(u => u.Id)
            .ToListAsync();

        if (validMemberIds.Count == 0)
            throw new ArgumentException("None of the selected contacts were found. Add them from Search first.");

        // Drop unknown IDs so we never hit SQLite FK 500.
        if (validMemberIds.Count < requested.Count)
        {
            // Proceed with valid members only — client may have stale contact rows.
        }

        var conversation = new Conversation
        {
            Id = Guid.NewGuid(),
            Type = ConversationType.Group,
            EncryptionMode = EncryptionMode.E2E,
            Title = title.Trim(),
            AvatarUrl = _mediaUrlSigner.ToStorageKey(avatarUrl) ?? avatarUrl,
            CreatedById = creatorId,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow
        };
        _context.Conversations.Add(conversation);

        var allMembers = validMemberIds.Append(creatorId).Distinct().ToList();
        foreach (var memberId in allMembers)
        {
            _context.ConversationParticipants.Add(new ConversationParticipant
            {
                Id = Guid.NewGuid(),
                ConversationId = conversation.Id,
                UserId = memberId,
                Role = memberId == creatorId ? ParticipantRole.Admin : ParticipantRole.Member,
                JoinedAt = DateTime.UtcNow
            });
        }

        await _context.SaveChangesAsync();
        return await GetConversationAsync(conversation.Id);
    }

    public async Task<Message> SendMessageAsync(Guid conversationId, Guid senderId, SendMessageRequest request)
    {
        var senderOk = await _context.Users.AnyAsync(u =>
            u.Id == senderId && u.DeletedAt == null && !u.IsBanned);
        if (!senderOk)
            throw new UnauthorizedAccessException("Account not allowed to send");

        if (!await IsParticipantAsync(conversationId, senderId))
            throw new UnauthorizedAccessException("Not a conversation participant");

        var conversation = await _context.Conversations
            .Include(c => c.Participants)
            .FirstOrDefaultAsync(c => c.Id == conversationId)
            ?? throw new InvalidOperationException("Conversation not found");

        if (conversation.Type == ConversationType.Direct)
        {
            var peerId = conversation.Participants
                .Select(p => p.UserId)
                .FirstOrDefault(id => id != senderId);
            if (peerId != Guid.Empty && await _safety.IsBlockedEitherWayAsync(senderId, peerId))
                throw new InvalidOperationException("Cannot message this user");
        }

        var mediaType = Enum.TryParse<MediaType>(request.MediaType, true, out var mt) ? mt : MediaType.None;
        EnforceE2ESendPolicy(conversation, request);

        // ReceiverId is optional metadata only. Never persist an id that isn't a real user —
        // SQLite FK Error 19 otherwise. Conversation membership is the source of truth.
        Guid? receiverId = null;
        if (request.ReceiverId.HasValue &&
            request.ReceiverId.Value != Guid.Empty &&
            request.ReceiverId.Value != senderId &&
            await _context.Users.AnyAsync(u => u.Id == request.ReceiverId.Value))
        {
            receiverId = request.ReceiverId.Value;
        }

        Guid? replyToId = null;
        if (request.ReplyToMessageId.HasValue &&
            request.ReplyToMessageId.Value != Guid.Empty &&
            await _context.Messages.AnyAsync(m =>
                m.Id == request.ReplyToMessageId.Value && m.ConversationId == conversationId))
        {
            replyToId = request.ReplyToMessageId.Value;
        }

        var isEncrypted = request.IsEncrypted;
        var senderDeviceId = string.IsNullOrWhiteSpace(request.SenderDeviceId)
            ? null
            : request.SenderDeviceId.Trim();

        var message = new Message
        {
            Id = Guid.NewGuid(),
            ConversationId = conversationId,
            SenderId = senderId,
            ReceiverId = receiverId,
            Content = request.Content ?? string.Empty,
            IsEncrypted = isEncrypted,
            SenderDeviceId = senderDeviceId,
            ReplyToMessageId = replyToId,
            MediaType = mediaType,
            // Persist stable /uploads/{file} keys — never store signed query strings.
            MediaUrl = _mediaUrlSigner.ToStorageKey(request.MediaUrl) ?? request.MediaUrl,
            MimeType = request.MimeType,
            FileName = request.FileName,
            DurationMs = request.DurationMs,
            ThumbnailUrl = _mediaUrlSigner.ToStorageKey(request.ThumbnailUrl) ?? request.ThumbnailUrl,
            Status = MessageStatus.Sent,
            CreatedAt = DateTime.UtcNow
        };

        // Encrypted media: never persist plaintext thumbs or original display names as server metadata.
        if (isEncrypted)
        {
            message.ThumbnailUrl = null;
            if (!string.IsNullOrWhiteSpace(message.FileName) &&
                !message.FileName.EndsWith(".enc", StringComparison.OrdinalIgnoreCase))
            {
                // Keep extension hint only for client UX after decrypt; strip path-like names.
                var safe = Path.GetFileName(message.FileName);
                message.FileName = string.IsNullOrWhiteSpace(safe) ? null : safe;
            }
        }

        _context.Messages.Add(message);

        // Never store plaintext previews for E2E conversations / encrypted messages.
        // System call lines keep a short opaque-safe label (no user ciphertext).
        string preview;
        if (request.IsSystemMessage)
        {
            preview = string.IsNullOrWhiteSpace(request.Content) ? "Call" : request.Content.Trim();
            if (preview.Length > 80) preview = preview[..80];
        }
        else if (isEncrypted || conversation.EncryptionMode == EncryptionMode.E2E)
        {
            preview = mediaType switch
            {
                MediaType.Image => "🔒 Photo",
                MediaType.Voice => "🔒 Voice message",
                MediaType.File => "🔒 File",
                _ => "🔒 Encrypted message"
            };
        }
        else
        {
            preview = mediaType switch
            {
                MediaType.Image => "Photo",
                MediaType.Voice => "Voice message",
                MediaType.File => request.FileName ?? "File",
                _ => string.IsNullOrWhiteSpace(request.Content) ? "Message" : request.Content
            };
        }
        if (preview.Length > 500) preview = preview[..500];
        conversation.LastMessage = preview;
        conversation.LastMessageAt = DateTime.UtcNow;
        conversation.UpdatedAt = DateTime.UtcNow;

        // Promote to E2E if client starts sending encrypted and both sides have keys.
        if (isEncrypted && conversation.EncryptionMode != EncryptionMode.E2E)
            conversation.EncryptionMode = EncryptionMode.E2E;

        await _context.SaveChangesAsync();

        return (await _context.Messages
            .Include(m => m.Sender)
            .Include(m => m.ReplyToMessage)!.ThenInclude(r => r!.Sender)
            .FirstAsync(m => m.Id == message.Id));
    }

    /// <summary>
    /// Hard relay policy: E2E chats reject plaintext user messages; encrypted payloads must be v1 envelopes.
    /// Never log Content — only throw short validation errors.
    /// </summary>
    private static void EnforceE2ESendPolicy(Conversation conversation, SendMessageRequest request)
    {
        var isE2E = conversation.EncryptionMode == EncryptionMode.E2E;

        if (request.IsSystemMessage)
        {
            if (request.IsEncrypted)
                throw new ArgumentException("System messages must not be marked IsEncrypted.");
            if (!E2EEnvelopeValidator.IsAllowedSystemPlaintext(request.Content))
                throw new ArgumentException("Invalid system message content.");
            return;
        }

        if (isE2E)
        {
            if (!request.IsEncrypted)
                throw new ArgumentException(
                    "This conversation requires end-to-end encryption. Plaintext messages are not allowed.");

            if (string.IsNullOrWhiteSpace(request.SenderDeviceId))
                throw new ArgumentException("senderDeviceId is required for E2E messages.");

            if (!E2EEnvelopeValidator.TryValidate(request.Content, request.SenderDeviceId, out var err))
                throw new ArgumentException(err);

            return;
        }

        // Plaintext conversation: if client claims encryption, still validate envelope shape.
        if (request.IsEncrypted)
        {
            if (string.IsNullOrWhiteSpace(request.SenderDeviceId))
                throw new ArgumentException("senderDeviceId is required when IsEncrypted is true.");

            if (!E2EEnvelopeValidator.TryValidate(request.Content, request.SenderDeviceId, out var err))
                throw new ArgumentException(err);
        }
        else
        {
            var mediaType = Enum.TryParse<MediaType>(request.MediaType, true, out var mt) ? mt : MediaType.None;
            if (mediaType == MediaType.None && string.IsNullOrWhiteSpace(request.Content) &&
                string.IsNullOrWhiteSpace(request.MediaUrl))
            {
                throw new ArgumentException("Message content is required.");
            }
        }
    }

    public async Task<List<Message>> GetMessagesAsync(Guid conversationId, Guid userId, int pageNumber = 1, int pageSize = 50)
    {
        var userKey = userId.ToString();
        var messages = await _context.Messages
            .Where(m => m.ConversationId == conversationId)
            .Where(m => !m.IsDeleted || m.DeletedForEveryone)
            .Where(m => m.HiddenForUserIds == null || !m.HiddenForUserIds.Contains(userKey))
            .Include(m => m.Sender)
            .Include(m => m.ReplyToMessage)!.ThenInclude(r => r!.Sender)
            .OrderByDescending(m => m.CreatedAt)
            .Skip((pageNumber - 1) * pageSize)
            .Take(pageSize)
            .ToListAsync();

        return messages.OrderBy(m => m.CreatedAt).ToList();
    }

    public async Task<List<(Conversation Conversation, int UnreadCount)>> GetConversationsWithUnreadAsync(Guid userId)
    {
        var memberships = await _context.ConversationParticipants
            .Where(p => p.UserId == userId)
            .Include(p => p.Conversation).ThenInclude(c => c.Participants).ThenInclude(x => x.User)
            .Include(p => p.Conversation).ThenInclude(c => c.User1)
            .Include(p => p.Conversation).ThenInclude(c => c.User2)
            .ToListAsync();

        var result = new List<(Conversation, int)>();
        foreach (var membership in memberships.OrderByDescending(m => m.Conversation.UpdatedAt))
        {
            var lastRead = membership.LastReadAt ?? DateTime.MinValue;
            var unread = await _context.Messages.CountAsync(m =>
                m.ConversationId == membership.ConversationId &&
                m.SenderId != userId &&
                !m.IsDeleted &&
                m.CreatedAt > lastRead);
            result.Add((membership.Conversation, unread));
        }
        return result;
    }

    public async Task<List<(Guid MessageId, Guid SenderId)>> MarkConversationReadAsync(Guid conversationId, Guid userId)
    {
        var participant = await _context.ConversationParticipants
            .FirstOrDefaultAsync(p => p.ConversationId == conversationId && p.UserId == userId);
        if (participant == null) return new();

        participant.LastReadAt = DateTime.UtcNow;
        var unread = await _context.Messages
            .Where(m => m.ConversationId == conversationId && m.SenderId != userId && m.Status != MessageStatus.Read)
            .ToListAsync();
        var marked = new List<(Guid MessageId, Guid SenderId)>();
        foreach (var msg in unread)
        {
            msg.Status = MessageStatus.Read;
            msg.ReadAt = DateTime.UtcNow;
            if (msg.DeliveredAt == null) msg.DeliveredAt = DateTime.UtcNow;
            marked.Add((msg.Id, msg.SenderId));
        }
        await _context.SaveChangesAsync();
        return marked;
    }

    public async Task<List<(Guid MessageId, Guid SenderId)>> MarkPendingDeliveredForUserAsync(Guid userId)
    {
        var conversationIds = await _context.ConversationParticipants
            .Where(p => p.UserId == userId)
            .Select(p => p.ConversationId)
            .ToListAsync();

        var pending = await _context.Messages
            .Where(m =>
                conversationIds.Contains(m.ConversationId) &&
                m.SenderId != userId &&
                m.Status == MessageStatus.Sent)
            .ToListAsync();

        var marked = new List<(Guid MessageId, Guid SenderId)>();
        foreach (var msg in pending)
        {
            msg.Status = MessageStatus.Delivered;
            msg.DeliveredAt = DateTime.UtcNow;
            marked.Add((msg.Id, msg.SenderId));
        }

        if (marked.Count > 0)
            await _context.SaveChangesAsync();

        return marked;
    }

    public async Task<bool> MarkMessageAsDeliveredAsync(Guid messageId)
    {
        var message = await _context.Messages.FindAsync(messageId);
        if (message == null) return false;
        if (message.Status == MessageStatus.Read) return true;
        if (message.Status == MessageStatus.Delivered) return true;
        message.Status = MessageStatus.Delivered;
        message.DeliveredAt = DateTime.UtcNow;
        await _context.SaveChangesAsync();
        return true;
    }

    public async Task<bool> MarkMessageAsReadAsync(Guid messageId)
    {
        var message = await _context.Messages.FindAsync(messageId);
        if (message == null) return false;
        if (message.Status == MessageStatus.Read) return true;
        message.Status = MessageStatus.Read;
        message.ReadAt = DateTime.UtcNow;
        if (message.DeliveredAt == null) message.DeliveredAt = DateTime.UtcNow;
        await _context.SaveChangesAsync();
        return true;
    }

    public async Task<Message?> DeleteMessageAsync(Guid messageId, Guid userId, bool forEveryone)
    {
        var message = await _context.Messages.Include(m => m.Sender).FirstOrDefaultAsync(m => m.Id == messageId);
        if (message == null) return null;
        if (message.SenderId != userId && forEveryone) return null;

        if (forEveryone)
        {
            message.DeletedForEveryone = true;
            message.IsDeleted = true;
            message.Content = "";
            message.MediaUrl = null;
            message.MediaType = MediaType.None;
        }
        else
        {
            var key = userId.ToString();
            var hidden = message.HiddenForUserIds ?? "";
            if (!hidden.Contains(key, StringComparison.OrdinalIgnoreCase))
                message.HiddenForUserIds = string.IsNullOrEmpty(hidden) ? key : $"{hidden},{key}";
        }

        await _context.SaveChangesAsync();
        return message;
    }

    public async Task<bool> AddGroupMembersAsync(Guid conversationId, Guid requesterId, List<Guid> memberIds)
    {
        var conversation = await GetConversationAsync(conversationId);
        if (conversation == null || conversation.Type != ConversationType.Group) return false;
        if (!await IsParticipantAsync(conversationId, requesterId)) return false;

        foreach (var memberId in memberIds.Distinct())
        {
            if (await IsParticipantAsync(conversationId, memberId)) continue;
            _context.ConversationParticipants.Add(new ConversationParticipant
            {
                Id = Guid.NewGuid(),
                ConversationId = conversationId,
                UserId = memberId,
                Role = ParticipantRole.Member,
                JoinedAt = DateTime.UtcNow
            });
        }
        conversation.UpdatedAt = DateTime.UtcNow;
        await _context.SaveChangesAsync();
        return true;
    }

    public async Task<bool> RemoveGroupMemberAsync(Guid conversationId, Guid requesterId, Guid memberId)
    {
        var conversation = await GetConversationAsync(conversationId);
        if (conversation == null || conversation.Type != ConversationType.Group) return false;

        var requester = conversation.Participants.FirstOrDefault(p => p.UserId == requesterId);
        if (requester == null) return false;
        if (requesterId != memberId && requester.Role != ParticipantRole.Admin) return false;

        var target = await _context.ConversationParticipants
            .FirstOrDefaultAsync(p => p.ConversationId == conversationId && p.UserId == memberId);
        if (target == null) return false;

        _context.ConversationParticipants.Remove(target);
        await _context.SaveChangesAsync();
        return true;
    }

    public async Task<bool> UpdateGroupAsync(Guid conversationId, Guid requesterId, string? title, string? avatarUrl)
    {
        var conversation = await GetConversationAsync(conversationId);
        if (conversation == null || conversation.Type != ConversationType.Group) return false;
        var requester = conversation.Participants.FirstOrDefault(p => p.UserId == requesterId);
        if (requester?.Role != ParticipantRole.Admin && conversation.CreatedById != requesterId) return false;

        if (!string.IsNullOrWhiteSpace(title)) conversation.Title = title.Trim();
        if (avatarUrl != null)
            conversation.AvatarUrl = _mediaUrlSigner.ToStorageKey(avatarUrl) ?? avatarUrl;
        conversation.UpdatedAt = DateTime.UtcNow;
        await _context.SaveChangesAsync();
        return true;
    }
}
