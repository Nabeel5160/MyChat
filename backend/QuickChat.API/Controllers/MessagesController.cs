using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.SignalR;
using QuickChat.API.DTOs;
using QuickChat.API.Hubs;
using QuickChat.API.Models;
using QuickChat.API.Services;

namespace QuickChat.API.Controllers;

[ApiController]
[Route("api/[controller]")]
[Authorize]
public class MessagesController : ControllerBase
{
    private readonly IMessagingService _messagingService;
    private readonly IUserService _userService;
    private readonly IHubContext<ChatHub> _hub;
    private readonly IPushService _pushService;
    private readonly IMediaUrlSigner _mediaUrlSigner;
    private readonly ILogger<MessagesController> _logger;

    public MessagesController(
        IMessagingService messagingService,
        IUserService userService,
        IHubContext<ChatHub> hub,
        IPushService pushService,
        IMediaUrlSigner mediaUrlSigner,
        ILogger<MessagesController> logger)
    {
        _messagingService = messagingService;
        _userService = userService;
        _hub = hub;
        _pushService = pushService;
        _mediaUrlSigner = mediaUrlSigner;
        _logger = logger;
    }

    private Guid GetUserId() =>
        Guid.Parse(User.FindFirst(ClaimTypes.NameIdentifier)?.Value ?? Guid.Empty.ToString());

    [HttpGet("conversations")]
    public async Task<IActionResult> GetConversations()
    {
        var userId = GetUserId();
        var rows = await _messagingService.GetConversationsWithUnreadAsync(userId);
        var dtos = rows.Select(r => MapConversation(r.Conversation, userId, r.UnreadCount)).ToList();
        return Ok(dtos);
    }

    [HttpGet("conversations/{conversationId}")]
    public async Task<IActionResult> GetConversationMessages(Guid conversationId, [FromQuery] int pageNumber = 1, [FromQuery] int pageSize = 50)
    {
        var userId = GetUserId();
        if (!await _messagingService.IsParticipantAsync(conversationId, userId))
            return Forbid();

        var messages = await _messagingService.GetMessagesAsync(conversationId, userId, pageNumber, pageSize);
        var markedRead = await _messagingService.MarkConversationReadAsync(conversationId, userId);

        foreach (var (messageId, senderId) in markedRead)
        {
            await _hub.Clients.Group($"user:{senderId}").SendAsync("MessageRead", new
            {
                messageId = messageId.ToString(),
                status = "Read"
            });
        }

        return Ok(new ConversationMessagesResponse
        {
            ConversationId = conversationId,
            Messages = messages.Select(MapMessage).ToList()
        });
    }

    [HttpPost("conversations/{conversationId}/read")]
    public async Task<IActionResult> MarkConversationRead(Guid conversationId)
    {
        var userId = GetUserId();
        if (!await _messagingService.IsParticipantAsync(conversationId, userId))
            return Forbid();
        var markedRead = await _messagingService.MarkConversationReadAsync(conversationId, userId);
        foreach (var (messageId, senderId) in markedRead)
        {
            await _hub.Clients.Group($"user:{senderId}").SendAsync("MessageRead", new
            {
                messageId = messageId.ToString(),
                status = "Read"
            });
        }
        return Ok(new GenericResponse { Success = true, Message = "Marked read" });
    }

