using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using QuickChat.API.DTOs;
using QuickChat.API.Services;

namespace QuickChat.API.Controllers;

[ApiController]
[Route("api/safety")]
[Authorize]
public class SafetyController : ControllerBase
{
    private readonly ISafetyService _safety;
    private readonly ILogger<SafetyController> _logger;

    public SafetyController(ISafetyService safety, ILogger<SafetyController> logger)
    {
        _safety = safety;
        _logger = logger;
    }

    private Guid UserId() =>
        Guid.Parse(User.FindFirstValue(ClaimTypes.NameIdentifier) ?? Guid.Empty.ToString());

    [HttpPost("block")]
    public async Task<IActionResult> Block([FromBody] BlockUserRequest request)
    {
        if (request.UserId == Guid.Empty)
            return BadRequest(new GenericResponse { Success = false, Message = "UserId required" });
        var ok = await _safety.BlockAsync(UserId(), request.UserId);
        return Ok(new GenericResponse
        {
            Success = ok,
            Message = ok ? "User blocked" : "Could not block user"
        });
    }

    [HttpDelete("block/{userId:guid}")]
    public async Task<IActionResult> Unblock(Guid userId)
    {
        var ok = await _safety.UnblockAsync(UserId(), userId);
        return Ok(new GenericResponse
        {
            Success = ok,
            Message = ok ? "User unblocked" : "Not blocked"
        });
    }

    [HttpGet("blocked")]
    public async Task<IActionResult> ListBlocked()
    {
        var ids = await _safety.GetBlockedUserIdsAsync(UserId());
        return Ok(new { userIds = ids });
    }

    [HttpPost("report")]
    public async Task<IActionResult> Report([FromBody] ReportUserRequest request)
    {
        var (ok, msg) = await _safety.ReportAsync(
            UserId(), request.UserId, request.Reason, request.Details, request.MessageId);
        return Ok(new GenericResponse { Success = ok, Message = msg });
    }

    [HttpPost("delete-account")]
    public async Task<IActionResult> DeleteAccount([FromBody] DeleteAccountRequest? request)
    {
        if (request?.Confirm != true)
            return BadRequest(new GenericResponse { Success = false, Message = "Set confirm=true to delete your account" });

        var (ok, msg) = await _safety.DeleteAccountAsync(UserId());
        if (!ok) return Ok(new GenericResponse { Success = false, Message = msg });
        return Ok(new GenericResponse { Success = true, Message = msg });
    }
}

public class BlockUserRequest
{
    public Guid UserId { get; set; }
}

public class ReportUserRequest
{
    public Guid UserId { get; set; }
    public string Reason { get; set; } = string.Empty;
    public string? Details { get; set; }
    public Guid? MessageId { get; set; }
}

public class DeleteAccountRequest
{
    public bool Confirm { get; set; }
}
