using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.SignalR;
using QuickChat.API.DTOs;
using QuickChat.API.Services;

namespace QuickChat.API.Hubs;

[Authorize]
public class ChatHub : Hub
{
    private readonly IMessagingService _messagingService;
    private readonly IUserService _userService;
    private readonly ICallService _callService;
    private readonly IMediaUrlSigner _mediaUrlSigner;
    private readonly ILogger<ChatHub> _logger;

    public ChatHub(
        IMessagingService messagingService,
        IUserService userService,
        ICallService callService,
        IMediaUrlSigner mediaUrlSigner,
        ILogger<ChatHub> logger)
    {
        _messagingService = messagingService;
        _userService = userService;
        _callService = callService;
        _mediaUrlSigner = mediaUrlSigner;
        _logger = logger;
    }

    private string? CurrentUserId =>
        Context.User?.FindFirst(ClaimTypes.NameIdentifier)?.Value;

    private Guid? CurrentUserGuid =>
        Guid.TryParse(CurrentUserId, out var id) ? id : null;

    public override async Task OnConnectedAsync()
    {
        var userId = CurrentUserId;
        if (!string.IsNullOrEmpty(userId) && Guid.TryParse(userId, out var uid))
        {
            await Groups.AddToGroupAsync(Context.ConnectionId, $"user:{userId}");
            await _userService.SetOnlineAsync(uid, true);
            await Clients.Others.SendAsync("UserOnline", new { userId });

            // When B comes online, flush Sent → Delivered and notify senders (double tick).
            var delivered = await _messagingService.MarkPendingDeliveredForUserAsync(uid);
            foreach (var (messageId, senderId) in delivered)
            {
                await Clients.Group($"user:{senderId}").SendAsync("MessageDelivered", new
                {
                    messageId = messageId.ToString(),
                    status = "Delivered"
                });
            }
        }
        await base.OnConnectedAsync();
    }

    public override async Task OnDisconnectedAsync(Exception? exception)
    {
        var userId = CurrentUserId;
        if (!string.IsNullOrEmpty(userId) && Guid.TryParse(userId, out var uid))
        {
            await _userService.SetOnlineAsync(uid, false);
            await Clients.Others.SendAsync("UserOffline", new { userId, lastSeenAt = DateTime.UtcNow });
        }
        await base.OnDisconnectedAsync(exception);
    }

    public async Task JoinConversation(string conversationId)
    {
        await Groups.AddToGroupAsync(Context.ConnectionId, conversationId);
    }

    public async Task LeaveConversation(string conversationId)
    {
        await Groups.RemoveFromGroupAsync(Context.ConnectionId, conversationId);
    }

    public async Task MarkMessageDelivered(string messageId)
    {
        if (!Guid.TryParse(messageId, out var msgId)) return;
        if (!await _messagingService.MarkMessageAsDeliveredAsync(msgId)) return;
        await Clients.Others.SendAsync("MessageDelivered", new { messageId, status = "Delivered" });
    }

    public async Task MarkMessageRead(string messageId)
    {
        if (!Guid.TryParse(messageId, out var msgId)) return;
        if (!await _messagingService.MarkMessageAsReadAsync(msgId)) return;
        await Clients.Others.SendAsync("MessageRead", new { messageId, status = "Read" });
    }

    public async Task UserTyping(string conversationId, string userId, string userName)
    {
        await Clients.OthersInGroup(conversationId).SendAsync("UserTyping", new { conversationId, userId, userName });
    }

    public async Task UserStoppedTyping(string conversationId, string userId)
    {
        await Clients.OthersInGroup(conversationId).SendAsync("UserStoppedTyping", new { conversationId, userId });
    }

    /// <summary>Peer is recording a voice note (separate from typing).</summary>
    public async Task UserRecordingVoice(string conversationId, string userId)
    {
        await Clients.OthersInGroup(conversationId).SendAsync("UserRecordingVoice", new { conversationId, userId });
    }

    public async Task UserStoppedRecordingVoice(string conversationId, string userId)
    {
        await Clients.OthersInGroup(conversationId).SendAsync("UserStoppedRecordingVoice", new { conversationId, userId });
    }

    public async Task Heartbeat()
    {
        if (Guid.TryParse(CurrentUserId, out var uid))
            await _userService.UpdateLastSeenAsync(uid);
    }

    // --- Call signaling ---