    [HttpPost("send")]
    public async Task<IActionResult> SendMessage([FromBody] SendMessageRequest request)
    {
        try
        {
            var senderId = GetUserId();
            var sender = await _userService.GetUserByIdAsync(senderId);
            if (sender == null)
            {
                return Unauthorized(new GenericResponse
                {
                    Success = false,
                    Message = "Your account was reset. Log out and sign in again with OTP."
                });
            }

            Conversation? conversation = null;

            if (request.ConversationId.HasValue)
            {
                conversation = await _messagingService.GetConversationAsync(request.ConversationId.Value);
                if (conversation == null || !await _messagingService.IsParticipantAsync(conversation.Id, senderId))
                    return BadRequest(new GenericResponse { Success = false, Message = "Invalid conversation" });
            }
            else if (request.ReceiverId.HasValue || !string.IsNullOrWhiteSpace(request.ReceiverPhone))
            {
                var receiver = await ResolveReceiverAsync(request);
                if (receiver == null)
                {
                    return BadRequest(new GenericResponse
                    {
                        Success = false,
                        Message = "Recipient user not found. Search again or re-add the contact."
                    });
                }

                request.ReceiverId = receiver.Id;
                conversation = await _messagingService.GetOrCreateDirectConversationAsync(senderId, receiver.Id);
                if (conversation == null)
                {
                    return BadRequest(new GenericResponse
                    {
                        Success = false,
                        Message = "Could not start chat with this user. Try searching again."
                    });
                }
            }
            else
            {
                return BadRequest(new GenericResponse { Success = false, Message = "ReceiverId or ConversationId required" });
            }

            if (conversation == null)
                return StatusCode(500, new GenericResponse { Success = false, Message = "Error creating conversation" });

            conversation = await _messagingService.GetConversationAsync(conversation.Id) ?? conversation;

            // Prefer peer from participants; User1/User2 can be stale on older rows.
            if (conversation.Type == ConversationType.Direct && !request.ReceiverId.HasValue)
            {
                var peerId = conversation.Participants?
                    .Select(p => p.UserId)
                    .FirstOrDefault(id => id != senderId);
                if (peerId != Guid.Empty)
                    request.ReceiverId = peerId;
                else if (conversation.User1Id == senderId)
                    request.ReceiverId = conversation.User2Id;
                else if (conversation.User2Id == senderId)
                    request.ReceiverId = conversation.User1Id;
            }

            // Clients must never set IsSystemMessage — only CallEventNotifier may.
            request.IsSystemMessage = false;

            var message = await _messagingService.SendMessageAsync(conversation.Id, senderId, request);
            var dto = MapMessage(message);

            _logger.LogInformation(
                "[E2E] SignalR broadcast messageId={MessageId} conversationId={ConversationId} isEncrypted={IsEncrypted} senderDeviceId={SenderDeviceId}",
                dto.Id,
                dto.ConversationId,
                dto.IsEncrypted,
                dto.SenderDeviceId);

            try
            {
                await _hub.Clients.Group(conversation.Id.ToString()).SendAsync("ReceiveMessage", dto);
            }
            catch (Exception hubEx)
            {
                _logger.LogWarning(hubEx, "[E2E] SignalR broadcast failed for conversation {ConversationId}", conversation.Id);
            }

            var recipientIds = conversation.Participants?
                .Where(p => p.UserId != senderId)
                .Select(p => p.UserId)
                .ToList() ?? new List<Guid>();

            if (recipientIds.Count == 0 && request.ReceiverId.HasValue)
                recipientIds.Add(request.ReceiverId.Value);

            // Never put message Content (plaintext or ciphertext) in push bodies.
            var pushBody = BuildOpaquePushBody(dto, conversation.EncryptionMode);

            foreach (var recipientId in recipientIds)
            {
                try
                {
                    await _hub.Clients.Group($"user:{recipientId}").SendAsync("ReceiveMessage", dto);
                    _logger.LogInformation(
                        "[E2E] SignalR user push messageId={MessageId} recipientId={RecipientId}",
                        dto.Id,
                        recipientId);
                }
                catch (Exception hubEx)
                {
                    _logger.LogWarning(hubEx, "[E2E] SignalR user push failed for {UserId}", recipientId);
                }

                try
                {
                    // Opaque body only — never ciphertext/plaintext. channelId=messages via PushService.
                    await _pushService.SendToUserAsync(
                        recipientId,
                        message.Sender?.FullName ?? "DailyChat",
                        pushBody,
                        new
                        {
                            type = "message",
                            conversationId = conversation.Id,
                            messageId = message.Id,
                            senderName = message.Sender?.FullName ?? "DailyChat"
                        },
                        channelId: "messages");
                }
                catch (Exception pushEx)
                {
                    _logger.LogWarning(pushEx, "Push notification failed for {UserId}", recipientId);
                }
            }

            return Ok(new { success = true, message = dto });
        }
        catch (UnauthorizedAccessException)
        {
            return Forbid();
        }
        catch (ArgumentException ex)
        {
            // Validation errors only — message text must never include request.Content.
            _logger.LogWarning("Send rejected for user {UserId}: {Reason}", GetUserId(), ex.Message);
            return BadRequest(new GenericResponse { Success = false, Message = ex.Message });
        }
        catch (Exception ex)
        {
            // Do not log or return message Content / envelope bodies.
            _logger.LogError(ex, "Error sending message (conversation {ConversationId})", request.ConversationId);
            var detail = ex.InnerException?.Message ?? ex.Message;
            if (detail.Length > 200) detail = detail[..200];
            return StatusCode(500, new GenericResponse
            {
                Success = false,
                Message = $"Send failed: {detail}"
            });
        }
    }

