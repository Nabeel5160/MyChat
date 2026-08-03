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
[Route("api/calls")]
[Authorize]
public class CallsController : ControllerBase
{
    private readonly ICallService _callService;
    private readonly IHubContext<ChatHub> _hub;
    private readonly IPushService _pushService;
    private readonly ICallEventNotifier _callEvents;
    private readonly IIceServersService _iceServers;
    private readonly IMediaUrlSigner _mediaUrlSigner;
    private readonly ILogger<CallsController> _logger;

    public CallsController(
        ICallService callService,
        IHubContext<ChatHub> hub,
        IPushService pushService,
        ICallEventNotifier callEvents,
        IIceServersService iceServers,
        IMediaUrlSigner mediaUrlSigner,
        ILogger<CallsController> logger)
    {
        _callService = callService;
        _hub = hub;
        _pushService = pushService;
        _callEvents = callEvents;
        _iceServers = iceServers;
        _mediaUrlSigner = mediaUrlSigner;
        _logger = logger;
    }

    private Guid GetUserId() =>
        Guid.Parse(User.FindFirst(ClaimTypes.NameIdentifier)?.Value ?? Guid.Empty.ToString());

    [HttpGet("ice-servers")]
    public async Task<IActionResult> GetIceServers(CancellationToken ct)
    {
        if (_iceServers.RequireTurn && !_iceServers.HasValidTurn)
        {
            _logger.LogError("ICE config requested but Calls:RequireTurn is true and no credentialed TURN is configured");
            return StatusCode(StatusCodes.Status503ServiceUnavailable, new GenericResponse
            {
                Success = false,
                Message = "Voice/video calls require a TURN server. Set Turn__Urls, Turn__Username, and Turn__Credential (see OPS_TURN.md)."
            });
        }

        var servers = (await _iceServers.GetIceServersAsync(ct)).ToList();
        return Ok(new IceServersResponse
        {
            IceServers = servers,
            HasTurn = _iceServers.HasValidTurn
        });
    }

    [HttpGet]
    public async Task<IActionResult> GetHistory([FromQuery] int page = 1, [FromQuery] int pageSize = 50)
    {
        var userId = GetUserId();
        var rows = await _callService.GetHistoryAsync(userId, page, pageSize);
        return Ok(rows.Select(c => MapCallSigned(c, userId)).ToList());
    }

    [HttpGet("{callId:guid}")]
    public async Task<IActionResult> Get(Guid callId)
    {
        var userId = GetUserId();
        if (!await _callService.IsParticipantAsync(callId, userId))
            return Forbid();
        var session = await _callService.GetAsync(callId);
        if (session == null) return NotFound();
        return Ok(MapCallSigned(session, userId));
    }

    [HttpPost]
    public async Task<IActionResult> Start([FromBody] StartCallRequest request)
    {
        var callerId = GetUserId();
        var (session, error) = await _callService.StartCallAsync(callerId, request);
        if (session == null)
            return BadRequest(new GenericResponse { Success = false, Message = error ?? "Failed to start call" });

        var dto = MapCallSigned(session, callerId);
        await _hub.Clients.Group($"user:{session.CalleeId}").SendAsync("CallIncoming", dto);

        // Always push — app may be backgrounded while SignalR still reports online.
        // High-priority calls channel; mobile upgrades to notifee full-screen when JS is alive.
        await _pushService.SendToUserAsync(
            session.CalleeId,
            session.Type == CallType.Video ? "Incoming video call" : "Incoming voice call",
            session.Caller?.FullName ?? "DailyChat",
            new
            {
                type = "incoming_call",
                callId = session.Id,
                callerName = session.Caller?.FullName ?? "DailyChat",
                callType = session.Type.ToString(),
                channelId = "calls"
            },
            channelId: "calls");

        return Ok(new { success = true, call = dto });
    }

    [HttpPost("{callId:guid}/accept")]
    public async Task<IActionResult> Accept(Guid callId)
    {
        var (session, error) = await _callService.AcceptAsync(callId, GetUserId());
        if (session == null)
            return BadRequest(new GenericResponse { Success = false, Message = error ?? "Accept failed" });

        var dto = MapCallSigned(session, GetUserId());
        await _hub.Clients.Group($"user:{session.CallerId}").SendAsync("CallAccepted", dto);
        await _hub.Clients.Group($"user:{session.CalleeId}").SendAsync("CallAccepted", dto);
        return Ok(new { success = true, call = dto });
    }

