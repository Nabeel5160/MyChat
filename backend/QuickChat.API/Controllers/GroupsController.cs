using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.SignalR;
using QuickChat.API.DTOs;
using QuickChat.API.Hubs;
using QuickChat.API.Services;

namespace QuickChat.API.Controllers;

[ApiController]
[Route("api/groups")]
[Authorize]
public class GroupsController : ControllerBase
{
    private readonly IMessagingService _messagingService;
    private readonly IHubContext<ChatHub> _hub;
    private readonly IDiagnosticsWriter _diagnostics;

    public GroupsController(
        IMessagingService messagingService,
        IHubContext<ChatHub> hub,
        IDiagnosticsWriter diagnostics)
    {
        _messagingService = messagingService;
        _hub = hub;
        _diagnostics = diagnostics;
    }

    private Guid GetUserId() =>
        Guid.Parse(User.FindFirst(ClaimTypes.NameIdentifier)?.Value ?? Guid.Empty.ToString());

    private string? GetUserName() =>
        User.FindFirst(ClaimTypes.Name)?.Value;

    [HttpPost]
    public async Task<IActionResult> Create([FromBody] CreateGroupRequest request)
    {
        var userId = GetUserId();
        try
        {
            var group = await _messagingService.CreateGroupAsync(
                userId, request.Title, request.MemberIds ?? new List<Guid>(), request.AvatarUrl);
            if (group == null)
            {
                await _diagnostics.WriteAsync(
                    "group", "error", "group_create_rejected",
                    userId: userId, userName: GetUserName(),
                    detail: new { reason = "empty_title" });
                return BadRequest(new GenericResponse { Success = false, Message = "Group name is required" });
            }

            var memberIds = group.Participants.Select(p => p.UserId).ToList();
            await NotifyMembershipChanged(group.Id, "group_created", memberIds);

            await _diagnostics.WriteAsync(
                "group", "process", "group_created",
                userId: userId, userName: GetUserName(),
                conversationId: group.Id,
                detail: new { memberCount = memberIds.Count, titleLength = group.Title?.Length ?? 0 });

            return Ok(new
            {
                id = group.Id,
                type = group.Type.ToString(),
                encryptionMode = group.EncryptionMode.ToString(),
                title = group.Title,
                avatarUrl = group.AvatarUrl,
                updatedAt = group.UpdatedAt,
                participants = group.Participants.Select(p => new
                {
                    id = p.UserId,
                    fullName = p.User?.FullName,
                    phoneNumber = p.User?.PhoneNumber,
                    role = p.Role.ToString()
                })
            });
        }
        catch (ArgumentException ex)
        {
            await _diagnostics.WriteAsync(
                "group", "error", "group_create_failed",
                userId: userId, userName: GetUserName(),
                detail: new { reason = ex.Message });
            return BadRequest(new GenericResponse { Success = false, Message = ex.Message });
        }
        catch (Exception ex)
        {
            await _diagnostics.WriteAsync(
                "group", "error", "group_create_exception",
                userId: userId, userName: GetUserName(),
                detail: new { type = ex.GetType().Name });
            return BadRequest(new GenericResponse
            {
                Success = false,
                Message = "Could not create group. Check members and try again."
            });
        }
    }

    [HttpPut("{conversationId}")]
    public async Task<IActionResult> Update(Guid conversationId, [FromBody] UpdateGroupRequest request)
    {
        var ok = await _messagingService.UpdateGroupAsync(conversationId, GetUserId(), request.Title, request.AvatarUrl);
        return ok ? Ok(new GenericResponse { Success = true, Message = "Updated" })
            : BadRequest(new GenericResponse { Success = false, Message = "Update failed" });
    }

    [HttpPost("{conversationId}/members")]
    public async Task<IActionResult> AddMembers(Guid conversationId, [FromBody] AddGroupMembersRequest request)
    {
        var ok = await _messagingService.AddGroupMembersAsync(conversationId, GetUserId(), request.MemberIds);
        if (!ok) return BadRequest(new GenericResponse { Success = false, Message = "Failed to add members" });

        await NotifyMembershipChanged(conversationId, "members_added", request.MemberIds);
        return Ok(new GenericResponse { Success = true, Message = "Members added" });
    }

    [HttpDelete("{conversationId}/members/{memberId}")]
    public async Task<IActionResult> RemoveMember(Guid conversationId, Guid memberId)
    {
        var ok = await _messagingService.RemoveGroupMemberAsync(conversationId, GetUserId(), memberId);
        if (!ok) return BadRequest(new GenericResponse { Success = false, Message = "Failed to remove member" });

        await NotifyMembershipChanged(conversationId, "member_removed", new List<Guid> { memberId });
        return Ok(new GenericResponse { Success = true, Message = "Member removed" });
    }

    [HttpGet("{conversationId}")]
    public async Task<IActionResult> Get(Guid conversationId)
    {
        var userId = GetUserId();
        if (!await _messagingService.IsParticipantAsync(conversationId, userId)) return Forbid();
        var group = await _messagingService.GetConversationAsync(conversationId);
        if (group == null) return NotFound();
        return Ok(new
        {
            id = group.Id,
            type = group.Type.ToString(),
            encryptionMode = group.EncryptionMode.ToString(),
            title = group.Title,
            avatarUrl = group.AvatarUrl,
            participants = group.Participants.Select(p => new
            {
                id = p.UserId,
                fullName = p.User?.FullName,
                phoneNumber = p.User?.PhoneNumber,
                role = p.Role.ToString()
            })
        });
    }

    private async Task NotifyMembershipChanged(Guid conversationId, string reason, List<Guid> affectedUserIds)
    {
        var group = await _messagingService.GetConversationAsync(conversationId);
        if (group == null) return;

        var payload = new
        {
            conversationId,
            reason,
            affectedUserIds,
            rotateSenderKeys = true
        };

        await _hub.Clients.Group(conversationId.ToString()).SendAsync("GroupMembershipChanged", payload);
        foreach (var p in group.Participants)
            await _hub.Clients.Group($"user:{p.UserId}").SendAsync("GroupMembershipChanged", payload);
        foreach (var id in affectedUserIds)
            await _hub.Clients.Group($"user:{id}").SendAsync("GroupMembershipChanged", payload);
    }
}