    /// <summary>Push bodies are always opaque labels — never Content (plaintext or ciphertext).</summary>
    private static string BuildOpaquePushBody(MessageDto dto, EncryptionMode mode)
    {
        var media = dto.MediaType ?? "None";
        var isMedia = !media.Equals("None", StringComparison.OrdinalIgnoreCase);

        if (dto.IsEncrypted || mode == EncryptionMode.E2E)
        {
            if (!isMedia) return "Encrypted message";
            return media.ToLowerInvariant() switch
            {
                "image" => "Encrypted photo",
                "voice" => "Encrypted voice message",
                "file" => "Encrypted file",
                _ => $"Encrypted {media.ToLowerInvariant()}"
            };
        }

        if (!isMedia) return "New message";
        return media.ToLowerInvariant() switch
        {
            "image" => "Photo",
            "voice" => "Voice message",
            "file" => "File",
            _ => "New message"
        };
    }

    [HttpPost("{messageId}/delivered")]
    public async Task<IActionResult> MarkAsDelivered(Guid messageId)
    {
        var success = await _messagingService.MarkMessageAsDeliveredAsync(messageId);
        if (!success) return Ok(new GenericResponse { Success = false, Message = "Message not found" });
        await _hub.Clients.All.SendAsync("MessageDelivered", new { messageId = messageId.ToString(), status = "Delivered" });
        return Ok(new GenericResponse { Success = true, Message = "Message marked as delivered" });
    }

    [HttpPost("{messageId}/read")]
    public async Task<IActionResult> MarkAsRead(Guid messageId)
    {
        var success = await _messagingService.MarkMessageAsReadAsync(messageId);
        if (!success) return Ok(new GenericResponse { Success = false, Message = "Message not found" });
        await _hub.Clients.All.SendAsync("MessageRead", new { messageId = messageId.ToString(), status = "Read" });
        return Ok(new GenericResponse { Success = true, Message = "Message marked as read" });
    }

    [HttpDelete("{messageId}")]
    public async Task<IActionResult> DeleteMessage(Guid messageId, [FromQuery] bool? forEveryone = null, [FromBody] DeleteMessageRequest? request = null)
    {
        var userId = GetUserId();
        var everyone = forEveryone ?? request?.ForEveryone ?? false;
        var message = await _messagingService.DeleteMessageAsync(messageId, userId, everyone);
        if (message == null) return BadRequest(new GenericResponse { Success = false, Message = "Cannot delete message" });

        var dto = MapMessage(message);
        if (everyone)
            await _hub.Clients.Group(message.ConversationId.ToString()).SendAsync("MessageDeleted", dto);
        else
            await _hub.Clients.Group($"user:{userId}").SendAsync("MessageDeleted", dto);
        return Ok(new { success = true, message = dto });
    }

    private async Task<User?> ResolveReceiverAsync(SendMessageRequest request)
    {
        if (request.ReceiverId.HasValue && request.ReceiverId.Value != Guid.Empty)
        {
            var byId = await _userService.GetUserByIdAsync(request.ReceiverId.Value);
            if (byId != null) return byId;
        }

        if (!string.IsNullOrWhiteSpace(request.ReceiverPhone))
        {
            var phone = request.ReceiverPhone.Trim();
            var byPhone = await _userService.GetUserByPhoneAsync(phone);
            if (byPhone != null) return byPhone;

            // Try digit-suffix match so formatting mismatches still resolve.
            var digits = new string(phone.Where(char.IsDigit).ToArray());
            if (digits.Length >= 10)
            {
                var tail = digits.Length > 10 ? digits[^10..] : digits;
                var candidates = await _userService.SearchUsersAsync(tail);
                byPhone = candidates.FirstOrDefault(u =>
                {
                    var uDigits = new string(u.PhoneNumber.Where(char.IsDigit).ToArray());
                    return uDigits.EndsWith(digits) || digits.EndsWith(uDigits) || uDigits.EndsWith(tail);
                });
                if (byPhone != null) return byPhone;
            }
        }

        return null;
    }