    [HttpPost("{callId:guid}/reject")]
    public async Task<IActionResult> Reject(Guid callId)
    {
        var (session, error) = await _callService.RejectAsync(callId, GetUserId());
        if (session == null)
            return BadRequest(new GenericResponse { Success = false, Message = error ?? "Reject failed" });

        var dto = MapCallSigned(session, GetUserId());
        await _hub.Clients.Group($"user:{session.CallerId}").SendAsync("CallRejected", dto);
        await _callEvents.NotifyCallSystemMessageAsync(session);
        return Ok(new { success = true, call = dto });
    }

    [HttpPost("{callId:guid}/cancel")]
    public async Task<IActionResult> Cancel(Guid callId)
    {
        var (session, error) = await _callService.CancelAsync(callId, GetUserId());
        if (session == null)
            return BadRequest(new GenericResponse { Success = false, Message = error ?? "Cancel failed" });

        var dto = MapCallSigned(session, GetUserId());
        await _hub.Clients.Group($"user:{session.CalleeId}").SendAsync("CallCancelled", dto);
        await _callEvents.NotifyCallSystemMessageAsync(session);
        return Ok(new { success = true, call = dto });
    }

    [HttpPost("{callId:guid}/end")]
    public async Task<IActionResult> End(Guid callId)
    {
        var userId = GetUserId();
        var (session, error) = await _callService.EndAsync(callId, userId);
        if (session == null)
            return BadRequest(new GenericResponse { Success = false, Message = error ?? "End failed" });

        var dto = MapCallSigned(session, userId);
        var otherId = session.CallerId == userId ? session.CalleeId : session.CallerId;
        await _hub.Clients.Group($"user:{otherId}").SendAsync("CallEnded", dto);
        await _hub.Clients.Group($"user:{userId}").SendAsync("CallEnded", dto);
        await _callEvents.NotifyCallSystemMessageAsync(session);
        return Ok(new { success = true, call = dto });
    }

    public static CallSessionDto MapCall(CallSession c, Guid currentUserId, IMediaUrlSigner? mediaUrlSigner = null)
    {
        var peer = c.CallerId == currentUserId ? c.Callee : c.Caller;
        int? duration = null;
        if (c.AnsweredAt.HasValue && c.EndedAt.HasValue)
            duration = (int)(c.EndedAt.Value - c.AnsweredAt.Value).TotalSeconds;

        return new CallSessionDto
        {
            Id = c.Id,
            CallerId = c.CallerId,
            CalleeId = c.CalleeId,
            ConversationId = c.ConversationId,
            Type = c.Type.ToString(),
            Status = c.Status.ToString(),
            StartedAt = c.StartedAt,
            AnsweredAt = c.AnsweredAt,
            EndedAt = c.EndedAt,
            EndReason = c.EndReason,
            DurationSeconds = duration,
            Caller = MapUser(c.Caller, mediaUrlSigner),
            Callee = MapUser(c.Callee, mediaUrlSigner),
            Peer = MapUser(peer, mediaUrlSigner),
            Direction = c.CallerId == currentUserId ? "Outgoing" : "Incoming"
        };
    }

    private CallSessionDto MapCallSigned(CallSession c, Guid currentUserId) =>
        MapCall(c, currentUserId, _mediaUrlSigner);

    private static UserDto? MapUser(User? user, IMediaUrlSigner? mediaUrlSigner = null) =>
        user == null ? null : new UserDto
        {
            Id = user.Id,
            PhoneNumber = user.PhoneNumber,
            FullName = user.FullName,
            ProfilePictureUrl = mediaUrlSigner?.ToDownloadUrl(user.ProfilePictureUrl) ?? user.ProfilePictureUrl,
            Status = user.Status,
            IsPhoneVerified = user.IsPhoneVerified,
            IsOnline = user.IsOnline,
            CreatedAt = user.CreatedAt,
            LastSeenAt = user.LastSeenAt
        };
}