    public async Task CallAccept(string callId)
    {
        if (!Guid.TryParse(callId, out var id) || CurrentUserGuid is not Guid uid) return;
        var (session, error) = await _callService.AcceptAsync(id, uid);
        if (session == null)
        {
            _logger.LogDebug("CallAccept failed: {Error}", error);
            return;
        }
        _logger.LogInformation("[CALL] CallAccept ok callId={CallId} by={UserId}", callId, uid);
        var dto = Controllers.CallsController.MapCall(session, uid, _mediaUrlSigner);
        await Clients.Group($"user:{session.CallerId}").SendAsync("CallAccepted", dto);
        await Clients.Group($"user:{session.CalleeId}").SendAsync("CallAccepted", dto);
    }

    public async Task CallReject(string callId)
    {
        if (!Guid.TryParse(callId, out var id) || CurrentUserGuid is not Guid uid) return;
        var (session, _) = await _callService.RejectAsync(id, uid);
        if (session == null) return;
        var dto = Controllers.CallsController.MapCall(session, uid, _mediaUrlSigner);
        await Clients.Group($"user:{session.CallerId}").SendAsync("CallRejected", dto);
    }

    public async Task CallCancel(string callId)
    {
        if (!Guid.TryParse(callId, out var id) || CurrentUserGuid is not Guid uid) return;
        var (session, _) = await _callService.CancelAsync(id, uid);
        if (session == null) return;
        var dto = Controllers.CallsController.MapCall(session, uid, _mediaUrlSigner);
        await Clients.Group($"user:{session.CalleeId}").SendAsync("CallCancelled", dto);
    }

    public async Task CallEnd(string callId)
    {
        if (!Guid.TryParse(callId, out var id) || CurrentUserGuid is not Guid uid) return;
        var (session, _) = await _callService.EndAsync(id, uid);
        if (session == null) return;
        var dto = Controllers.CallsController.MapCall(session, uid, _mediaUrlSigner);
        await Clients.Group($"user:{session.CallerId}").SendAsync("CallEnded", dto);
        await Clients.Group($"user:{session.CalleeId}").SendAsync("CallEnded", dto);
    }

    /// <summary>Callee has local media ready — caller may createOffer.</summary>
    public async Task CallReady(string callId)
    {
        var ctx = await GetSignalContextAsync(callId);
        if (ctx == null) return;
        _logger.LogInformation("[CALL] CallReady callId={CallId} from={UserId}", callId, ctx.Value.UserId);
        await Clients.Group($"user:{ctx.Value.PeerId}").SendAsync("CallReady", new
        {
            callId,
            fromUserId = ctx.Value.UserId.ToString()
        });
    }

    public async Task SendOffer(string callId, string sdp)
    {
        var ctx = await GetSignalContextAsync(callId);
        if (ctx == null) return;
        _logger.LogInformation("[CALL] SendOffer callId={CallId} from={UserId}", callId, ctx.Value.UserId);
        await Clients.Group($"user:{ctx.Value.PeerId}").SendAsync("ReceiveOffer", new { callId, sdp, fromUserId = ctx.Value.UserId.ToString() });
    }

    public async Task SendAnswer(string callId, string sdp)
    {
        var ctx = await GetSignalContextAsync(callId);
        if (ctx == null) return;
        _logger.LogInformation("[CALL] SendAnswer callId={CallId} from={UserId}", callId, ctx.Value.UserId);
        await Clients.Group($"user:{ctx.Value.PeerId}").SendAsync("ReceiveAnswer", new { callId, sdp, fromUserId = ctx.Value.UserId.ToString() });
    }

    public async Task SendIceCandidate(string callId, string candidate, string? sdpMid, int? sdpMLineIndex)
    {
        var ctx = await GetSignalContextAsync(callId);
        if (ctx == null) return;
        await Clients.Group($"user:{ctx.Value.PeerId}").SendAsync("ReceiveIceCandidate", new
        {
            callId,
            candidate,
            sdpMid,
            sdpMLineIndex,
            fromUserId = ctx.Value.UserId.ToString()
        });
    }

    private async Task<(Guid UserId, Guid PeerId)?> GetSignalContextAsync(string callId)
    {
        if (!Guid.TryParse(callId, out var id) || CurrentUserGuid is not Guid userId) return null;
        if (!await _callService.IsParticipantAsync(id, userId)) return null;
        var session = await _callService.GetAsync(id);
        if (session == null) return null;
        var peerId = session.CallerId == userId ? session.CalleeId : session.CallerId;
        return (userId, peerId);
    }
}