    private ConversationDto MapConversation(Conversation c, Guid currentUserId, int unread)
    {
        var participants = c.Participants?.Select(p => MapUser(p.User)).Where(u => u != null).Cast<UserDto>().ToList()
            ?? new List<UserDto>();

        UserDto? peer = null;
        if (c.Type == ConversationType.Direct)
        {
            peer = participants.FirstOrDefault(p => p.Id != currentUserId)
                ?? (c.User1Id == currentUserId ? MapUser(c.User2) : MapUser(c.User1));
        }

        return new ConversationDto
        {
            Id = c.Id,
            Type = c.Type.ToString(),
            EncryptionMode = c.EncryptionMode.ToString(),
            Title = c.Type == ConversationType.Group ? c.Title : peer?.FullName,
            AvatarUrl = _mediaUrlSigner.ToDownloadUrl(c.AvatarUrl) ?? c.AvatarUrl ?? peer?.ProfilePictureUrl,
            User1 = MapUser(c.User1),
            User2 = MapUser(c.User2),
            Peer = peer,
            Participants = participants,
            LastMessage = c.LastMessage,
            LastMessageAt = c.LastMessageAt,
            UpdatedAt = c.UpdatedAt,
            UnreadCount = unread
        };
    }

    private UserDto? MapUser(User? user) => user == null ? null : new UserDto
    {
        Id = user.Id,
        PhoneNumber = user.PhoneNumber,
        FullName = user.FullName,
        ProfilePictureUrl = _mediaUrlSigner.ToDownloadUrl(user.ProfilePictureUrl) ?? user.ProfilePictureUrl,
        Status = user.Status,
        IsPhoneVerified = user.IsPhoneVerified,
        IsOnline = user.IsOnline,
        CreatedAt = user.CreatedAt,
        LastSeenAt = user.LastSeenAt
    };

    private MessageDto MapMessage(Message message)
    {
        MessageDto? reply = null;
        if (message.ReplyToMessage != null)
        {
            reply = new MessageDto
            {
                Id = message.ReplyToMessage.Id,
                Content = message.ReplyToMessage.DeletedForEveryone ? "" : message.ReplyToMessage.Content,
                SenderId = message.ReplyToMessage.SenderId,
                SenderName = message.ReplyToMessage.Sender?.FullName,
                MediaType = message.ReplyToMessage.MediaType.ToString(),
                IsDeleted = message.ReplyToMessage.IsDeleted || message.ReplyToMessage.DeletedForEveryone
            };
        }

        return new MessageDto
        {
            Id = message.Id,
            ConversationId = message.ConversationId,
            SenderId = message.SenderId,
            ReceiverId = message.ReceiverId,
            Content = message.DeletedForEveryone ? "" : message.Content,
            IsEncrypted = message.IsEncrypted,
            SenderDeviceId = message.SenderDeviceId,
            Status = message.Status.ToString(),
            ReplyToMessageId = message.ReplyToMessageId,
            ReplyTo = reply,
            IsDeleted = message.IsDeleted || message.DeletedForEveryone,
            DeletedForEveryone = message.DeletedForEveryone,
            MediaType = message.MediaType.ToString(),
            MediaUrl = message.DeletedForEveryone
                ? null
                : (_mediaUrlSigner.ToDownloadUrl(message.MediaUrl) ?? message.MediaUrl),
            MimeType = message.MimeType,
            FileName = message.FileName,
            DurationMs = message.DurationMs,
            ThumbnailUrl = message.DeletedForEveryone
                ? null
                : (_mediaUrlSigner.ToDownloadUrl(message.ThumbnailUrl) ?? message.ThumbnailUrl),
            SenderName = message.Sender?.FullName,
            CreatedAt = message.CreatedAt,
            DeliveredAt = message.DeliveredAt,
            ReadAt = message.ReadAt
        };
    }
}
